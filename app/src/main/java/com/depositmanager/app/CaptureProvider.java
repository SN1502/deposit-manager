package com.depositmanager.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;

/**
 * Gives the camera app one place to write a receipt photo (a single file in the app's cache), with
 * temporary write permission for that one request. The photo is deleted as soon as it has been read.
 */
public class CaptureProvider extends ContentProvider {
    static final String DIR = "capture";
    static final String NAME = "receipt.jpg";

    static String authority(Context c) {
        return c.getPackageName() + ".capture";
    }

    static Uri uri(Context c) {
        return new Uri.Builder().scheme("content").authority(authority(c)).appendPath(NAME).build();
    }

    private static File file(Context c) {
        File d = new File(c.getCacheDir(), DIR);
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return new File(d, NAME);
    }

    /** Empties the photo file and returns the Uri the camera app should write to. */
    static Uri prepare(Context c) {
        File f = file(c);
        try {
            //noinspection ResultOfMethodCallIgnored
            f.delete();
            //noinspection ResultOfMethodCallIgnored
            f.createNewFile();
        } catch (IOException ignored) {
            // openFile creates it if needed
        }
        return uri(c);
    }

    static void clear(Context c) {
        //noinspection ResultOfMethodCallIgnored
        file(c).delete();
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        Context c = getContext();
        if (c == null || !NAME.equals(uri.getLastPathSegment())) throw new FileNotFoundException();
        int m = ParcelFileDescriptor.parseMode(mode == null ? "r" : mode);
        return ParcelFileDescriptor.open(file(c), m | ParcelFileDescriptor.MODE_CREATE);
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        Context c = getContext();
        MatrixCursor cur = new MatrixCursor(new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE});
        if (c != null && NAME.equals(uri.getLastPathSegment())) cur.addRow(new Object[]{NAME, file(c).length()});
        return cur;
    }

    @Override
    public String getType(Uri uri) {
        return "image/jpeg";
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
