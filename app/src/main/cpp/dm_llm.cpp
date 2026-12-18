// Deposit Manager on-device AI engine: a small JNI wrapper around llama.cpp.
//
// One loaded model = one Engine. Everything runs on the caller's thread; the Java side runs one
// request at a time on its own worker thread and may call nativeCancel() from any thread.
//
// What the wrapper adds on top of llama.cpp:
//  * the model's own chat template (Jinja, thinking switched off) turns messages into a prompt;
//  * an optional GBNF grammar forces the answer into a fixed JSON shape;
//  * the part of the prompt that does not change between requests (instructions, examples) is
//    decoded once and kept: either still in memory, or as a saved state snapshot that is restored
//    in milliseconds. This works for every model family, including hybrid/recurrent ones whose
//    memory cannot be partly rolled back;
//  * text is streamed back to Java as complete UTF-8 pieces (Tamil letters are never split);
//  * an optional vision add-on (the model's mmproj file) lets the same model read a photo, e.g. a
//    deposit receipt. Images never leave the phone.

#include <jni.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <list>
#include <mutex>
#include <string>
#include <vector>

#include "chat.h"
#include "common.h"
#include "llama.h"
#include "mtmd.h"
#include "mtmd-helper.h"
#include "sampling.h"

#if defined(__ANDROID__)
#include <android/log.h>
#define DM_LOG(prio, ...) __android_log_print(prio, "DepositManagerAI", __VA_ARGS__)
#define DM_INFO ANDROID_LOG_INFO
#define DM_WARN ANDROID_LOG_WARN
#define DM_ERR ANDROID_LOG_ERROR
#else
#include <cstdio>
#define DM_INFO 0
#define DM_WARN 1
#define DM_ERR 2
#define DM_LOG(prio, ...) do { if ((prio) >= DM_WARN) { std::fprintf(stderr, __VA_ARGS__); std::fputc('\n', stderr); } } while (0)
#endif

