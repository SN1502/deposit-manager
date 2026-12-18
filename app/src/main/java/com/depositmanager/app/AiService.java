package com.depositmanager.app;

import android.app.ActivityManager;
import android.content.ContentResolver;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.ConnectivityManager;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Runs the on-device AI model for the page: one worker thread for the model (load, answer, read a
 * photo) and one for files (download, copy, delete). Lives as long as the app process.
 *
 * Results go back through callbacks; progress and streamed text go to the page as "ai" events.
 * Nothing here sends data anywhere: the only network use is downloading a model file from
 * Hugging Face when the user asks for it.
 */
final class AiService {
    private static final String TAG = "DepositManagerAI";
    private static AiService instance;

    interface Sink {
        /** Delivers an event object to the page. */
        void event(JSONObject event);
    }

    interface Done {
        void done(JSONObject result);
    }

    private final Context app;
    private final ExecutorService engine = Executors.newSingleThreadExecutor(r -> new Thread(r, "dm-ai-engine"));
    private final ExecutorService files = Executors.newSingleThreadExecutor(r -> new Thread(r, "dm-ai-files"));
    private volatile Sink sink;

    private volatile boolean nativeChecked = false;
    private volatile String nativeError = "";
    private volatile long handle = 0;
    private volatile String modelName = "";
    private volatile String visionName = "";
    private volatile String visionError = "";
    private volatile String state = "idle"; // idle | loading | ready | error
    private volatile String error = "";
    private volatile boolean busy = false;

    private final AtomicBoolean fileCancel = new AtomicBoolean(false);
    private volatile JSONObject fileJob = null; // {kind, name, state, done, total}

    // the last photo the user picked, kept here so the page never handles raw pixels
    private volatile byte[] imageRgb;
    private volatile int imageW, imageH;
    private volatile String imageId = "";

    static synchronized AiService get(Context c) {
        if (instance == null) instance = new AiService(c.getApplicationContext());
        return instance;
    }

    private AiService(Context app) {
        this.app = app;
    }

    void setSink(Sink s) {
        this.sink = s;
    }

    private void emit(JSONObject e) {
        Sink s = sink;
        if (s != null) s.event(e);
    }

    /* ------------------------------------------------------------ status */

    private synchronized boolean ensureNative() {
        if (!nativeChecked) {
            nativeChecked = true;
            try {
                LlmNative.init(app.getApplicationInfo().nativeLibraryDir);
            } catch (Throwable t) {
                nativeError = "The AI engine is not available on this phone (" + t.getClass().getSimpleName() + ").";
                Log.e(TAG, "native init failed", t);
            }
        }
        return nativeError.isEmpty();
    }

    JSONObject status() {
        JSONObject o = new JSONObject();
        try {
            ActivityManager am = (ActivityManager) app.getSystemService(Context.ACTIVITY_SERVICE);
            ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
            if (am != null) am.getMemoryInfo(mi);
            boolean arm64 = false;
            for (String abi : Build.SUPPORTED_ABIS) if ("arm64-v8a".equals(abi)) arm64 = true;
            o.put("supported", arm64);
            o.put("engineError", arm64 ? nativeError : "The AI needs a 64-bit ARM phone.");
            o.put("state", state);
            o.put("error", error);
            o.put("busy", busy);
            o.put("model", modelName);
            o.put("vision", visionName);
            o.put("visionError", visionError);
            o.put("models", ModelStore.list(app));
            o.put("ramTotal", mi.totalMem);
            o.put("ramAvailable", mi.availMem);
            o.put("lowRam", mi.lowMemory);
            o.put("cores", Runtime.getRuntime().availableProcessors());
            o.put("freeSpace", ModelStore.freeSpace(app));
            o.put("metered", isMetered());
            o.put("file", fileJob == null ? JSONObject.NULL : fileJob);
            o.put("image", imageId.isEmpty() ? JSONObject.NULL : new JSONObject().put("id", imageId).put("width", imageW).put("height", imageH));
        } catch (JSONException ignored) {
            // plain values
        }
        return o;
    }

    private boolean isMetered() {
        ConnectivityManager cm = (ConnectivityManager) app.getSystemService(Context.CONNECTIVITY_SERVICE);
        return cm != null && cm.isActiveNetworkMetered();
    }

    long partial(String name) {
        return ModelStore.partialBytes(app, name);
    }

    /* ------------------------------------------------------------ model files */

