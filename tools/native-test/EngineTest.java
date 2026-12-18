import com.depositmanager.app.LlmNative;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.atomic.*;

/** Desktop test (see run.sh) of the JNI engine with a tiny random model: loading, templates, grammar-forced JSON,
 *  prefix cache + snapshots, streaming UTF-8, cancel, limits and errors. */
public class EngineTest {
    static int fails = 0;
    static void check(boolean c, String msg) { if (!c) { fails++; System.out.println("FAIL " + msg); } else System.out.println("ok   " + msg); }

    public static void main(String[] a) throws Exception {
        String model = a[0], gen = a[1];
        LlmNative.init("");
        long bad = LlmNative.load(gen + "/query.gbnf", 2048, 2);
        check(bad == 0 && LlmNative.lastError().contains("could not be opened"), "non-model file is refused with a message: " + LlmNative.lastError());

        long h = LlmNative.load(model, 2048, 2);
        check(h != 0, "tiny model loads");
        String info = LlmNative.info(h);
        check(info.contains("\"arch\":\"qwen2\"") && info.contains("\"nCtx\":2048"), "info: " + info.substring(0, Math.min(160, info.length())));

        String prompt = LlmNative.format(h, new String[]{"system", "user"}, new String[]{"Be brief.", "வணக்கம் Amma"}, true);
        check(prompt != null && prompt.contains("<|im_start|>system") && prompt.contains("வணக்கம் Amma") && prompt.endsWith("<|im_start|>assistant\n"), "chat template formats Tamil text: " + (prompt == null ? null : prompt.replace("\n", "\\n")));
        check(LlmNative.countTokens(h, "வணக்கம்") > 0, "count tokens of Tamil text");

        String grammar = new String(Files.readAllBytes(Paths.get(gen, "query.gbnf")), "UTF-8");
        String sys = new String(Files.readAllBytes(Paths.get(gen, "query-prompt.txt")), "UTF-8");
        for (int run = 0; run < 3; run++) {
            StringBuilder sb = new StringBuilder();
            long t0 = System.nanoTime();
            int st = LlmNative.chat(h, new String[]{"system", "user"}, new String[]{sys, "Question: which deposits mature in march " + run}, "", grammar, 0.0f, 200,
                    piece -> { sb.append(piece); return true; });
            long ms = (System.nanoTime() - t0) / 1000000;
            String out = sb.toString();
            boolean json = out.startsWith("{\"intent\":") && out.endsWith("}") && out.contains("\"interest\":");
            check(st == LlmNative.OK && json, "grammar forces query JSON (run " + run + ", " + ms + " ms): " + out);
        }
        // different instructions → snapshot of the first prefix kept; then back to the first one
        StringBuilder free = new StringBuilder();
        int st2 = LlmNative.chat(h, new String[]{"system", "user"}, new String[]{"Answer kindly.", "Hello"}, "", "", 0.8f, 24, p -> { free.append(p); return true; });
        check(st2 == LlmNative.OK && free.length() > 0, "free text streams (" + free.length() + " chars)");
        long t1 = System.nanoTime();
        StringBuilder again = new StringBuilder();
        int st3 = LlmNative.chat(h, new String[]{"system", "user"}, new String[]{sys, "Question: total for Amma"}, "", grammar, 0.0f, 200, p -> { again.append(p); return true; });
        check(st3 == LlmNative.OK && again.toString().startsWith("{\"intent\":"), "switching back reuses the saved prefix (" + (System.nanoTime() - t1) / 1000000 + " ms)");

        // extraction grammar
        String eg = new String(Files.readAllBytes(Paths.get(gen, "extract.gbnf")), "UTF-8");
        StringBuilder ex = new StringBuilder();
        int st4 = LlmNative.chat(h, new String[]{"system", "user"}, new String[]{"Fill JSON.", "Amma 50000 SBI 7.1% 1 year"}, "", eg, 0.0f, 400, p -> { ex.append(p); return true; });
        check(st4 == LlmNative.OK && ex.toString().startsWith("{\"member\":\"") && ex.toString().endsWith("}"), "extraction grammar output: " + ex);

        // stop from the listener
        AtomicInteger n = new AtomicInteger();
        int st5 = LlmNative.chat(h, new String[]{"system", "user"}, new String[]{"x", "Tell a long story"}, "", "", 0.8f, 200, p -> n.incrementAndGet() < 3);
        check(st5 == LlmNative.OK && n.get() == 3, "listener can stop early (" + n.get() + " pieces)");

        // cancel from another thread during a long answer
        AtomicInteger pieces = new AtomicInteger();
        Thread canceller = new Thread(() -> { try { Thread.sleep(30); } catch (InterruptedException ignored) {} LlmNative.cancel(h); });
        canceller.start();
        int st6 = LlmNative.chat(h, new String[]{"system", "user"}, new String[]{"x", "Tell a very long story"}, "", "", 0.8f, 1500, p -> { pieces.incrementAndGet(); try { Thread.sleep(2); } catch (InterruptedException ignored) {} return true; });
        canceller.join();
        check(st6 == LlmNative.CANCELLED, "cancel stops generation (status " + st6 + ", " + pieces.get() + " pieces)");
        StringBuilder after = new StringBuilder();
        int st7 = LlmNative.chat(h, new String[]{"system", "user"}, new String[]{sys, "Question: after cancel"}, "", grammar, 0.0f, 200, p -> { after.append(p); return true; });
        check(st7 == LlmNative.OK && after.toString().startsWith("{\"intent\":"), "engine works again after cancel");

        // too long
        StringBuilder big = new StringBuilder();
        for (int i = 0; i < 3000; i++) big.append("deposit ");
        int st8 = LlmNative.chat(h, new String[]{"user"}, new String[]{big.toString()}, "", "", 0.0f, 50, null);
        check(st8 == LlmNative.TOO_LONG && LlmNative.lastError().contains("too long"), "too long prompt is refused: " + LlmNative.lastError());

        // bad grammar
        int st9 = LlmNative.chat(h, new String[]{"user"}, new String[]{"hi"}, "", "root ::= (", 0.0f, 10, null);
        check(st9 == LlmNative.ERROR, "broken grammar gives an error: " + LlmNative.lastError());

        // warm-up only
        int st10 = LlmNative.chat(h, new String[]{"system", "user"}, new String[]{sys, "x"}, "", "", 0.0f, 0, null);
        check(st10 == LlmNative.OK, "warm-up (0 tokens) prepares the prefix");

        LlmNative.free(h);
        // photo reader: error paths (a text model is not a vision add-on)
        long hv = LlmNative.load(model, 2048, 2);
        check(LlmNative.mediaMarker().length() > 0 && !LlmNative.hasVision(hv), "no photo reader until one is loaded");
        check(!LlmNative.loadVision(hv, model, 512) && LlmNative.lastError().contains("does not match"), "a wrong add-on file is refused: " + LlmNative.lastError());
        int sv = LlmNative.visionChat(hv, new String[]{"user"}, new String[]{LlmNative.mediaMarker() + " read"}, new byte[12], 2, 2, "", 0f, 10, null);
        check(sv == LlmNative.ERROR && LlmNative.lastError().contains("not loaded"), "reading a photo without the add-on gives an error");
        LlmNative.free(hv);

        System.out.println(fails == 0 ? "ALL ENGINE TESTS PASSED" : fails + " FAILED");
        System.exit(fails == 0 ? 0 : 1);
    }
}
