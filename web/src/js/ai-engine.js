/* Deposit Manager — on-device AI engine: the models the app offers, downloading them, loading one,
 * and asking it things. In the Android app this talks to the native llama.cpp engine
 * (AndroidBridge.ai*). Elsewhere there is no model: the AI screens still work with the built-in rules.
 * Tests can plug in a stand-in engine with DM.aiEngine.useMock(). */
(function (DM) {
  'use strict';
  var P = DM.platform;
  var A = window.AndroidBridge || null;
  var HF = 'https://huggingface.co/';

  /** Models known to work well on phones. Sizes are approximate (for display); the download checks the real size. */
  var CATALOG = [
    {
      id: 'qwen35-08b', name: 'Qwen3.5 0.8B', file: 'Qwen3.5-0.8B-Q4_K_M.gguf',
      url: HF + 'unsloth/Qwen3.5-0.8B-GGUF/resolve/main/Qwen3.5-0.8B-Q4_K_M.gguf', size: 533e6, ramGb: 3, recommended: true,
      note: 'Fast, works on most phones. English, Tamil and many other languages.', license: 'Apache 2.0',
      vision: { file: 'Qwen3.5-0.8B-mmproj-F16.gguf', url: HF + 'unsloth/Qwen3.5-0.8B-GGUF/resolve/main/mmproj-F16.gguf', size: 205e6 }
    },
    {
      id: 'gemma3-1b', name: 'Gemma 3 1B', file: 'gemma-3-1b-it-Q4_K_M.gguf',
      url: HF + 'ggml-org/gemma-3-1b-it-GGUF/resolve/main/gemma-3-1b-it-Q4_K_M.gguf', size: 806e6, ramGb: 4,
      note: 'Good with Tamil. Cannot read photos.', license: 'Gemma Terms of Use'
    },
    {
      id: 'qwen35-2b', name: 'Qwen3.5 2B', file: 'Qwen3.5-2B-Q4_K_M.gguf',
      url: HF + 'unsloth/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-Q4_K_M.gguf', size: 1.28e9, ramGb: 6,
      note: 'Smarter but slower. For phones with 6 GB RAM or more.', license: 'Apache 2.0',
      vision: { file: 'Qwen3.5-2B-mmproj-F16.gguf', url: HF + 'unsloth/Qwen3.5-2B-GGUF/resolve/main/mmproj-F16.gguf', size: 668e6 }
    }
  ];

  var mock = null;                  // stand-in engine for tests / browser demos
  var tokenSinks = {}, seq = 0;
  var changeListeners = [];
  var lastFile = null, lastFileResult = null;
  var loading = null;               // promise while a model loads

  function nativeAsync(method, args) {
    if (!A || typeof A[method] !== 'function') return Promise.resolve({ ok: false, error: 'This needs the Android app.' });
    return P.nativeAsync(method, args);
  }

  function nativeStatus() {
    try { return JSON.parse(A.aiStatus()); } catch (e) { return { supported: false, engineError: String(e && e.message || e), models: [] }; }
  }

  function changed() {
    changeListeners.slice().forEach(function (fn) { try { fn(); } catch (e) { console.error(e); } });
  }

  // events from the native engine: streamed text, download progress, load state
  P.on('ai', function (ev) {
    if (!ev || typeof ev !== 'object') return false;
    if (ev.type === 'token') {
      var sink = tokenSinks[ev.id];
      if (sink) sink(ev.text || '');
    } else if (ev.type === 'file') {
      lastFile = ev.job || null;
      if (ev.result) lastFileResult = ev.result;
      changed();
    } else if (ev.type === 'state') {
      changed();
    }
    return false;
  });

  function prefs() {
    var app = DM.app;
    if (!app.prefs.ai) app.prefs.ai = { model: '', vision: '', writeAnswers: true, suggested: false };
    return app.prefs.ai;
  }

  var E = {
    CATALOG: CATALOG,

    /** True when this device can run a model at all (Android app on a 64-bit ARM phone, or a test mock). */
    supported: function () {
      if (mock) return true;
      if (!A || typeof A.aiStatus !== 'function') return false;
      var s = nativeStatus();
      return !!s.supported;
    },

    status: function () {
      if (mock) return mock.status();
      if (!A || typeof A.aiStatus !== 'function') return { supported: false, engineError: 'The AI runs in the Android app.', models: [], state: 'idle' };
      var s = nativeStatus();
      s.file = s.file || lastFile;
      s.lastFileResult = lastFileResult;
      return s;
    },

    prefs: prefs,

    /** The catalog entry for a file name (model or its vision add-on), or null for a user's own file. */
    entryFor: function (file) {
      for (var i = 0; i < CATALOG.length; i++) {
        if (CATALOG[i].file === file || (CATALOG[i].vision && CATALOG[i].vision.file === file)) return CATALOG[i];
      }
      return null;
    },

    hasFile: function (name, st) {
      st = st || E.status();
      return (st.models || []).some(function (m) { return m.name === name; });
    },

    /** Is a model chosen and on the phone? */
    configured: function () {
      var p = prefs();
      if (!p.model) return false;
      if (mock) return true;
      return E.hasFile(p.model);
    },

    ready: function () {
      if (mock) return mock.ready();
      var s = E.status();
      return s.state === 'ready' && !!s.model && s.model === prefs().model;
    },

    canReadPhotos: function () {
      if (mock) return !!(mock.canReadPhotos && mock.canReadPhotos());
      var s = E.status();
      return s.state === 'ready' && !!s.vision;
    },

    onChange: function (fn) {
      changeListeners.push(fn);
      return function () { changeListeners = changeListeners.filter(function (f) { return f !== fn; }); };
    },

    /** Loads the chosen model (and its photo reader when present). Resolves {ok, error}. */
    ensureLoaded: function () {
      if (mock) return mock.ensureLoaded ? mock.ensureLoaded() : Promise.resolve({ ok: true });
      if (!E.configured()) return Promise.resolve({ ok: false, error: 'No AI model is set up yet.' });
      if (E.ready()) {
        var s = E.status(), p = prefs();
        if ((p.vision || '') === (s.vision || '') || !E.hasFile(p.vision)) return Promise.resolve({ ok: true });
      }
      if (loading) return loading;
      var p2 = prefs();
      var vision = p2.vision && E.hasFile(p2.vision) ? p2.vision : '';
      loading = nativeAsync('aiLoad', [p2.model, vision]).then(function (r) {
        loading = null;
        changed();
        return r;
      });
      changed();
      return loading;
    },

    isLoading: function () { return !!loading || (!mock && E.status().state === 'loading'); },

    unload: function () { if (!mock && A) A.aiUnload(); changed(); },

    /**
     * Asks the model. req: {messages:[{role,content}], grammar, temperature, maxTokens, image, imageId}.
     * onText(piece) receives the answer as it is written. Resolves {ok, text, cancelled, error, tooLong}.
     */
    chat: function (req, onText) {
      if (mock) return mock.chat(req, onText || function () {});
      if (!A) return Promise.resolve({ ok: false, error: 'No AI engine here.' });
      var id = 'q' + (++seq);
      tokenSinks[id] = onText || function () {};
      return nativeAsync('aiChat', [id, JSON.stringify(req)]).then(function (r) {
        delete tokenSinks[id];
        return r;
      });
    },

    /** Prepares the unchanging part of a prompt in the background (makes the first answer faster). */
    warm: function (req) {
      if (mock || !A || !E.ready()) return;
      try { A.aiWarm(JSON.stringify(req)); } catch (e) { /* optional */ }
    },

    cancel: function () {
      if (mock) { if (mock.cancel) mock.cancel(); return; }
      if (A) A.aiCancel();
    },

    /* ---- files */

    download: function (url, name) {
      if (!A) return Promise.resolve({ ok: false, error: 'Downloads work in the Android app.' });
      lastFileResult = null;
      var pr = nativeAsync('aiDownload', [url, name]);
      changed();
      return pr.then(function (r) { changed(); return r; });
    },

    partialBytes: function (name) {
      if (!A) return 0;
      try { return JSON.parse(A.aiPartial(name)).bytes || 0; } catch (e) { return 0; }
    },

    cancelFile: function () { if (A) A.aiCancelFile(); },

    importModel: function () {
      if (!A) return Promise.resolve({ ok: false, error: 'This works in the Android app.' });
      return nativeAsync('aiImportModel', []).then(function (r) { changed(); return r; });
    },

    deleteModel: function (name) {
      if (!A) return Promise.resolve({ ok: false });
      return nativeAsync('aiDeleteModel', [name]).then(function (r) { changed(); return r; });
    },

    /** Takes (camera) or picks (gallery) a photo. Resolves {ok, id, preview, width, height}. */
    photo: function (camera) {
      if (mock) return mock.photo ? mock.photo(camera) : Promise.resolve({ ok: false, error: 'No camera here.' });
      if (!A) return Promise.resolve({ ok: false, error: 'Photos work in the Android app.' });
      return nativeAsync('aiPhoto', [!!camera]);
    },

    forgetPhoto: function () { if (!mock && A) { try { A.aiForgetPhoto(); } catch (e) { /* ignore */ } } },

    /** Installs a stand-in engine (tests and demos). Pass null to remove it. */
    useMock: function (m) { mock = m; changed(); },

    hasMock: function () { return !!mock; }
  };

  DM.aiEngine = E;
})(window.DM = window.DM || {});