    /** Starts a download in the background. Progress arrives as {type:"file"} events. */
    void download(String url, String name, Done done) {
        if (fileJob != null) {
            done.done(Json.error("Another download is already running."));
            return;
        }
        if (!ModelStore.validName(name)) {
            done.done(Json.error("Not a valid model file name."));
            return;
        }
        fileCancel.set(false);
        fileJob = Json.of("kind", "download", "name", name, "state", "starting", "done", partial(name), "total", -1);
        emit(Json.of("type", "file", "job", fileJob));
        files.execute(() -> {
            JSONObject result;
            try {
                ModelStore.download(app, url, name, fileCancel, this::fileProgress);
                result = Json.of("ok", true, "name", name);
            } catch (ModelStore.CancelledException e) {
                result = Json.cancelled();
            } catch (IOException e) {
                Log.w(TAG, "download failed", e);
                result = Json.error(friendly(e));
            } catch (RuntimeException e) {
                Log.e(TAG, "download crashed", e);
                result = Json.error("The download stopped: " + e.getMessage());
            }
            fileJob = null;
            emit(Json.of("type", "file", "job", JSONObject.NULL, "result", result));
            done.done(result);
        });
    }

    /** Copies a model file the user picked (content Uri) into the app. */
    void importModel(Uri uri, Done done) {
        if (fileJob != null) {
            done.done(Json.error("Another download is already running."));
            return;
        }
        fileCancel.set(false);
        fileJob = Json.of("kind", "import", "name", "", "state", "copying", "done", 0, "total", -1);
        emit(Json.of("type", "file", "job", fileJob));
        files.execute(() -> {
            JSONObject result;
            try {
                String name = ModelStore.importFrom(app, uri, fileCancel, this::fileProgress);
                result = Json.of("ok", true, "name", name);
            } catch (ModelStore.CancelledException e) {
                result = Json.cancelled();
            } catch (IOException | SecurityException e) {
                result = Json.error(e.getMessage());
            }
            fileJob = null;
            emit(Json.of("type", "file", "job", JSONObject.NULL, "result", result));
            done.done(result);
        });
    }

    private void fileProgress(String st, long doneBytes, long total) {
        JSONObject j = fileJob;
        if (j == null) return;
        try {
            j.put("state", st).put("done", doneBytes).put("total", total);
        } catch (JSONException ignored) {
            // plain values
        }
        emit(Json.of("type", "file", "job", j));
    }

    void cancelFile() {
        fileCancel.set(true);
    }

    void deleteModel(String name, Done done) {
        engine.execute(() -> {
            if (name.equals(modelName) || name.equals(visionName)) unloadNow();
            files.execute(() -> done.done(ModelStore.delete(app, name) ? Json.ok() : Json.error("Could not delete " + name)));
        });
    }

    private static String friendly(IOException e) {
        String m = e.getMessage();
        if (e instanceof java.net.UnknownHostException) return "No internet connection. Connect to the internet and tap Resume.";
        if (e instanceof java.net.SocketTimeoutException) return "The connection is too slow or dropped. Tap Resume to continue.";
        if (e instanceof javax.net.ssl.SSLException) return "A secure connection could not be made. Check the phone's date and time, then tap Resume.";
        return m == null || m.isEmpty() ? "The download failed. Tap Resume to try again." : m;
    }

    /* ------------------------------------------------------------ loading */

    void load(String name, String vision, Done done) {
        state = "loading";
        error = "";
        emit(Json.of("type", "state", "state", state));
        engine.execute(() -> {
            JSONObject result;
            try {
                result = loadNow(name, vision == null ? "" : vision);
            } catch (Throwable t) {
                Log.e(TAG, "load crashed", t);
                state = "error";
                error = "The AI model could not start: " + t.getMessage();
                result = Json.error(error);
            }
            emit(Json.of("type", "state", "state", state, "error", error));
            done.done(result);
        });
    }

    private JSONObject loadNow(String name, String vision) {
        if (!ensureNative()) {
            state = "error";
            error = nativeError;
            return Json.error(error);
        }
        File f = ModelStore.file(app, name);
        if (f == null || !f.isFile()) {
            state = "error";
            error = "The model file " + name + " is not on this phone. Download it first.";
            return Json.error(error);
        }
        if (handle != 0 && name.equals(modelName)) {
            if (!vision.equals(visionName)) attachVision(vision);
            state = "ready";
            return readyResult();
        }
        unloadNow();
        ActivityManager am = (ActivityManager) app.getSystemService(Context.ACTIVITY_SERVICE);
        ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
        if (am != null) am.getMemoryInfo(mi);
        long gb = 1024L * 1024 * 1024;
        int ctx = mi.totalMem > 0 && mi.totalMem < 4 * gb ? 2048 : 4096;
        int cores = Runtime.getRuntime().availableProcessors();
        int threads = Math.max(2, Math.min(4, cores / 2));
        long h = LlmNative.load(f.getAbsolutePath(), ctx, threads);
        if (h == 0) {
            state = "error";
            error = LlmNative.lastError();
            if (error.isEmpty()) error = "The AI model could not be opened.";
            return Json.error(error);
        }
        handle = h;
        modelName = name;
        state = "ready";
        attachVision(vision);
        return readyResult();
    }