namespace {

constexpr int STATUS_OK = 0;
constexpr int STATUS_CANCELLED = 1;
constexpr int STATUS_ERROR = -1;
constexpr int STATUS_TOO_LONG = -2;

constexpr size_t MAX_SNAPSHOTS = 3;
constexpr size_t MAX_SNAPSHOT_BYTES = 96u * 1024u * 1024u;  // never keep a single snapshot bigger than this
const char *const USER_MARK = "\x1f@@DM_USER_TEXT@@\x1f";

std::mutex g_err_mu;
std::string g_last_error;

void set_error(const std::string &msg) {
    std::lock_guard<std::mutex> lock(g_err_mu);
    g_last_error = msg;
    DM_LOG(DM_ERR, "%s", msg.c_str());
}

struct Snapshot {
    std::vector<llama_token> tokens;
    std::vector<uint8_t> data;
};

struct Engine {
    llama_model *model = nullptr;
    llama_context *ctx = nullptr;
    const llama_vocab *vocab = nullptr;
    common_chat_templates_ptr templates;
    common_batch batch;
    mtmd_context *vision = nullptr;     // optional image reader
    int n_ctx = 0;
    int n_batch = 0;
    int n_threads = 0;
    std::vector<llama_token> cached;   // tokens currently in the model's memory (sequence 0)
    std::list<Snapshot> snapshots;     // most recently used first
    std::atomic<bool> cancel{false};
    std::mutex run_mu;                 // one request at a time
};

bool abort_cb(void *data) {
    return static_cast<Engine *>(data)->cancel.load();
}

void log_cb(enum ggml_log_level level, const char *text, void * /*user*/) {
    if (level == GGML_LOG_LEVEL_ERROR) DM_LOG(DM_ERR, "%s", text);
    else if (level == GGML_LOG_LEVEL_WARN) DM_LOG(DM_WARN, "%s", text);
}

std::string jstr(JNIEnv *env, jstring s) {
    if (!s) return std::string();
    const jsize n = env->GetStringUTFLength(s);
    std::string out;
    // GetStringUTFChars gives "modified UTF-8"; go through Java's encoder for real UTF-8 instead.
    jclass str_cls = env->FindClass("java/lang/String");
    jmethodID get_bytes = env->GetMethodID(str_cls, "getBytes", "(Ljava/lang/String;)[B");
    jstring utf8 = env->NewStringUTF("UTF-8");
    auto bytes = (jbyteArray) env->CallObjectMethod(s, get_bytes, utf8);
    if (bytes && !env->ExceptionCheck()) {
        const jsize len = env->GetArrayLength(bytes);
        out.resize((size_t) len);
        if (len > 0) env->GetByteArrayRegion(bytes, 0, len, reinterpret_cast<jbyte *>(&out[0]));
    } else {
        env->ExceptionClear();
        const char *c = env->GetStringUTFChars(s, nullptr);
        out.assign(c, (size_t) n);
        env->ReleaseStringUTFChars(s, c);
    }
    if (bytes) env->DeleteLocalRef(bytes);
    env->DeleteLocalRef(utf8);
    env->DeleteLocalRef(str_cls);
    return out;
}

jstring to_jstring(JNIEnv *env, const std::string &s) {
    jbyteArray arr = env->NewByteArray((jsize) s.size());
    if (!s.empty()) env->SetByteArrayRegion(arr, 0, (jsize) s.size(), reinterpret_cast<const jbyte *>(s.data()));
    jclass str_cls = env->FindClass("java/lang/String");
    jmethodID ctor = env->GetMethodID(str_cls, "<init>", "([BLjava/lang/String;)V");
    jstring utf8 = env->NewStringUTF("UTF-8");
    auto out = (jstring) env->NewObject(str_cls, ctor, arr, utf8);
    env->DeleteLocalRef(arr);
    env->DeleteLocalRef(utf8);
    env->DeleteLocalRef(str_cls);
    return out;
}

std::vector<std::string> jstr_array(JNIEnv *env, jobjectArray arr) {
    std::vector<std::string> out;
    if (!arr) return out;
    const jsize n = env->GetArrayLength(arr);
    for (jsize i = 0; i < n; i++) {
        auto s = (jstring) env->GetObjectArrayElement(arr, i);
        out.push_back(jstr(env, s));
        if (s) env->DeleteLocalRef(s);
    }
    return out;
}

std::string json_escape(const std::string &s) {
    std::string o;
    o.reserve(s.size() + 8);
    for (unsigned char c : s) {
        switch (c) {
            case '"': o += "\\\""; break;
            case '\\': o += "\\\\"; break;
            case '\n': o += "\\n"; break;
            case '\r': o += "\\r"; break;
            case '\t': o += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof buf, "\\u%04x", c);
                    o += buf;
                } else {
                    o += (char) c;
                }
        }
    }
    return o;
}

// Length of the longest prefix of s that ends on a complete UTF-8 character.
size_t utf8_complete_len(const std::string &s) {
    const size_t n = s.size();
    size_t i = n;
    // walk back over at most 3 continuation bytes to the lead byte of the last character
    size_t back = 0;
    while (i > 0 && back < 4) {
        const unsigned char c = (unsigned char) s[i - 1];
        if ((c & 0xC0) != 0x80) {
            size_t need = 1;
            if ((c & 0xE0) == 0xC0) need = 2;
            else if ((c & 0xF0) == 0xE0) need = 3;
            else if ((c & 0xF8) == 0xF0) need = 4;
            const size_t have = n - (i - 1);
            return have >= need ? n : i - 1;
        }
        i--;
        back++;
    }
    return n;  // not valid UTF-8 at all; pass it through rather than holding it forever
}

