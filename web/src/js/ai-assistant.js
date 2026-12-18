/* Deposit Manager — AI assistant: puts the rules (ai.js) and the on-device model (ai-engine.js)
 * together for the screens. No DOM here.
 *
 *   ask(text)          question → query (rules first, the model when the rules are unsure)
 *                      → the app's own answer from the data → optionally the model words it
 *   readDeposit(text)  description or receipt text → a draft for the Add deposit form
 *   readPhoto(id)      photo of a receipt → its text (model's photo reader) → readDeposit
 *   briefing(list)     insights → a short written summary
 * Every model output is checked; when a check fails the app's own text is used instead. */
(function (DM) {
  'use strict';
  var AI = DM.ai, E = DM.aiEngine;

  var RULES_ENOUGH = 0.7;

  function noop() {}

  function modelOn() {
    return E.configured();
  }

  /** Loads the model if needed. Resolves true when it can be used. */
  function ready(hooks) {
    if (!modelOn()) return Promise.resolve(false);
    if (E.ready()) return Promise.resolve(true);
    hooks.onStage('loading');
    return E.ensureLoaded().then(function (r) { return !!(r && r.ok); });
  }

  /**
   * Answers a question about the deposits.
   * ctx: { data, today, prev (previous query), prevText }
   * hooks: { onStage(stage: 'understanding'|'loading'|'writing'), onText(textSoFar) }
   * Resolves { kind, q, result, text, template, lang, source: 'rules'|'ai', worded: bool, cancelled, note }
   */
  function ask(text, ctx, hooks) {
    hooks = hooks || {};
    hooks.onStage = hooks.onStage || noop;
    hooks.onText = hooks.onText || noop;
    var data = ctx.data, today = ctx.today;
    var lang = AI.detectLang(text);
    var rules = AI.parseQuestion(text, data, today, ctx.prev);
    var out = { lang: lang, source: 'rules', worded: false, note: '' };

    var understand = Promise.resolve(rules.q);
    if (rules.confidence < RULES_ENOUGH && modelOn()) {
      understand = ready(hooks).then(function (ok) {
        if (!ok) { out.note = 'model-unavailable'; return rules.q; }
        hooks.onStage('understanding');
        var user = (ctx.prevText ? 'Previous question: ' + ctx.prevText + '\n' : '') + 'Q: ' + text;
        return E.chat({
          messages: [{ role: 'system', content: AI.queryPrompt(data, today) }, { role: 'user', content: user }],
          grammar: AI.queryGrammar(data), temperature: 0, maxTokens: 160
        }).then(function (r) {
          if (r.cancelled) { out.cancelled = true; return rules.q; }
          var mq = r.ok ? AI.fromModelQuery(r.text, data) : null;
          if (mq && mq.intent !== 'unknown') { out.source = 'ai'; return mq; }
          return rules.q;
        });
      });
    }

    return understand.then(function (q) {
      if (out.cancelled) { out.kind = 'cancelled'; return out; }
      // without the model, a guess from very weak hints is worse than asking again
      if (out.source === 'rules' && rules.confidence < 0.5) q = AI.blankQuery();
      q = AI.cleanQuery(q, data);
      var result = AI.runQuery(data, q, today);
      var template = AI.answerText(result, data, today, lang);
      out.q = q;
      out.result = result;
      out.template = template;
      out.text = template;
      out.kind = q.intent === 'add' ? 'add' : q.intent === 'help' ? 'help' : q.intent === 'unknown' ? 'unknown' : 'answer';
      if (out.kind !== 'answer' || !modelOn() || !E.prefs().writeAnswers) return out;

      return ready(hooks).then(function (ok) {
        if (!ok) return out;
        hooks.onStage('writing');
        var facts = AI.factsText(result, data, today);
        var streamed = '';
        return E.chat({
          messages: [{ role: 'system', content: AI.answerPrompt(lang) },
            { role: 'user', content: 'Question: ' + text + '\nFacts:\n' + facts }],
          temperature: 0.2, maxTokens: 160
        }, function (piece) {
          streamed += piece;
          hooks.onText(AI.cleanAnswer(streamed));
        }).then(function (r) {
          if (r.cancelled) { out.note = 'stopped'; return out; }
          var t = r.ok ? AI.cleanAnswer(r.text) : '';
          if (t && AI.acceptableAnswer(t, facts, lang)) {
            out.text = t;
            out.worded = true;
          } else if (t) {
            out.note = 'checked'; // the model's sentence failed the number check; the app's own answer is shown
          }
          return out;
        });
      });
    });
  }

  /**
   * Reads one deposit from typed text or a receipt's text.
   * Resolves { draft, form, newMember, missing, startGuessed, source: 'rules'|'ai', found }
   */
  function readDeposit(text, ctx, hooks) {
    hooks = hooks || {};
    hooks.onStage = hooks.onStage || noop;
    var data = ctx.data, today = ctx.today;
    var rules = AI.parseDepositRules(text, data, today);
    var finish = function (model, source) {
      var draft = AI.mergeDrafts(rules.draft, model, text);
      var res = AI.draftToForm(draft, data, today);
      res.draft = draft;
      res.source = source;
      res.found = rules.found;
      return res;
    };
    if (!modelOn()) return Promise.resolve(finish(null, 'rules'));
    return ready(hooks).then(function (ok) {
      if (!ok) return finish(null, 'rules');
      hooks.onStage('understanding');
      return E.chat({
        messages: [{ role: 'system', content: AI.extractPrompt(data, today) }, { role: 'user', content: String(text).slice(0, 4000) }],
        grammar: AI.extractGrammar(data), temperature: 0, maxTokens: 320
      }).then(function (r) {
        if (r.cancelled) { var c = finish(null, 'rules'); c.cancelled = true; return c; }
        var model = r.ok ? AI.fromModelDeposit(r.text) : null;
        return finish(model, model ? 'ai' : 'rules');
      });
    });
  }

  var PHOTO_PROMPT = 'This is a photo of a bank fixed deposit receipt or certificate. Write out all the printed text you can read, line by line, ' +
    'exactly as printed: names, deposit or receipt numbers, amounts, interest rate, period, deposit date and maturity date. Do not explain.';

  /** Reads a receipt photo (already taken with E.photo) and then the deposit in it. */
  function readPhoto(imageId, ctx, hooks) {
    hooks = hooks || {};
    hooks.onStage = hooks.onStage || noop;
    hooks.onText = hooks.onText || noop;
    return ready(hooks).then(function (ok) {
      if (!ok) return { ok: false, error: 'The AI model is not ready.' };
      if (!E.canReadPhotos()) return { ok: false, error: 'The photo reader add-on is not installed for this model.' };
      hooks.onStage('reading');
      var seen = '';
      return E.chat({ messages: [{ role: 'user', content: PHOTO_PROMPT }], image: true, imageId: imageId, temperature: 0, maxTokens: 420 },
        function (piece) { seen += piece; hooks.onText(seen); })
        .then(function (r) {
          if (r.cancelled) return { ok: false, cancelled: true };
          if (!r.ok) return { ok: false, error: r.error || 'The photo could not be read.' };
          var textRead = AI.cleanAnswer(r.text);
          return readDeposit(textRead, ctx, hooks).then(function (res) {
            res.ok = true;
            res.photoText = textRead;
            return res;
          });
        });
    });
  }

  /** A few sentences about the insights. Resolves { text, worded }. */
  function briefing(list, ctx, hooks) {
    hooks = hooks || {};
    hooks.onText = hooks.onText || noop;
    hooks.onStage = hooks.onStage || noop;
    var lang = ctx.lang || 'en';
    var fallback = list.slice(0, 4).map(function (i) { return i.title + '.'; }).join(' ');
    return ready(hooks).then(function (ok) {
      if (!ok) return { text: fallback, worded: false };
      hooks.onStage('writing');
      var facts = AI.briefingFacts(list, ctx.data, ctx.today), streamed = '';
      return E.chat({
        messages: [{ role: 'system', content: AI.briefingPrompt(lang) }, { role: 'user', content: 'Notes:\n' + facts }],
        temperature: 0.3, maxTokens: 220
      }, function (piece) { streamed += piece; hooks.onText(AI.cleanAnswer(streamed)); }).then(function (r) {
        var t = r.ok ? AI.cleanAnswer(r.text) : '';
        if (t && AI.acceptableAnswer(t, facts, lang)) return { text: t, worded: true };
        return { text: fallback, worded: false, note: t ? 'checked' : '' };
      });
    });
  }

  /** Gets the cached parts of the prompts ready while the user is still typing. */
  function warmUp(ctx) {
    if (!modelOn() || !E.ready()) return;
    E.warm({ messages: [{ role: 'system', content: AI.answerPrompt(AI.detectLang('')) }, { role: 'user', content: '.' }] });
    E.warm({ messages: [{ role: 'system', content: AI.queryPrompt(ctx.data, ctx.today) }, { role: 'user', content: '.' }] });
  }

  DM.aiAssistant = { ask: ask, readDeposit: readDeposit, readPhoto: readPhoto, briefing: briefing, warmUp: warmUp };
})(window.DM = window.DM || {});