    private void attachVision(String vision) {
        visionName = "";
        visionError = "";
        if (vision == null || vision.isEmpty() || handle == 0) return;
        File vf = ModelStore.file(app, vision);
        if (vf == null || !vf.isFile()) {
            visionError = "The photo reader file is not on this phone.";
            return;
        }
        if (LlmNative.loadVision(handle, vf.getAbsolutePath(), 768)) visionName = vision;
        else visionError = LlmNative.lastError();
    }

    private JSONObject readyResult() {
        JSONObject r = Json.of("ok", true, "model", modelName, "vision", visionName, "visionError", visionError);
        try {
            r.put("info", new JSONObject(LlmNative.info(handle)));
        } catch (JSONException | RuntimeException ignored) {
            // info is optional
        }
        return r;
    }

    void unload() {
        engine.execute(this::unloadNow);
    }

    private void unloadNow() {
        long h = handle;
        handle = 0;
        modelName = "";
        visionName = "";
        if (h != 0) LlmNative.free(h);
        if (!"loading".equals(state)) state = "idle";
    }

    /* ------------------------------------------------------------ answering */

    /**
     * Runs one request: {messages:[{role,content}], grammar, temperature, maxTokens, prefill, image:false|true}.
     * Text is streamed as {type:"token", id, text} events; the result has the full text.
     */
    void chat(String requestJson, String requestId, Done done) {
        final JSONObject req;
        try {
            req = new JSONObject(requestJson);
        } catch (JSONException e) {
            done.done(Json.error("Bad request"));
            return;
        }
        engine.execute(() -> {
            if (handle == 0) {
                done.done(Json.error("The AI model is not loaded."));
                return;
            }
            busy = true;
            final StringBuilder all = new StringBuilder();
            final StringBuilder pending = new StringBuilder();
            final long[] lastFlush = {0};
            LlmNative.TextListener listener = piece -> {
                all.append(piece);
                pending.append(piece);
                long now = System.currentTimeMillis();
                if (now - lastFlush[0] >= 60) {
                    lastFlush[0] = now;
                    emit(Json.of("type", "token", "id", requestId, "text", pending.toString()));
                    pending.setLength(0);
                }
                return true;
            };
            int status;
            String err = "";
            try {
                JSONArray msgs = req.getJSONArray("messages");
                String[] roles = new String[msgs.length()];
                String[] contents = new String[msgs.length()];
                for (int i = 0; i < msgs.length(); i++) {
                    JSONObject m = msgs.getJSONObject(i);
                    roles[i] = m.optString("role", "user");
                    contents[i] = m.optString("content", "");
                }
                String grammar = req.optString("grammar", "");
                float temp = (float) req.optDouble("temperature", 0.0);
                int max = req.optInt("maxTokens", 256);
                if (req.optBoolean("image", false)) {
                    byte[] rgb = imageRgb;
                    if (rgb == null || !req.optString("imageId", "").equals(imageId)) {
                        status = LlmNative.ERROR;
                        err = "The photo is no longer available. Please take it again.";
                    } else if (!LlmNative.hasVision(handle)) {
                        status = LlmNative.ERROR;
                        err = "The photo reader add-on is not loaded.";
                    } else {
                        String marker = LlmNative.mediaMarker();
                        int last = contents.length - 1;
                        if (!contents[last].contains(marker)) contents[last] = marker + "\n" + contents[last];
                        status = LlmNative.visionChat(handle, roles, contents, rgb, imageW, imageH, grammar, temp, max, listener);
                    }
                } else {
                    status = LlmNative.chat(handle, roles, contents, req.optString("prefill", ""), grammar, temp, max, listener);
                }
                if (status != LlmNative.OK && status != LlmNative.CANCELLED && err.isEmpty()) err = LlmNative.lastError();
            } catch (JSONException e) {
                status = LlmNative.ERROR;
                err = "Bad request";
            } catch (RuntimeException e) {
                Log.e(TAG, "chat crashed", e);
                status = LlmNative.ERROR;
                err = "The AI stopped unexpectedly: " + e.getMessage();
            }
            if (pending.length() > 0) emit(Json.of("type", "token", "id", requestId, "text", pending.toString()));
            busy = false;
            JSONObject r = Json.of("ok", status == LlmNative.OK, "status", status, "text", all.toString());
            try {
                if (status == LlmNative.CANCELLED) r.put("cancelled", true);
                if (!err.isEmpty()) r.put("error", err);
                if (status == LlmNative.TOO_LONG) r.put("tooLong", true);
            } catch (JSONException ignored) {
                // plain values
            }
            done.done(r);
        });
    }

