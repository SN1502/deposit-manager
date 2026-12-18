package com.depositmanager.app;

import java.nio.charset.StandardCharsets;

/**
 * The on-device AI engine (llama.cpp, in libdmllm.so). Plain Java with no Android classes, so the
 * same code is tested on a desktop JVM.
 *
 * All calls for one handle must come from one worker thread, except {@link #cancel(long)}.
 */
public final class LlmNative {
    public static final int OK = 0;
    public static final int CANCELLED = 1;
    public static final int ERROR = -1;
    public static final int TOO_LONG = -2;

    private static boolean loaded = false;

    private LlmNative() {}

    /** Receives the answer as it is written. Return false to stop early. */
    public interface TextListener {
        boolean onText(String piece);
    }

    /** Loads the native library and its CPU back ends. {@code libDir} is the app's native library folder. */
    public static synchronized void init(String libDir) {
        if (!loaded) {
            System.loadLibrary("dmllm");
            loaded = true;
        }
        nativeInit(libDir == null ? "" : libDir);
    }

    public static boolean isLoaded() {
        return loaded;
    }

    public static long load(String modelPath, int contextSize, int threads) {
        return nativeLoad(modelPath, contextSize, threads);
    }

    public static String lastError() {
        String s = nativeLastError();
        return s == null ? "" : s;
    }

    public static String info(long handle) {
        return nativeInfo(handle);
    }

    public static int countTokens(long handle, String text) {
        return nativeCountTokens(handle, text == null ? "" : text);
    }

    public static String format(long handle, String[] roles, String[] contents, boolean addGenerationPrompt) {
        return nativeFormat(handle, roles, contents, addGenerationPrompt);
    }

    /**
     * Runs one chat request. Everything before the last message is cached between requests, so keep
     * instructions in the earlier messages and put what changes in the last one.
     *
     * @param grammar   GBNF grammar the answer must follow, or empty for free text
     * @param maxTokens 0 only prepares (warms up) the cached part
     * @return {@link #OK}, {@link #CANCELLED}, {@link #ERROR} or {@link #TOO_LONG}
     */
    public static int chat(long handle, String[] roles, String[] contents, String prefill, String grammar,
                           float temperature, int maxTokens, TextListener listener) {
        Utf8Listener bridge = listener == null ? null : new Utf8Listener(listener);
        return nativeChat(handle, roles, contents, prefill == null ? "" : prefill, grammar == null ? "" : grammar,
                temperature, maxTokens, bridge);
    }

    /** The text that marks where the picture goes in a message (put it in the last message). */
    public static String mediaMarker() {
        return nativeMediaMarker();
    }

    /** Loads the model's vision add-on (mmproj file). Returns false with {@link #lastError()} on failure. */
    public static boolean loadVision(long handle, String mmprojPath, int maxImageTokens) {
        return nativeLoadVision(handle, mmprojPath, maxImageTokens);
    }

    public static boolean hasVision(long handle) {
        return handle != 0 && nativeHasVision(handle);
    }

    /** Like {@link #chat}, with a picture given as RGB bytes (3 per pixel, row by row). */
    public static int visionChat(long handle, String[] roles, String[] contents, byte[] rgb, int width, int height,
                                 String grammar, float temperature, int maxTokens, TextListener listener) {
        Utf8Listener bridge = listener == null ? null : new Utf8Listener(listener);
        return nativeVisionChat(handle, roles, contents, rgb, width, height, grammar == null ? "" : grammar,
                temperature, maxTokens, bridge);
    }

    public static void cancel(long handle) {
        if (handle != 0) nativeCancel(handle);
    }

    public static void free(long handle) {
        if (handle != 0) nativeFree(handle);
    }

    /** Native code hands over complete UTF-8 pieces; decode them here (JNI's own strings are not real UTF-8). */
    static final class Utf8Listener {
        private final TextListener target;

        Utf8Listener(TextListener target) {
            this.target = target;
        }

        @SuppressWarnings("unused") // called from native code
        boolean onBytes(byte[] utf8) {
            return target.onText(new String(utf8, StandardCharsets.UTF_8));
        }
    }

    private static native void nativeInit(String libDir);
    private static native String nativeLastError();
    private static native long nativeLoad(String path, int nCtx, int nThreads);
    private static native String nativeInfo(long handle);
    private static native int nativeCountTokens(long handle, String text);
    private static native String nativeFormat(long handle, String[] roles, String[] contents, boolean addGenerationPrompt);
    private static native int nativeChat(long handle, String[] roles, String[] contents, String prefill, String grammar,
                                         float temperature, int maxTokens, Object listener);
    private static native String nativeMediaMarker();
    private static native boolean nativeLoadVision(long handle, String path, int maxImageTokens);
    private static native boolean nativeHasVision(long handle);
    private static native int nativeVisionChat(long handle, String[] roles, String[] contents, byte[] rgb, int width,
                                               int height, String grammar, float temperature, int maxTokens, Object listener);
    private static native void nativeCancel(long handle);
    private static native void nativeFree(long handle);
}