bool decode_tokens(Engine *e, const std::vector<llama_token> &tokens, int start_pos, bool last_logits) {
    for (size_t i = 0; i < tokens.size(); i += (size_t) e->n_batch) {
        if (e->cancel.load()) return false;
        const size_t n = std::min(tokens.size() - i, (size_t) e->n_batch);
        e->batch.clear();
        for (size_t j = 0; j < n; j++) {
            const bool want = last_logits && (i + j == tokens.size() - 1);
            e->batch.add(tokens[i + j], start_pos + (int) (i + j), 0, want);
        }
        const int rc = llama_process(e->ctx, LLAMA_PROCESS_TYPE_DECODE, e->batch.get());
        if (rc != 0) {
            if (!e->cancel.load()) set_error("The model could not process the text (code " + std::to_string(rc) + ").");
            return false;
        }
    }
    return true;
}

void reset_memory(Engine *e) {
    llama_memory_clear(llama_get_memory(e->ctx), true);
    e->cached.clear();
}

void save_snapshot(Engine *e) {
    const size_t size = llama_state_seq_get_size(e->ctx, 0);
    if (size == 0 || size > MAX_SNAPSHOT_BYTES) return;
    Snapshot s;
    s.tokens = e->cached;
    s.data.resize(size);
    if (llama_state_seq_get_data(e->ctx, s.data.data(), size, 0) == 0) return;
    e->snapshots.remove_if([&](const Snapshot &o) { return o.tokens == s.tokens; });
    e->snapshots.push_front(std::move(s));
    while (e->snapshots.size() > MAX_SNAPSHOTS) e->snapshots.pop_back();
}

// Make the model's memory hold exactly `prefix` (and nothing after it).
bool prepare_prefix(Engine *e, const std::vector<llama_token> &prefix) {
    llama_memory_t mem = llama_get_memory(e->ctx);
    const size_t n = prefix.size();
    if (n == 0) {
        reset_memory(e);
        return true;
    }
    // 1. Memory already starts with the prefix: drop whatever followed it.
    if (e->cached.size() >= n && std::equal(prefix.begin(), prefix.end(), e->cached.begin())) {
        if (e->cached.size() == n) return true;
        if (llama_memory_seq_rm(mem, 0, (llama_pos) n, -1)) {
            e->cached.resize(n);
            return true;
        }
    }
    // 2. A saved snapshot of this prefix: restore it.
    for (auto it = e->snapshots.begin(); it != e->snapshots.end(); ++it) {
        if (it->tokens != prefix) continue;
        llama_memory_clear(mem, true);
        if (llama_state_seq_set_data(e->ctx, it->data.data(), it->data.size(), 0) > 0) {
            e->cached = prefix;
            e->snapshots.splice(e->snapshots.begin(), e->snapshots, it);
            return true;
        }
        e->snapshots.erase(it);
        break;
    }
    // 3. Decode it from scratch and keep a snapshot for next time.
    reset_memory(e);
    if (!decode_tokens(e, prefix, 0, false)) {
        reset_memory(e);
        return false;
    }
    e->cached = prefix;
    save_snapshot(e);
    return true;
}

std::string apply_template(Engine *e, const std::vector<std::string> &roles,
                           const std::vector<std::string> &contents, bool add_generation_prompt) {
    common_chat_templates_inputs in;
    for (size_t i = 0; i < roles.size() && i < contents.size(); i++) {
        common_chat_msg m;
        m.role = roles[i];
        m.content = contents[i];
        in.messages.push_back(m);
    }
    in.add_generation_prompt = add_generation_prompt;
    in.enable_thinking = false;
    in.use_jinja = true;
    try {
        return common_chat_templates_apply(e->templates.get(), in).prompt.str();
    } catch (const std::exception &ex) {
        DM_LOG(DM_WARN, "Jinja chat template failed (%s); using the built-in one", ex.what());
    }
    in.use_jinja = false;
    return common_chat_templates_apply(e->templates.get(), in).prompt.str();
}