    /** Prepares the reusable part of a prompt in the background so the first answer is quicker. */
    void warm(String requestJson) {
        try {
            JSONObject req = new JSONObject(requestJson);
            req.put("maxTokens", 0);
            chat(req.toString(), "warm", r -> { /* nothing to report */ });
        } catch (JSONException ignored) {
            // nothing to warm
        }
    }

    void cancel() {
        LlmNative.cancel(handle);
    }

    /* ------------------------------------------------------------ photos */

    /**
     * Reads a picked/captured photo: fixes its rotation, scales it down (long side 1280 px) and keeps
     * its RGB pixels for the model. Returns {ok, id, width, height, preview (small JPEG data URL)}.
     */
    JSONObject takeImage(Uri uri) {
        ContentResolver cr = app.getContentResolver();
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            try (InputStream in = cr.openInputStream(uri)) {
                BitmapFactory.decodeStream(in, null, bounds);
            }
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return Json.error("This picture could not be opened.");
            int sample = 1;
            while (Math.max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= 1280) sample *= 2;
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sample;
            opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
            Bitmap bmp;
            try (InputStream in = cr.openInputStream(uri)) {
                bmp = BitmapFactory.decodeStream(in, null, opts);
            }
            if (bmp == null) return Json.error("This picture could not be opened.");
            int rotate = 0;
            try (InputStream in = cr.openInputStream(uri)) {
                if (in != null) {
                    int o = new ExifInterface(in).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
                    rotate = o == ExifInterface.ORIENTATION_ROTATE_90 ? 90 : o == ExifInterface.ORIENTATION_ROTATE_180 ? 180
                            : o == ExifInterface.ORIENTATION_ROTATE_270 ? 270 : 0;
                }
            } catch (IOException | RuntimeException ignored) {
                // no EXIF: keep as is
            }
            float scale = Math.min(1f, 1280f / Math.max(bmp.getWidth(), bmp.getHeight()));
            if (rotate != 0 || scale < 1f) {
                Matrix m = new Matrix();
                m.postScale(scale, scale);
                if (rotate != 0) m.postRotate(rotate);
                Bitmap t = Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true);
                if (t != bmp) bmp.recycle();
                bmp = t;
            }
            int w = bmp.getWidth(), h = bmp.getHeight();
            int[] px = new int[w * h];
            bmp.getPixels(px, 0, w, 0, 0, w, h);
            byte[] rgb = new byte[w * h * 3];
            for (int i = 0, j = 0; i < px.length; i++) {
                int c = px[i];
                rgb[j++] = (byte) ((c >> 16) & 0xff);
                rgb[j++] = (byte) ((c >> 8) & 0xff);
                rgb[j++] = (byte) (c & 0xff);
            }
            float ps = Math.min(1f, 360f / Math.max(w, h));
            Bitmap small = ps < 1f ? Bitmap.createScaledBitmap(bmp, Math.max(1, Math.round(w * ps)), Math.max(1, Math.round(h * ps)), true) : bmp;
            ByteArrayOutputStream jpg = new ByteArrayOutputStream();
            small.compress(Bitmap.CompressFormat.JPEG, 72, jpg);
            if (small != bmp) small.recycle();
            bmp.recycle();
            imageRgb = rgb;
            imageW = w;
            imageH = h;
            imageId = "img" + System.currentTimeMillis();
            return Json.of("ok", true, "id", imageId, "width", w, "height", h,
                    "preview", "data:image/jpeg;base64," + Base64.encodeToString(jpg.toByteArray(), Base64.NO_WRAP));
        } catch (IOException | SecurityException e) {
            return Json.error("This picture could not be opened.");
        } catch (OutOfMemoryError e) {
            return Json.error("The picture is too large for the phone's memory.");
        }
    }

    void forgetImage() {
        imageRgb = null;
        imageId = "";
    }
}
