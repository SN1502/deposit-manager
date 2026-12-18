package com.depositmanager.app;

import android.content.ContentResolver;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;

/**
 * The AI model files on the phone: downloading them (only from Hugging Face, over HTTPS, resumable,
 * checked against the SHA-256 the server publishes), copying one in from the phone's storage, listing
 * and deleting them. Files live in the app's private storage and are never shared.
 */
final class ModelStore {
    static final String DIR = "models";
    private static final Pattern NAME = Pattern.compile("[A-Za-z0-9][A-Za-z0-9._-]{0,150}\\.gguf");
    private static final long SPACE_MARGIN = 64L * 1024 * 1024;

    interface Progress {
        /** @param state "downloading", "copying" or "verifying" */
        void onProgress(String state, long done, long total);
    }

    static final class CancelledException extends IOException {
        CancelledException() {
            super("Cancelled");
        }
    }

    private ModelStore() {}

    static File dir(Context c) {
        File d = new File(c.getFilesDir(), DIR);
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    static boolean validName(String name) {
        return name != null && NAME.matcher(name).matches();
    }

    /** The file for a model name, or null when the name is not a plain model file name. */
    static File file(Context c, String name) {
        return validName(name) ? new File(dir(c), name) : null;
    }

    static boolean isGguf(File f) {
        if (f == null || !f.isFile() || f.length() < 32) return false;
        byte[] magic = new byte[4];
        try (FileInputStream in = new FileInputStream(f)) {
            return in.read(magic) == 4 && magic[0] == 'G' && magic[1] == 'G' && magic[2] == 'U' && magic[3] == 'F';
        } catch (IOException e) {
            return false;
        }
    }

    static JSONArray list(Context c) {
        JSONArray out = new JSONArray();
        File[] files = dir(c).listFiles();
        if (files == null) return out;
        for (File f : files) {
            String n = f.getName();
            if (!validName(n)) continue;
            try {
                out.put(new JSONObject().put("name", n).put("size", f.length()).put("modified", f.lastModified()));
            } catch (JSONException ignored) {
                // plain values
            }
        }
        return out;
    }

    /** Bytes of a half-finished download, so the page can offer "Resume". */
    static long partialBytes(Context c, String name) {
        File f = file(c, name);
        if (f == null) return 0;
        File part = new File(f.getPath() + ".part");
        return part.isFile() ? part.length() : 0;
    }

    static boolean delete(Context c, String name) {
        File f = file(c, name);
        if (f == null) return false;
        boolean ok = !f.exists() || f.delete();
        //noinspection ResultOfMethodCallIgnored
        new File(f.getPath() + ".part").delete();
        //noinspection ResultOfMethodCallIgnored
        new File(f.getPath() + ".sha256").delete();
        return ok;
    }

    static long freeSpace(Context c) {
        return dir(c).getUsableSpace();
    }

    /* ------------------------------------------------------------ download */

    static boolean allowedHost(URL u, boolean first) {
        if (u == null || !"https".equalsIgnoreCase(u.getProtocol())) return false;
        String h = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.ROOT);
        if (first) return h.equals("huggingface.co");
        return h.equals("huggingface.co") || h.endsWith(".huggingface.co") || h.equals("hf.co") || h.endsWith(".hf.co");
    }