// Samples up to `budget` tokens after a prompt whose last token sits at position start_pos - 1 and
// has logits ready. Streams complete UTF-8 pieces to the listener. Returns STATUS_*.
int generate(Engine *e, JNIEnv *env, jobject listener, jmethodID on_bytes, const std::string &grammar,
             float temp, int budget, int start_pos) {
    common_params_sampling sp;
    sp.temp = temp;
    sp.top_k = 40;
    sp.top_p = 0.9f;
    sp.min_p = 0.05f;
    sp.penalty_last_n = 64;
    sp.penalty_repeat = temp > 0.0f ? 1.05f : 1.0f;
    sp.seed = 1234;
    if (!grammar.empty()) sp.grammar = common_grammar(COMMON_GRAMMAR_TYPE_USER, grammar);
    common_sampler *smpl = common_sampler_init(e->model, sp);  // throws when the grammar is broken
    if (!smpl) {
        set_error("The answer format (grammar) could not be prepared.");
        return STATUS_ERROR;
    }
    int status = STATUS_OK;
    std::string pending;
    int pos = start_pos;
    for (int i = 0; i < budget; i++) {
        if (e->cancel.load()) {
            status = STATUS_CANCELLED;
            break;
        }
        const llama_token tok = common_sampler_sample(smpl, e->ctx, -1);
        common_sampler_accept(smpl, tok, true);
        if (llama_vocab_is_eog(e->vocab, tok)) break;

        pending += common_token_to_piece(e->vocab, tok, false);
        const size_t ready = utf8_complete_len(pending);
        if (ready > 0 && listener) {
            jbyteArray arr = env->NewByteArray((jsize) ready);
            env->SetByteArrayRegion(arr, 0, (jsize) ready, reinterpret_cast<const jbyte *>(pending.data()));
            const jboolean more = env->CallBooleanMethod(listener, on_bytes, arr);
            env->DeleteLocalRef(arr);
            pending.erase(0, ready);
            if (env->ExceptionCheck()) {
                env->ExceptionClear();
                status = STATUS_CANCELLED;
                break;
            }
            if (!more) break;
        }
        if (i == budget - 1 || pos + 1 >= e->n_ctx) break;  // no need to read the last token

        e->batch.clear();
        e->batch.add(tok, pos, 0, true);
        if (llama_process(e->ctx, LLAMA_PROCESS_TYPE_DECODE, e->batch.get()) != 0) {
            if (e->cancel.load()) {
                status = STATUS_CANCELLED;
            } else {
                set_error("The model stopped while writing the answer.");
                status = STATUS_ERROR;
            }
            reset_memory(e);
            break;
        }
        if ((int) e->cached.size() == pos) e->cached.push_back(tok);  // memory still matches `cached`
        pos++;
    }
    if (!pending.empty() && listener && status == STATUS_OK) {
        jbyteArray arr = env->NewByteArray((jsize) pending.size());
        env->SetByteArrayRegion(arr, 0, (jsize) pending.size(), reinterpret_cast<const jbyte *>(pending.data()));
        env->CallBooleanMethod(listener, on_bytes, arr);
        env->DeleteLocalRef(arr);
        if (env->ExceptionCheck()) env->ExceptionClear();
    }
    common_sampler_free(smpl);
    return status;
}

}  // namespace