    /**
     * Downloads {@code url} into the models folder as {@code name}. A previous partial download is
     * resumed. Throws with a message the user can read; {@link CancelledException} when cancelled.
     */
    static File download(Context c, String url, String name, AtomicBoolean cancel, Progress progress) throws IOException {
        File target = file(c, name);
        if (target == null) throw new IOException("Not a valid model file name.");
        URL first = new URL(url);
        if (!allowedHost(first, true)) throw new IOException("Models can only be downloaded from huggingface.co.");
        File part = new File(target.getPath() + ".part");
        File shaFile = new File(target.getPath() + ".sha256");

        for (int attempt = 0; attempt < 2; attempt++) {
            long have = part.isFile() ? part.length() : 0;
            String expectedSha = readSmall(shaFile);
            HttpURLConnection con = null;
            URL u = first;
            int code = 0;
            try {
                for (int hop = 0; hop < 8; hop++) {
                    con = (HttpURLConnection) u.openConnection();
                    con.setInstanceFollowRedirects(false);
                    con.setConnectTimeout(20000);
                    con.setReadTimeout(45000);
                    con.setRequestProperty("User-Agent", "DepositManager/" + BuildConfig.VERSION_NAME + " (Android)");
                    con.setRequestProperty("Accept-Encoding", "identity");
                    if (have > 0) con.setRequestProperty("Range", "bytes=" + have + "-");
                    code = con.getResponseCode();
                    if (hop == 0) {
                        String etag = clean(con.getHeaderField("X-Linked-Etag"));
                        if (etag.matches("[0-9a-f]{64}") && !etag.equals(expectedSha)) {
                            if (have > 0 && !expectedSha.isEmpty()) {
                                // the file changed on the server since the partial download: start again
                                con.disconnect();
                                //noinspection ResultOfMethodCallIgnored
                                part.delete();
                                have = 0;
                                hop = -1;
                                writeSmall(shaFile, etag);
                                expectedSha = etag;
                                continue;
                            }
                            writeSmall(shaFile, etag);
                            expectedSha = etag;
                        }
                    }
                    if (code >= 300 && code < 400) {
                        String loc = con.getHeaderField("Location");
                        con.disconnect();
                        con = null;
                        if (loc == null) throw new IOException("The download server sent no address.");
                        u = new URL(u, loc);
                        if (!allowedHost(u, false)) throw new IOException("The download was redirected to an unexpected site, so it was stopped.");
                        continue;
                    }
                    break;
                }
                if (con == null) throw new IOException("Too many redirects.");
                if (code == 416 && have > 0) {
                    // Range beyond the end: either already complete, or the file changed. Check it below.
                    con.disconnect();
                    con = null;
                } else if (code == 200 || code == 206) {
                    long len = con.getContentLengthLong();
                    boolean append = code == 206 && have > 0 && rangeStartsAt(con.getHeaderField("Content-Range"), have);
                    if (!append) have = 0;
                    long total = len >= 0 ? have + len : -1;
                    if (total > 0 && freeSpace(c) < (total - have) + SPACE_MARGIN) {
                        throw new IOException("Not enough free space. The model needs " + mb(total - have) + " and the phone has "
                                + mb(freeSpace(c)) + " free.");
                    }
                    try (InputStream in = con.getInputStream();
                         OutputStream out = new FileOutputStream(part, append)) {
                        copy(in, out, have, total, cancel, progress, "downloading");
                    }
                } else if (code == 401 || code == 403) {
                    throw new IOException("The model host refused the download (" + code + "). The model may now need a sign-in.");
                } else if (code == 404) {
                    throw new IOException("The model file was not found on the server (404).");
                } else {
                    throw new IOException("The download failed (server answered " + code + "). Try again later.");
                }
            } finally {
                if (con != null) con.disconnect();
            }

            // ---- check what we have
            if (!isGguf(part)) {
                //noinspection ResultOfMethodCallIgnored
                part.delete();
                if (attempt == 0 && code == 416) continue;
                throw new IOException("The downloaded file is not a valid AI model.");
            }
            String sha = readSmall(shaFile);
            if (sha.matches("[0-9a-f]{64}")) {
                String got = sha256(part, cancel, progress);
                if (!sha.equals(got)) {
                    //noinspection ResultOfMethodCallIgnored
                    part.delete();
                    if (attempt == 0 && code == 416) continue;
                    throw new IOException("The downloaded file was damaged (checksum mismatch). Please download it again.");
                }
            }
            if (target.exists() && !target.delete()) throw new IOException("Could not replace the old model file.");
            if (!part.renameTo(target)) throw new IOException("Could not save the model file.");
            //noinspection ResultOfMethodCallIgnored
            shaFile.delete();
            return target;
        }
        throw new IOException("The download could not be completed.");
    }

    private static boolean rangeStartsAt(String contentRange, long have) {
        // "bytes 1000-9999/10000"
        if (contentRange == null) return false;
        String s = contentRange.trim().toLowerCase(Locale.ROOT);
        if (!s.startsWith("bytes ")) return false;
        int dash = s.indexOf('-');
        if (dash < 0) return false;
        try {
            return Long.parseLong(s.substring(6, dash).trim()) == have;
        } catch (NumberFormatException e) {
            return false;
        }
    }

    /* ------------------------------------------------------------ copy in from the phone */

    /** Copies a .gguf file the user picked into the models folder. Returns the saved name. */
    static String importFrom(Context c, Uri uri, AtomicBoolean cancel, Progress progress) throws IOException {
        ContentResolver cr = c.getContentResolver();
        String display = null;
        long size = -1;
        try (Cursor cur = cr.query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
            if (cur != null && cur.moveToFirst()) {
                if (!cur.isNull(0)) display = cur.getString(0);
                if (!cur.isNull(1)) size = cur.getLong(1);
            }
        } catch (RuntimeException ignored) {
            // some providers do not answer queries; fall back below
        }
        String name = sanitize(display);
        if (name == null) throw new IOException("Please choose a model file ending in .gguf.");
        File target = new File(dir(c), name);
        File part = new File(target.getPath() + ".part");
        if (size > 0 && freeSpace(c) < size + SPACE_MARGIN) {
            throw new IOException("Not enough free space. The file needs " + mb(size) + " and the phone has " + mb(freeSpace(c)) + " free.");
        }
        try (InputStream in = cr.openInputStream(uri); OutputStream out = new FileOutputStream(part, false)) {
            if (in == null) throw new IOException("Could not open the chosen file.");
            copy(in, out, 0, size, cancel, progress, "copying");
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            part.delete();
            throw e;
        }
        if (!isGguf(part)) {
            //noinspection ResultOfMethodCallIgnored
            part.delete();
            throw new IOException("This is not a GGUF AI model file.");
        }
        if (target.exists() && !target.delete()) throw new IOException("Could not replace the old file.");
        if (!part.renameTo(target)) throw new IOException("Could not save the model file.");
        return name;
    }

    static String sanitize(String display) {
        if (display == null) return null;
        String n = display.trim().replaceAll("[^A-Za-z0-9._-]+", "_");
        while (n.startsWith(".") || n.startsWith("_") || n.startsWith("-")) n = n.substring(1);
        if (!n.toLowerCase(Locale.ROOT).endsWith(".gguf")) return null;
        n = n.substring(0, n.length() - 5) + ".gguf";
        if (n.length() > 150) n = n.substring(n.length() - 150);
        return validName(n) ? n : null;
    }

    /* ------------------------------------------------------------ helpers */

    private static void copy(InputStream in, OutputStream out, long start, long total, AtomicBoolean cancel,
                             Progress progress, String state) throws IOException {
        byte[] buf = new byte[256 * 1024];
        long done = start, last = 0;
        int n;
        while ((n = in.read(buf)) > 0) {
            if (cancel != null && cancel.get()) throw new CancelledException();
            out.write(buf, 0, n);
            done += n;
            long now = System.currentTimeMillis();
            if (progress != null && now - last > 400) {
                last = now;
                progress.onProgress(state, done, total);
            }
        }
        out.flush();
        if (total > 0 && done < total) throw new IOException("The connection dropped at " + mb(done) + " of " + mb(total) + ". Tap Resume to continue.");
        if (progress != null) progress.onProgress(state, done, total > 0 ? total : done);
    }

    static String sha256(File f, AtomicBoolean cancel, Progress progress) throws IOException {
        MessageDigest md;
        try {
            md = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IOException("SHA-256 is not available on this phone.");
        }
        long total = f.length(), done = 0, last = 0;
        try (RandomAccessFile raf = new RandomAccessFile(f, "r")) {
            byte[] buf = new byte[1024 * 1024];
            int n;
            while ((n = raf.read(buf)) > 0) {
                if (cancel != null && cancel.get()) throw new CancelledException();
                md.update(buf, 0, n);
                done += n;
                long now = System.currentTimeMillis();
                if (progress != null && now - last > 400) {
                    last = now;
                    progress.onProgress("verifying", done, total);
                }
            }
        }
        StringBuilder sb = new StringBuilder();
        for (byte b : md.digest()) sb.append(String.format(Locale.ROOT, "%02x", b));
        return sb.toString();
    }

    private static String clean(String etag) {
        if (etag == null) return "";
        String s = etag.trim();
        if (s.startsWith("W/")) s = s.substring(2);
        return s.replace("\"", "").toLowerCase(Locale.ROOT);
    }

    private static String readSmall(File f) {
        if (!f.isFile() || f.length() > 256) return "";
        try (FileInputStream in = new FileInputStream(f)) {
            byte[] b = new byte[(int) f.length()];
            int n = in.read(b);
            return n > 0 ? new String(b, 0, n, StandardCharsets.UTF_8).trim() : "";
        } catch (IOException e) {
            return "";
        }
    }

    private static void writeSmall(File f, String s) {
        try (FileOutputStream out = new FileOutputStream(f, false)) {
            out.write(s.getBytes(StandardCharsets.UTF_8));
        } catch (IOException ignored) {
            // only used to verify the download; it is checked again next time
        }
    }

    static String mb(long bytes) {
        if (bytes >= 1024L * 1024 * 1024) return String.format(Locale.ROOT, "%.1f GB", bytes / (1024.0 * 1024 * 1024));
        return String.format(Locale.ROOT, "%d MB", Math.max(1, bytes / (1024 * 1024)));
    }
}