extern "C" {

JNIEXPORT void JNICALL
Java_com_depositmanager_app_LlmNative_nativeInit(JNIEnv *env, jclass, jstring jlib_dir) {
    static std::once_flag once;
    const std::string dir = jstr(env, jlib_dir);
    std::call_once(once, [&]() {
        llama_log_set(log_cb, nullptr);
        mtmd_helper_log_set(log_cb, nullptr);
        if (!dir.empty()) ggml_backend_load_all_from_path(dir.c_str());
        llama_backend_init();
    });
}

JNIEXPORT jstring JNICALL
Java_com_depositmanager_app_LlmNative_nativeLastError(JNIEnv *env, jclass) {
    std::lock_guard<std::mutex> lock(g_err_mu);
    return to_jstring(env, g_last_error);
}

JNIEXPORT jlong JNICALL
Java_com_depositmanager_app_LlmNative_nativeLoad(JNIEnv *env, jclass, jstring jpath, jint n_ctx, jint n_threads) {
    const std::string path = jstr(env, jpath);
    set_error("");
    auto *e = new Engine();
    try {
        llama_model_params mp = llama_model_default_params();
        e->model = llama_model_load_from_file(path.c_str(), mp);
        if (!e->model) {
            set_error("This file could not be opened as an AI model. It may be incomplete or not a GGUF model.");
            delete e;
            return 0;
        }
        e->vocab = llama_model_get_vocab(e->model);
        const int train_ctx = llama_model_n_ctx_train(e->model);
        int want_ctx = n_ctx > 0 ? n_ctx : 4096;
        if (train_ctx > 0 && want_ctx > train_ctx) want_ctx = train_ctx;

        llama_context_params cp = llama_context_default_params();
        cp.n_ctx = (uint32_t) want_ctx;
        cp.n_batch = 512;
        cp.n_ubatch = 512;
        cp.n_threads = std::max(1, (int) n_threads);
        cp.n_threads_batch = std::max(1, (int) n_threads);
        e->ctx = llama_init_from_model(e->model, cp);
        if (!e->ctx) {
            set_error("Not enough free memory to start the AI model. Close other apps or pick a smaller model.");
            llama_model_free(e->model);
            delete e;
            return 0;
        }
        llama_set_abort_callback(e->ctx, abort_cb, e);
        e->n_ctx = (int) llama_n_ctx(e->ctx);
        e->n_batch = (int) llama_n_batch(e->ctx);
        e->n_threads = cp.n_threads;
        e->batch = common_batch(e->ctx);
        e->templates = common_chat_templates_init(e->model, "");
        return (jlong) (intptr_t) e;
    } catch (const std::exception &ex) {
        set_error(std::string("The AI model could not start: ") + ex.what());
        if (e->ctx) llama_free(e->ctx);
        if (e->model) llama_model_free(e->model);
        delete e;
        return 0;
    }
}

JNIEXPORT jstring JNICALL
Java_com_depositmanager_app_LlmNative_nativeInfo(JNIEnv *env, jclass, jlong handle) {
    auto *e = (Engine *) (intptr_t) handle;
    if (!e) return to_jstring(env, "{}");
    char desc[256] = {0};
    llama_model_desc(e->model, desc, sizeof desc);
    std::string arch;
    char buf[256] = {0};
    if (llama_model_meta_val_str(e->model, "general.architecture", buf, sizeof buf) > 0) arch = buf;
    std::string name;
    if (llama_model_meta_val_str(e->model, "general.name", buf, sizeof buf) > 0) name = buf;
    std::string o = "{";
    o += "\"desc\":\"" + json_escape(desc) + "\",";
    o += "\"name\":\"" + json_escape(name) + "\",";
    o += "\"arch\":\"" + json_escape(arch) + "\",";
    o += "\"sizeBytes\":" + std::to_string(llama_model_size(e->model)) + ",";
    o += "\"params\":" + std::to_string(llama_model_n_params(e->model)) + ",";
    o += "\"nCtxTrain\":" + std::to_string(llama_model_n_ctx_train(e->model)) + ",";
    o += "\"nCtx\":" + std::to_string(e->n_ctx) + ",";
    o += "\"nThreads\":" + std::to_string(e->n_threads) + ",";
    o += "\"system\":\"" + json_escape(llama_print_system_info()) + "\"";
    o += "}";
    return to_jstring(env, o);
}

JNIEXPORT jint JNICALL
Java_com_depositmanager_app_LlmNative_nativeCountTokens(JNIEnv *env, jclass, jlong handle, jstring jtext) {
    auto *e = (Engine *) (intptr_t) handle;
    if (!e) return -1;
    return (jint) common_tokenize(e->vocab, jstr(env, jtext), false, true).size();
}

JNIEXPORT jstring JNICALL
Java_com_depositmanager_app_LlmNative_nativeFormat(JNIEnv *env, jclass, jlong handle, jobjectArray jroles,
                                                   jobjectArray jcontents, jboolean add_generation_prompt) {
    auto *e = (Engine *) (intptr_t) handle;
    if (!e) return nullptr;
    try {
        return to_jstring(env, apply_template(e, jstr_array(env, jroles), jstr_array(env, jcontents),
                                              add_generation_prompt));
    } catch (const std::exception &ex) {
        set_error(std::string("Chat template error: ") + ex.what());
        return nullptr;
    }
}

// Runs one chat request. The last message is the one that changes between requests; everything
// before it is treated as the reusable prefix. Returns STATUS_* and streams UTF-8 bytes to
// listener.onBytes(byte[]) (returning false from it stops generation).
JNIEXPORT jint JNICALL
Java_com_depositmanager_app_LlmNative_nativeChat(JNIEnv *env, jclass, jlong handle, jobjectArray jroles,
                                                 jobjectArray jcontents, jstring jprefill, jstring jgrammar,
                                                 jfloat temp, jint max_tokens, jobject listener) {
    auto *e = (Engine *) (intptr_t) handle;
    if (!e) {
        set_error("The AI model is not loaded.");
        return STATUS_ERROR;
    }
    std::lock_guard<std::mutex> run_lock(e->run_mu);
    e->cancel.store(false);
    set_error("");

    std::vector<std::string> roles = jstr_array(env, jroles);
    std::vector<std::string> contents = jstr_array(env, jcontents);
    const std::string prefill = jstr(env, jprefill);
    const std::string grammar = jstr(env, jgrammar);
    if (roles.empty() || roles.size() != contents.size()) {
        set_error("Nothing to ask the model.");
        return STATUS_ERROR;
    }

    jclass lcls = listener ? env->GetObjectClass(listener) : nullptr;
    jmethodID on_bytes = lcls ? env->GetMethodID(lcls, "onBytes", "([B)Z") : nullptr;
    if (listener && !on_bytes) {
        env->ExceptionClear();
        set_error("Internal error: listener has no onBytes method.");
        return STATUS_ERROR;
    }

    int status = STATUS_OK;
    try {
        // ---- build the prompt and find the reusable prefix
        std::string full = apply_template(e, roles, contents, true) + prefill;
        std::vector<std::string> probe_contents = contents;
        probe_contents.back() = USER_MARK;
        const std::string probe = apply_template(e, roles, probe_contents, true);
        std::string prefix;
        const size_t mark_at = probe.find(USER_MARK);
        if (mark_at != std::string::npos && full.compare(0, mark_at, probe, 0, mark_at) == 0) {
            prefix = full.substr(0, mark_at);
        }
        const std::string rest = full.substr(prefix.size());

        std::vector<llama_token> ptoks;
        if (!prefix.empty()) ptoks = common_tokenize(e->vocab, prefix, true, true);
        std::vector<llama_token> rtoks = common_tokenize(e->vocab, rest, prefix.empty(), true);
        if (rtoks.empty()) {
            // Keep at least one token to evaluate so there are fresh logits to sample from.
            if (ptoks.empty()) {
                set_error("Nothing to ask the model.");
                return STATUS_ERROR;
            }
            rtoks.push_back(ptoks.back());
            ptoks.pop_back();
        }
        const int n_prompt = (int) (ptoks.size() + rtoks.size());
        const int budget = std::max(0, (int) max_tokens);
        if (n_prompt + budget + 4 > e->n_ctx) {
            set_error("The question and data are too long for the model (" + std::to_string(n_prompt) +
                      " tokens; the limit is " + std::to_string(e->n_ctx - budget - 4) + ").");
            return STATUS_TOO_LONG;
        }

        // ---- reuse or rebuild the prefix, then read the rest of the prompt
        if (!prepare_prefix(e, ptoks)) {
            if (e->cancel.load()) return STATUS_CANCELLED;
            return STATUS_ERROR;
        }
        if (budget == 0) return STATUS_OK;  // warm-up only: prefix is ready
        if (!decode_tokens(e, rtoks, (int) ptoks.size(), true)) {
            reset_memory(e);
            return e->cancel.load() ? STATUS_CANCELLED : STATUS_ERROR;
        }
        e->cached.insert(e->cached.end(), rtoks.begin(), rtoks.end());

        status = generate(e, env, listener, on_bytes, grammar, temp, budget, n_prompt);
    } catch (const std::exception &ex) {
        set_error(std::string("AI error: ") + ex.what());
        status = STATUS_ERROR;
        reset_memory(e);
    }
    if (lcls) env->DeleteLocalRef(lcls);
    return status;
}

JNIEXPORT jstring JNICALL
Java_com_depositmanager_app_LlmNative_nativeMediaMarker(JNIEnv *env, jclass) {
    return to_jstring(env, mtmd_default_marker());
}

// Loads the vision add-on (mmproj file) for the loaded model. Returns true when images can be read.
JNIEXPORT jboolean JNICALL
Java_com_depositmanager_app_LlmNative_nativeLoadVision(JNIEnv *env, jclass, jlong handle, jstring jpath, jint max_image_tokens) {
    auto *e = (Engine *) (intptr_t) handle;
    if (!e) {
        set_error("The AI model is not loaded.");
        return JNI_FALSE;
    }
    std::lock_guard<std::mutex> run_lock(e->run_mu);
    set_error("");
    if (e->vision) {
        mtmd_free(e->vision);
        e->vision = nullptr;
    }
    const std::string path = jstr(env, jpath);
    try {
        mtmd_context_params mp = mtmd_context_params_default();
        mp.use_gpu = false;
        mp.print_timings = false;
        mp.warmup = false;
        mp.n_threads = e->n_threads;
        if (max_image_tokens > 0) mp.image_max_tokens = max_image_tokens;
        e->vision = mtmd_init_from_file(path.c_str(), e->model, mp);
    } catch (const std::exception &ex) {
        e->vision = nullptr;
        set_error(std::string("The photo reader could not start: ") + ex.what());
        return JNI_FALSE;
    }
    if (!e->vision) {
        set_error("The photo reader file does not match this AI model, or it is incomplete.");
        return JNI_FALSE;
    }
    if (!mtmd_support_vision(e->vision)) {
        mtmd_free(e->vision);
        e->vision = nullptr;
        set_error("This add-on file cannot read images.");
        return JNI_FALSE;
    }
    return JNI_TRUE;
}

JNIEXPORT jboolean JNICALL
Java_com_depositmanager_app_LlmNative_nativeHasVision(JNIEnv *, jclass, jlong handle) {
    auto *e = (Engine *) (intptr_t) handle;
    return e && e->vision ? JNI_TRUE : JNI_FALSE;
}

// Like nativeChat, but the last message contains the media marker and `rgb` is the picture
// (width x height, 3 bytes per pixel). The image is read fresh every time (no prefix cache).
JNIEXPORT jint JNICALL
Java_com_depositmanager_app_LlmNative_nativeVisionChat(JNIEnv *env, jclass, jlong handle, jobjectArray jroles,
                                                       jobjectArray jcontents, jbyteArray jrgb, jint width, jint height,
                                                       jstring jgrammar, jfloat temp, jint max_tokens, jobject listener) {
    auto *e = (Engine *) (intptr_t) handle;
    if (!e) {
        set_error("The AI model is not loaded.");
        return STATUS_ERROR;
    }
    std::lock_guard<std::mutex> run_lock(e->run_mu);
    e->cancel.store(false);
    set_error("");
    if (!e->vision) {
        set_error("The photo reader is not loaded.");
        return STATUS_ERROR;
    }
    const jsize n_bytes = jrgb ? env->GetArrayLength(jrgb) : 0;
    if (width <= 0 || height <= 0 || n_bytes != width * height * 3) {
        set_error("The picture could not be read.");
        return STATUS_ERROR;
    }
    std::vector<std::string> roles = jstr_array(env, jroles);
    std::vector<std::string> contents = jstr_array(env, jcontents);
    const std::string grammar = jstr(env, jgrammar);
    if (roles.empty() || roles.size() != contents.size()) {
        set_error("Nothing to ask the model.");
        return STATUS_ERROR;
    }
    jclass lcls = listener ? env->GetObjectClass(listener) : nullptr;
    jmethodID on_bytes = lcls ? env->GetMethodID(lcls, "onBytes", "([B)Z") : nullptr;
    if (listener && !on_bytes) {
        env->ExceptionClear();
        set_error("Internal error: listener has no onBytes method.");
        return STATUS_ERROR;
    }

    int status = STATUS_OK;
    mtmd_bitmap *bmp = nullptr;
    mtmd_input_chunks *chunks = nullptr;
    try {
        std::vector<unsigned char> rgb((size_t) n_bytes);
        env->GetByteArrayRegion(jrgb, 0, n_bytes, reinterpret_cast<jbyte *>(rgb.data()));
        bmp = mtmd_bitmap_init((uint32_t) width, (uint32_t) height, rgb.data());
        const std::string prompt = apply_template(e, roles, contents, true);
        mtmd_input_text text{prompt.c_str(), prompt.size(), true, true};
        chunks = mtmd_input_chunks_init();
        const mtmd_bitmap *bitmaps[] = {bmp};
        const int32_t rc = mtmd_tokenize(e->vision, chunks, &text, bitmaps, 1);
        if (rc != 0) {
            set_error(rc == 1 ? "Internal error: the photo marker is missing from the request." : "The picture could not be prepared for reading.");
            status = STATUS_ERROR;
        } else {
            const int n_prompt = (int) mtmd_helper_get_n_tokens(chunks);
            const int budget = std::max(0, (int) max_tokens);
            if (n_prompt + budget + 4 > e->n_ctx) {
                set_error("The picture is too detailed for the model's memory (" + std::to_string(n_prompt) + " tokens).");
                status = STATUS_TOO_LONG;
            } else {
                reset_memory(e);
                llama_pos new_n_past = 0;
                const int32_t ev = mtmd_helper_eval_chunks(e->vision, e->ctx, chunks, 0, 0, e->n_batch, true, &new_n_past);
                if (ev != 0 || e->cancel.load()) {
                    if (!e->cancel.load()) set_error("The model could not read the picture (code " + std::to_string(ev) + ").");
                    status = e->cancel.load() ? STATUS_CANCELLED : STATUS_ERROR;
                    reset_memory(e);
                } else {
                    status = generate(e, env, listener, on_bytes, grammar, temp, budget, (int) new_n_past);
                }
            }
        }
    } catch (const std::exception &ex) {
        set_error(std::string("AI error: ") + ex.what());
        status = STATUS_ERROR;
    }
    // The memory now holds the picture; text requests start again from a saved prefix.
    llama_memory_clear(llama_get_memory(e->ctx), true);
    e->cached.clear();
    if (chunks) mtmd_input_chunks_free(chunks);
    if (bmp) mtmd_bitmap_free(bmp);
    if (lcls) env->DeleteLocalRef(lcls);
    return status;
}

JNIEXPORT void JNICALL
Java_com_depositmanager_app_LlmNative_nativeCancel(JNIEnv *, jclass, jlong handle) {
    auto *e = (Engine *) (intptr_t) handle;
    if (e) e->cancel.store(true);
}

JNIEXPORT void JNICALL
Java_com_depositmanager_app_LlmNative_nativeFree(JNIEnv *, jclass, jlong handle) {
    auto *e = (Engine *) (intptr_t) handle;
    if (!e) return;
    e->cancel.store(true);
    std::lock_guard<std::mutex> lock(e->run_mu);  // wait for a running request to stop
    e->snapshots.clear();
    if (e->vision) mtmd_free(e->vision);
    e->templates.reset();
    e->batch = common_batch();
    if (e->ctx) llama_free(e->ctx);
    if (e->model) llama_model_free(e->model);
    delete e;
}

}  // extern "C"
