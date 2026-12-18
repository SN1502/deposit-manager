/* Deposit Manager — AI screens: Ask AI (chat), Add with AI (typing or a receipt photo), Insights,
 * and AI settings (models). Also small pieces other screens use: the Home card, the app-bar
 * button, and the AI draft banner on the Add deposit form. */
(function (DM) {
  'use strict';
  var U = DM.util, M = DM.model, UI = DM.ui, h = U.h, AI = DM.ai, E = DM.aiEngine, AS = DM.aiAssistant;
  var S = DM.screens;

  function A() { return DM.app; }
  function D() { return DM.app.data; }
  function T() { return DM.app.today; }
  function ctx(extra) {
    var c = { data: D(), today: T() };
    for (var k in extra || {}) c[k] = extra[k];
    return c;
  }

  var STAGES = {
    loading: 'Starting the AI model…', understanding: 'Understanding…', writing: 'Writing the answer…', reading: 'Reading the photo…'
  };
  var STAGES_TA = {
    loading: 'AI மாடல் தொடங்குகிறது…', understanding: 'புரிந்துகொள்கிறது…', writing: 'பதில் எழுதுகிறது…', reading: 'படத்தைப் படிக்கிறது…'
  };

  function mb(bytes) {
    if (!(bytes > 0)) return '—';
    return bytes >= 1e9 ? (bytes / 1e9).toFixed(2).replace(/\.?0+$/, '') + ' GB' : Math.round(bytes / 1e6) + ' MB';
  }

  function aiBadge(worded, note) {
    var label = worded ? 'Written by the on-device AI from your data' : 'Worked out from your data';
    if (note === 'checked') label = 'Worked out from your data (the AI\'s wording did not match the numbers, so it was not used)';
    return h('div', { class: 'ai-meta' }, UI.icon(worded ? 'spark' : 'check', 'sm'), h('span', null, label));
  }

  function spinner() { return h('span', { class: 'ai-dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')); }

  /* ================================================================ Ask AI (chat) */

  var chat = { messages: [], prevQ: null, prevText: '', busy: false, live: null };

  function searchFilters(q) {
    var pos = { active: 'Active', maturing_soon: 'Maturing Soon', matured: 'Matured', closed: 'Closed', open: 'Open' }[q.status];
    return {
      memberId: q.memberId || '', bank: q.bank || '', village: q.village || '', status: pos || 'All',
      interestType: q.type === 'simple' ? 'Simple' : q.type === 'cumulative' ? 'Cumulative' : '',
      sort: q.sort === 'amount' || q.sort === 'amount_low' ? 'amount' : q.sort === 'maturity' ? 'maturity' : 'member'
    };
  }

  function resultBlock(msg) {
    var res = msg.result, q = msg.q;
    if (!res) return null;
    if (msg.kind === 'add') {
      return h('div', { class: 'ai-actions' }, h('button', { class: 'btn small primary', onclick: function () { A().nav.go('ai-add'); } }, UI.icon('plus', 'sm'), 'Add a deposit with AI'));
    }
    if (msg.kind === 'help' || msg.kind === 'unknown') return suggestionChips(msg.lang);
    if (q.intent === 'summary') {
      var box = h('div', { class: 'ai-actions' });
      box.appendChild(h('button', { class: 'btn small outline', onclick: function () { A().nav.go('ai-insights'); } }, UI.icon('trend', 'sm'), 'See insights'));
      return box;
    }
    var wrap = h('div', { class: 'ai-result' });
    if (q.intent === 'interest') {
      if (!res.payments.length) return null;
      var list = h('div', { class: 'list' });
      res.payments.slice(0, 5).forEach(function (p) { var it = S.paymentItem(p); if (it) list.appendChild(it); });
      wrap.appendChild(list);
      wrap.appendChild(h('button', { class: 'link', onclick: function () { A().nav.tab('payments'); } },
        res.payments.length > 5 ? 'See all ' + res.payments.length + ' in Payments' : 'Open Payments'));
      return wrap;
    }
    if (!res.deposits.length) return null;
    var dl = h('div', { class: 'list' });
    var limit = q.intent === 'top' ? 3 : 5;
    res.deposits.slice(0, limit).forEach(function (d) { dl.appendChild(S.depositItem(d)); });
    wrap.appendChild(dl);
    if (res.deposits.length > limit) {
      wrap.appendChild(h('button', { class: 'link', onclick: function () { S.openSearch(searchFilters(q)); } },
        'See all ' + res.deposits.length + (res.range ? ' (without the date filter)' : '')));
    }
    return wrap;
  }

  function suggestionChips(lang) {
    var row = h('div', { class: 'chips ai-suggest', style: 'flex-wrap:wrap' });
    AI.suggestions(D(), lang).forEach(function (s) {
      row.appendChild(h('button', { class: 'fchip', onclick: function () { send(s); } }, s));
    });
    return row;
  }

  function messageEl(msg) {
    if (msg.role === 'user') return h('div', { class: 'ai-msg user' }, h('div', { class: 'bubble' }, msg.text));
    var el = h('div', { class: 'ai-msg bot' });
    var bubble = h('div', { class: 'bubble' });
    if (msg.pending) {
      var st = msg.lang === 'ta' ? STAGES_TA : STAGES;
      bubble.appendChild(h('div', { class: 'ai-stage' }, spinner(), h('span', null, st[msg.stage] || st.understanding)));
      if (msg.partial) bubble.appendChild(h('p', { class: 'ai-text' }, msg.partial));
    } else {
      bubble.appendChild(h('p', { class: 'ai-text' }, msg.text));
      if (msg.kind === 'answer' || msg.kind === 'summary') bubble.appendChild(aiBadge(msg.worded, msg.note));
      if (msg.note === 'stopped') bubble.appendChild(h('div', { class: 'ai-meta' }, 'Stopped'));
    }
    el.appendChild(bubble);
    if (!msg.pending) {
      var rb = resultBlock(msg);
      if (rb) el.appendChild(rb);
    }
    return el;
  }

  function redrawLive() {
    var live = chat.live;
    if (!live || !live.el || !live.el.parentNode) return;
    var fresh = messageEl(live.msg);
    live.el.parentNode.replaceChild(fresh, live.el);
    live.el = fresh;
    fresh.scrollIntoView({ block: 'end' });
  }

  function send(text) {
    text = String(text || '').trim();
    if (!text || chat.busy) return;
    var lang = AI.detectLang(text);
    chat.messages.push({ role: 'user', text: text });
    var msg = { role: 'bot', pending: true, stage: E.configured() && !E.ready() ? 'loading' : 'understanding', lang: lang };
    chat.messages.push(msg);
    chat.busy = true;
    chat.live = { msg: msg, el: null };
    if (A().nav.current().name === 'ai') A().render(); else A().nav.go('ai');
    AS.ask(text, ctx({ prev: chat.prevQ, prevText: chat.prevText }), {
      onStage: function (s) { msg.stage = s; redrawLive(); },
      onText: function (t) { msg.partial = t; redrawLive(); }
    }).then(function (ans) {
      msg.pending = false;
      msg.kind = ans.kind === 'cancelled' ? 'unknown' : ans.kind;
      msg.text = ans.kind === 'cancelled' ? (lang === 'ta' ? 'நிறுத்தப்பட்டது.' : 'Stopped.') : ans.text;
      msg.result = ans.result;
      msg.q = ans.q;
      msg.worded = ans.worded;
      msg.note = ans.note;
      if (ans.q && ['find', 'total', 'count', 'interest', 'top'].indexOf(ans.q.intent) >= 0) { chat.prevQ = ans.q; chat.prevText = text; }
    }).catch(function (e) {
      console.error(e);
      msg.pending = false;
      msg.kind = 'unknown';
      msg.text = 'Something went wrong: ' + (e && e.message || e);
    }).then(function () {
      chat.busy = false;
      chat.live = null;
      if (A().nav.current().name === 'ai') A().render();
    });
  }

  S.ai = function () {
    var app = A(), body = [];
    var supported = E.supported(), configured = E.configured();
    if (!app.hasData()) {
      body.push(h('div', { class: 'card' }, UI.empty('spark', 'Add your deposits first', 'The assistant answers from your own deposits.')));
      return { title: 'Ask AI', body: body };
    }
    if (supported && !configured) {
      body.push(UI.banner('info', 'spark', 'Set up the on-device AI', 'Download a small AI model once (about 0.5 GB). It runs fully on this phone — no internet, no account. Simple questions already work without it.',
        h('button', { class: 'btn small primary', onclick: function () { app.nav.go('ai-settings'); } }, 'Set up')));
    } else if (!supported && !E.hasMock()) {
      body.push(h('div', { class: 'small muted', style: 'margin:0 4px 12px' }, 'The AI model runs in the Android app. Here the built-in answers are used.'));
    }
    body.push(h('div', { class: 'ai-quick' },
      h('button', { class: 'qa', onclick: function () { app.nav.go('ai-add'); } }, UI.icon('edit'), h('span', null, 'Add by typing')),
      h('button', { class: 'qa', onclick: function () { app.nav.go('ai-add?photo=1'); } }, UI.icon('camera'), h('span', null, 'Scan receipt')),
      h('button', { class: 'qa', onclick: function () { app.nav.go('ai-insights'); } }, UI.icon('trend'), h('span', null, 'Insights'))));

    var log = h('div', { class: 'ai-log', 'aria-live': 'polite' });
    if (!chat.messages.length) {
      log.appendChild(h('div', { class: 'ai-hello' },
        h('div', { class: 'strong' }, 'Ask about your deposits'),
        h('div', { class: 'small muted' }, 'In English, Tamil or Tanglish. Answers come from your own data on this phone.'),
        suggestionChips('en'), suggestionChips('ta')));
    }
    chat.messages.forEach(function (m) {
      var el = messageEl(m);
      if (chat.live && chat.live.msg === m) chat.live.el = el;
      log.appendChild(el);
    });
    body.push(log);

    var input = h('textarea', { class: 'input ai-input', rows: '1', placeholder: 'Ask a question…', 'aria-label': 'Question', enterkeyhint: 'send' });
    input.addEventListener('input', function () { input.style.height = 'auto'; input.style.height = Math.min(120, input.scrollHeight) + 'px'; });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); var v = input.value; input.value = ''; send(v); }
    });
    var btn = chat.busy
      ? h('button', { class: 'icon-btn ai-send stop', 'aria-label': 'Stop', onclick: function () { E.cancel(); } }, UI.icon('stop'))
      : h('button', { class: 'icon-btn ai-send', 'aria-label': 'Send', onclick: function () { var v = input.value; input.value = ''; send(v); } }, UI.icon('send'));
    var sticky = h('div', { class: 'ai-composer' }, h('div', null, input, btn));

    return {
      title: 'Ask AI', body: body, tabs: false, sticky: sticky,
      actions: h('button', { class: 'icon-btn', 'aria-label': 'AI settings', onclick: function () { app.nav.go('ai-settings'); } }, UI.icon('sliders')),
      after: function () {
        if (chat.messages.length) { var last = log.lastChild; if (last) last.scrollIntoView({ block: 'end' }); }
        if (!chat.busy && E.configured()) {
          if (!E.ready()) E.ensureLoaded().then(function (r) { if (r && r.ok) AS.warmUp(ctx()); });
          else AS.warmUp(ctx());
        }
      }
    };
  };

  /* ================================================================ Add with AI */

  var drafts = {}, draftSeq = 0;
  var addState = { text: '', photo: null, photoId: '', busy: false, stage: '', seen: '', result: null, error: '' };

  function fieldRows(res) {
    var f = res.form, data = D();
    var mem = f.memberId ? M.member(data, f.memberId) : null;
    var rows = [
      ['Depositer', mem ? mem.name : (res.newMember ? res.newMember + ' (new)' : ''), 'memberId'],
      ['Bank', f.bank, 'bank'],
      ['Deposit No', f.accountNumber ? U.maskAccount(f.accountNumber) : ''],
      ['Deposit Value', f.depositAmount !== '' ? U.fmtMoney(f.depositAmount) : '', 'depositAmount'],
      ['Percentage', f.interestRate !== '' ? U.fmtRate(f.interestRate) : '', 'interestRate'],
      ['Deposit Date', U.fmtDate(f.startDate) + (res.startGuessed ? ' (today — not in the text)' : '')],
      ['Term', f.days ? f.days + ' days · matures ' + U.fmtDate(f.maturityDate) : '', 'days'],
      ['Interest type', res.draft.interestType || ''],
      ['Amount of Interest', f.interestAmount !== '' ? U.fmtMoney(f.interestAmount) : '(calculated)']
    ];
    var list = h('div', { class: 'ai-fields' });
    rows.forEach(function (r) {
      var miss = !r[1] && r[2] && res.missing.indexOf(r[2]) >= 0;
      list.appendChild(h('div', { class: 'ai-field' + (miss ? ' miss' : '') }, h('span', { class: 'k' }, r[0]), h('span', { class: 'v' }, r[1] || (miss ? 'not found — fill in' : '—'))));
    });
    return list;
  }

  function openDraft(res) {
    var id = 'd' + (++draftSeq);
    drafts[id] = { form: U.clone(res.form), newMember: res.newMember, missing: res.missing.slice(), startGuessed: res.startGuessed, source: res.source };
    A().nav.go('deposit-edit/new?ai=' + id);
  }

  function runRead(promise) {
    addState.busy = true;
    addState.error = '';
    addState.result = null;
    A().render();
    return promise.then(function (res) {
      if (res && res.ok === false) {
        addState.error = res.cancelled ? '' : (res.error || 'Could not read it.');
      } else {
        addState.result = res;
        if (res.photoText && !addState.text) addState.text = res.photoText;
      }
    }).catch(function (e) {
      addState.error = String(e && e.message || e);
    }).then(function () {
      addState.busy = false;
      addState.stage = '';
      if (A().nav.current().name === 'ai-add') A().render();
    });
  }

  function hooksForAdd() {
    var redraw = function () {
      var el = document.getElementById('ai-add-progress');
      if (!el) return;
      U.clear(el);
      el.appendChild(h('div', { class: 'ai-stage' }, spinner(), h('span', null, STAGES[addState.stage] || 'Working…')));
      if (addState.seen) el.appendChild(h('pre', { class: 'ai-seen' }, addState.seen));
    };
    return {
      onStage: function (s) { addState.stage = s; redraw(); },
      onText: function (t) { addState.seen = t; redraw(); }
    };
  }

  function takePhoto(camera) {
    E.photo(camera).then(function (r) {
      if (!r || r.cancelled) return;
      if (!r.ok) { UI.toast(r.error || 'Could not open the photo'); return; }
      addState.photo = r.preview;
      addState.photoId = r.id;
      addState.seen = '';
      runRead(AS.readPhoto(r.id, ctx(), hooksForAdd()));
    });
  }

  S['ai-add'] = function (route) {
    var app = A(), data = D(), body = [];
    if (!data.members.length) {
      return { title: 'Add with AI', tabs: false, body: h('div', { class: 'card' }, UI.empty('users', 'Add a family member first', 'Every deposit belongs to a depositer.',
        h('button', { class: 'btn primary', onclick: function () { S.memberSheet(null, function () { app.render(); }); } }, UI.icon('plus'), 'Add family member'))) };
    }
    var ta = h('textarea', { class: 'input', rows: '4', placeholder: 'e.g. Amma 1.5 lakh in Indian Bank, 7.25% for 2 years from 10 June 2026, cumulative' });
    ta.value = addState.text;
    ta.addEventListener('input', function () { addState.text = ta.value; });
    body.push(h('div', { class: 'card' },
      h('h2', null, 'Describe the deposit'),
      h('div', { class: 'small muted', style: 'margin:-4px 0 10px' }, 'Type or speak (use the keyboard\'s microphone) in English, Tamil or Tanglish. Nothing is saved until you check the form.'),
      ta,
      h('div', { class: 'btn-row mt-12' },
        h('button', { class: 'btn primary', disabled: addState.busy, onclick: function () {
          if (!ta.value.trim()) { UI.toast('Write a few words about the deposit first'); return; }
          addState.seen = '';
          addState.photo = null;
          runRead(AS.readDeposit(ta.value, ctx(), hooksForAdd()));
        } }, UI.icon('spark', 'sm'), 'Fill the form'))));

    var photoCard = h('div', { class: 'card' }, h('h2', null, 'Or read a receipt photo'));
    if (E.canReadPhotos() || (E.configured() && !E.ready() && hasVisionFile())) {
      photoCard.appendChild(h('div', { class: 'small muted', style: 'margin:-4px 0 10px' }, 'The photo is read on this phone and deleted afterwards. Hold the receipt flat, in good light.'));
      photoCard.appendChild(h('div', { class: 'btn-row' },
        h('button', { class: 'btn outline', disabled: addState.busy, onclick: function () { takePhoto(true); } }, UI.icon('camera', 'sm'), 'Take photo'),
        h('button', { class: 'btn outline', disabled: addState.busy, onclick: function () { takePhoto(false); } }, UI.icon('image', 'sm'), 'Choose photo')));
    } else {
      photoCard.appendChild(h('div', { class: 'small muted' }, E.supported()
        ? 'Reading photos needs a Qwen3.5 model with its photo reader add-on (AI settings). Meanwhile, you can copy the text from a photo with Google Lens and paste it above.'
        : 'Reading photos works in the Android app. You can paste the receipt\'s text above.'));
      if (E.supported()) photoCard.appendChild(h('button', { class: 'btn small outline mt-12', onclick: function () { app.nav.go('ai-settings'); } }, 'AI settings'));
    }
    body.push(photoCard);

    if (addState.photo) body.push(h('div', { class: 'card ai-photo' }, h('img', { src: addState.photo, alt: 'Receipt photo' })));
    if (addState.busy) {
      var prog = h('div', { class: 'card', id: 'ai-add-progress' }, h('div', { class: 'ai-stage' }, spinner(), h('span', null, STAGES[addState.stage] || 'Working…')));
      if (addState.seen) prog.appendChild(h('pre', { class: 'ai-seen' }, addState.seen));
      prog.appendChild(h('button', { class: 'btn small outline mt-12', onclick: function () { E.cancel(); } }, 'Stop'));
      body.push(prog);
    }
    if (addState.error) body.push(UI.banner('err', 'alert', 'Could not read it', addState.error));
    if (addState.result) {
      var res = addState.result;
      var card = h('div', { class: 'card' }, h('h2', null, 'What I found'), fieldRows(res));
      card.appendChild(aiBadge(res.source === 'ai', ''));
      if (res.newMember) card.appendChild(h('div', { class: 'small', style: 'margin-top:8px' }, '“' + res.newMember + '” is not in the family list yet — you can add them on the next screen.'));
      card.appendChild(h('button', { class: 'btn primary block mt-12', onclick: function () { openDraft(res); } }, 'Review and save'));
      body.push(card);
    }
    return {
      title: 'Add with AI', body: body, tabs: false,
      after: function () {
        if (route.query.photo === '1' && !route.query.seen && !addState.busy) {
          app.nav.stack[app.nav.stack.length - 1].path = 'ai-add?photo=1&seen=1';
          if (E.canReadPhotos()) takePhoto(true);
        } else if (!addState.result && !addState.busy && !addState.text) ta.focus();
        if (E.configured() && !E.ready()) E.ensureLoaded().then(function () { if (A().nav.current().name === 'ai-add' && !addState.busy) A().render(); });
      }
    };
  };

  function hasVisionFile() {
    var p = E.prefs();
    return !!p.vision && E.hasFile(p.vision);
  }

  /** For the Add deposit form: the draft the AI filled in (kept until the app restarts). */
  function draft(id) { return drafts[id] || null; }

  /** Banner shown on top of the Add deposit form when the AI filled it. */
  function draftBanner(d, onMemberAdded) {
    var parts = ['Check every field before saving.'];
    if (d.startGuessed) parts.push('The Deposit Date was not in the text, so it is set to today.');
    if (d.missing.length) parts.push('Some fields were not found and are marked.');
    var action = null;
    if (d.newMember) {
      action = h('button', { class: 'btn small primary', onclick: function () {
        S.memberSheet(null, function (m) { d.form.memberId = m.id; d.form.village = d.form.village || m.village; d.newMember = ''; onMemberAdded(); }, { name: d.newMember });
      } }, 'Add ' + d.newMember + ' to the family');
    }
    return UI.banner('info', 'spark', 'Filled in by AI', parts.join(' ') + (d.newMember ? ' “' + d.newMember + '” is not in the family list yet.' : ''), action);
  }

  /* ================================================================ Insights */

  var brief = { text: '', worded: false, busy: false, stage: '', note: '' };

  S['ai-insights'] = function () {
    var app = A(), data = D(), today = T(), body = [];
    var list = AI.insights(data, today);
    if (!list.length) {
      body.push(h('div', { class: 'card' }, UI.empty('trend', 'Nothing to show yet', 'Add deposits and the insights appear here.')));
      return { title: 'Insights', body: body, tabs: false };
    }
    var bc = h('div', { class: 'card' }, h('h2', null, 'Briefing'));
    if (brief.busy) {
      bc.appendChild(h('div', { class: 'ai-stage' }, spinner(), h('span', null, STAGES[brief.stage] || STAGES.writing)));
      if (brief.text) bc.appendChild(h('p', { class: 'ai-text', id: 'ai-brief-text' }, brief.text));
      bc.appendChild(h('button', { class: 'btn small outline mt-12', onclick: function () { E.cancel(); } }, 'Stop'));
    } else if (brief.text) {
      bc.appendChild(h('p', { class: 'ai-text' }, brief.text));
      bc.appendChild(aiBadge(brief.worded, brief.note));
    } else {
      bc.appendChild(h('p', { class: 'muted', style: 'margin-top:0' }, E.configured() ? 'Let the on-device AI write a short summary of the notes below.' : 'A short summary of the notes below.'));
    }
    if (!brief.busy) {
      bc.appendChild(h('button', { class: 'btn small primary mt-12', onclick: function () {
        brief.busy = true; brief.text = ''; brief.stage = E.ready() ? 'writing' : 'loading';
        app.render();
        AS.briefing(list, ctx({ lang: 'en' }), {
          onStage: function (s) { brief.stage = s; },
          onText: function (t) { brief.text = t; var el = document.getElementById('ai-brief-text'); if (el) el.textContent = t; else if (A().nav.current().name === 'ai-insights') A().render(); }
        }).then(function (r) {
          brief.text = r.text; brief.worded = r.worded; brief.note = r.note || '';
        }).catch(function (e) { brief.text = String(e && e.message || e); }).then(function () {
          brief.busy = false;
          if (A().nav.current().name === 'ai-insights') A().render();
        });
      } }, UI.icon('spark', 'sm'), brief.text ? 'Write again' : 'Write a briefing'));
    }
    body.push(bc);
    list.forEach(function (i) { body.push(insightCard(i)); });
    body.push(h('div', { class: 'small muted', style: 'margin:4px 6px 20px' }, 'Insights are worked out from your own deposits only; they are not financial advice. Deposit insurance (DICGC) covers up to ' +
      U.fmtMoney(AI.INSURANCE_LIMIT) + ' per person per bank.'));
    return { title: 'Insights', body: body, tabs: false };
  };

  function insightCard(i) {
    var icon = i.level === 'warn' ? 'alert' : i.level === 'good' ? 'check' : 'info';
    return h('div', { class: 'card ai-insight ' + i.level },
      h('div', { class: 'row top' },
        h('div', { class: 'att-icon ' + (i.level === 'warn' ? 'red' : 'teal') }, UI.icon(icon, 'sm')),
        h('div', { class: 'grow' },
          h('div', { class: 'strong' }, i.title),
          h('div', { class: 'small muted', style: 'margin-top:2px' }, i.text),
          i.action ? h('button', { class: 'link', style: 'margin-top:6px', onclick: function () {
            if (/^search\?/.test(i.action.path)) {
              var qs = {}; i.action.path.split('?')[1].split('&').forEach(function (kv) { var p = kv.split('='); qs[p[0]] = decodeURIComponent(p[1] || ''); });
              if (qs.position) A().nav.go(i.action.path);
              else S.openSearch({ bank: qs.bank || '', sort: qs.sort === 'bank' ? 'bank' : 'member' });
            } else A().nav.go(i.action.path);
          } }, i.action.label) : null)));
  }

  /** Home screen card: ask box + up to two insights the Home screen does not already show. */
  function homeCard() {
    var app = A(), data = D();
    if (!app.hasData()) return null;
    var shown = ['matured', 'overdue', 'incomplete', 'income30', 'allgood'];
    var list = AI.insights(data, T()).filter(function (i) { return shown.indexOf(i.id) < 0; }).slice(0, 2);
    var card = h('div', { class: 'card ai-home' },
      h('button', { class: 'ai-askbar', onclick: function () { app.nav.go('ai'); } }, UI.icon('spark'), h('span', null, 'Ask about your deposits…')));
    list.forEach(function (i) {
      card.appendChild(h('button', { class: 'ai-home-item', onclick: function () { app.nav.go('ai-insights'); } },
        h('span', { class: 'dot ' + i.level }), h('span', { class: 'grow' }, i.title)));
    });
    return card;
  }

  /* ================================================================ AI settings (models) */

  var unsub = null;

  function progressBar(job) {
    var pct = job.total > 0 ? Math.min(100, Math.round(job.done / job.total * 100)) : 0;
    var label = job.state === 'verifying' ? 'Checking the file… ' + pct + '%' : job.state === 'copying' ? 'Copying… ' + mb(job.done) :
      job.state === 'starting' ? 'Connecting…' : mb(job.done) + ' of ' + mb(job.total) + ' · ' + pct + '%';
    return h('div', { class: 'ai-progress' }, h('div', { class: 'bar' }, h('i', { style: 'width:' + pct + '%' })), h('div', { class: 'small muted' }, label));
  }

  function confirmDownload(st, size, what) {
    var notes = [];
    if (st.metered) notes.push('You are on mobile data.');
    if (st.freeSpace > 0 && st.freeSpace < size + 64e6) {
      UI.alertBox('Not enough space', 'The ' + what + ' needs ' + mb(size) + ' but the phone has ' + mb(st.freeSpace) + ' free. Free up some space and try again.');
      return Promise.resolve(false);
    }
    return UI.confirm('Download ' + what + '?', notes.concat(['It is about ' + mb(size) + ', downloaded once from huggingface.co and kept on this phone. If the connection drops you can resume.']).join(' '), 'Download');
  }

  function startDownload(url, file, after) {
    E.download(url, file).then(function (r) {
      if (r && r.ok) { if (after) after(); UI.toast('Downloaded'); }
      else if (r && r.cancelled) UI.toast('Download paused — tap Resume to continue');
      else if (r) UI.alertBox('Download stopped', r.error || 'Please try again.');
      if (A().nav.current().name === 'ai-settings') A().render();
    });
  }

  function useModel(file, vision) {
    var p = E.prefs();
    p.model = file;
    p.vision = vision || '';
    A().savePrefs();
    E.ensureLoaded().then(function (r) {
      if (r && r.ok) UI.toast('AI model ready' + (r.vision ? ' · can read photos' : ''));
      else if (r) UI.alertBox('The model could not start', r.error || 'Try a smaller model.');
      if (A().nav.current().name === 'ai-settings') A().render();
    });
    A().render();
  }

  S['ai-settings'] = function () {
    var app = A(), body = [], st = E.status(), p = E.prefs();
    if (!unsub) unsub = E.onChange(function () { if (A().nav.current().name === 'ai-settings') A().render(window.scrollY); });

    if (!E.supported()) {
      body.push(h('div', { class: 'card' }, UI.empty('spark', 'AI models run in the Android app',
        st.engineError || 'Open Deposit Manager on an Android phone to download and use an on-device AI model. The built-in answers work everywhere.')));
      return { title: 'AI assistant', body: body, tabs: false };
    }

    var ram = st.ramTotal || 0, job = st.file;
    var head = h('div', { class: 'card' }, h('h2', null, 'On-device AI'));
    head.appendChild(h('p', { class: 'muted', style: 'margin-top:0' },
      'The AI model runs entirely on this phone. Your deposits, questions and photos never leave it — the internet is used only to download the model file once.'));
    var stateText = st.state === 'ready' ? 'Ready' + (st.vision ? ' · can read photos' : '') : st.state === 'loading' || E.isLoading() ? 'Starting…' :
      st.state === 'error' ? 'Could not start: ' + st.error : p.model ? 'Not started yet' : 'No model chosen';
    head.appendChild(h('div', { class: 'row' }, h('div', { class: 'att-icon ' + (st.state === 'ready' ? 'teal' : st.state === 'error' ? 'red' : 'teal') }, UI.icon(st.state === 'ready' ? 'check' : 'spark', 'sm')),
      h('div', { class: 'grow' }, h('div', { class: 'strong' }, p.model || 'No model yet'), h('div', { class: 'small muted' }, stateText))));
    head.appendChild(h('div', { class: 'small muted mt-12' }, 'Phone memory ' + mb(ram) + ' · free storage ' + mb(st.freeSpace) + ' · ' + st.cores + ' processor cores'));
    if (st.visionError && p.vision) head.appendChild(UI.banner('', 'alert', 'The photo reader did not start', st.visionError));
    body.push(head);

    // catalog
    var models = h('div', { class: 'card' }, h('h2', null, 'Choose a model'));
    E.CATALOG.forEach(function (c) {
      var have = E.hasFile(c.file, st), partial = !have && !job ? E.partialBytes(c.file) : 0;
      var inUse = p.model === c.file;
      var downloadingThis = job && job.name === c.file;
      var low = ram > 0 && ram < c.ramGb * 0.93e9;
      var box = h('div', { class: 'ai-model' + (inUse ? ' on' : '') },
        h('div', { class: 'row top' },
          h('div', { class: 'grow' },
            h('div', { class: 'strong' }, c.name, c.recommended ? h('span', { class: 'chip active', style: 'margin-left:8px' }, 'Recommended') : null),
            h('div', { class: 'small muted' }, mb(c.size) + ' · needs ' + c.ramGb + ' GB RAM · ' + c.license),
            h('div', { class: 'small', style: 'margin-top:4px' }, c.note),
            low ? h('div', { class: 'small', style: 'color:var(--warn);margin-top:4px' }, 'This phone has less memory than this model needs; it may be slow or close.') : null),
          inUse ? UI.icon('check') : null));
      if (downloadingThis) {
        box.appendChild(progressBar(job));
        box.appendChild(h('button', { class: 'btn small outline mt-12', onclick: function () { E.cancelFile(); } }, 'Pause'));
      } else if (have) {
        var row = h('div', { class: 'btn-row mt-12' });
        if (!inUse) row.appendChild(h('button', { class: 'btn small primary', onclick: function () { useModel(c.file, c.vision && E.hasFile(c.vision.file, st) ? c.vision.file : ''); } }, 'Use this model'));
        row.appendChild(h('button', { class: 'btn small danger', onclick: function () {
          UI.confirm('Delete ' + c.name + '?', 'This frees ' + mb(c.size) + '. You can download it again later.', 'Delete', true).then(function (ok) {
            if (!ok) return;
            if (inUse) { p.model = ''; p.vision = ''; app.savePrefs(); }
            E.deleteModel(c.file).then(function () { app.render(); });
          });
        } }, 'Delete'));
        box.appendChild(row);
        // photo reader add-on
        if (c.vision) {
          var vHave = E.hasFile(c.vision.file, st), vJob = job && job.name === c.vision.file;
          var vRow = h('div', { class: 'ai-addon' }, h('div', { class: 'grow' },
            h('div', { class: 'strong small' }, UI.icon('camera', 'sm'), ' Photo reader add-on'),
            h('div', { class: 'small muted' }, vHave ? 'Installed · lets the AI read receipt photos' : 'Lets the AI read receipt photos · ' + mb(c.vision.size))));
          if (vJob) { vRow.appendChild(progressBar(job)); }
          else if (vHave) {
            vRow.appendChild(h('button', { class: 'btn small outline', onclick: function () {
              E.deleteModel(c.vision.file).then(function () { if (p.vision === c.vision.file) { p.vision = ''; app.savePrefs(); } app.render(); });
            } }, 'Remove'));
          } else if (!job) {
            var vPart = E.partialBytes(c.vision.file);
            vRow.appendChild(h('button', { class: 'btn small outline', onclick: function () {
              confirmDownload(st, c.vision.size, 'the photo reader').then(function (ok) {
                if (ok) startDownload(c.vision.url, c.vision.file, function () { if (p.model === c.file) useModel(c.file, c.vision.file); });
              });
            } }, vPart ? 'Resume' : 'Download'));
          }
          box.appendChild(vRow);
        }
      } else if (!job) {
        box.appendChild(h('div', { class: 'btn-row mt-12' },
          h('button', { class: 'btn small primary', onclick: function () {
            confirmDownload(st, c.size, c.name).then(function (ok) {
              if (ok) startDownload(c.url, c.file, function () { if (!p.model) useModel(c.file, ''); });
            });
          } }, partial ? 'Resume (' + mb(partial) + ' done)' : 'Download'),
          partial ? h('button', { class: 'btn small outline', onclick: function () { E.deleteModel(c.file).then(function () { app.render(); }); } }, 'Discard') : null));
      }
      models.appendChild(box);
    });
    body.push(models);

    // the user's own files
    var known = {};
    E.CATALOG.forEach(function (c) { known[c.file] = true; if (c.vision) known[c.vision.file] = true; });
    var own = (st.models || []).filter(function (m) { return !known[m.name]; });
    // a tuned copy of a catalog model (name says 0.8B or 2B) can use that model's photo reader when it is installed
    function ownVision(name) {
      var tag = /(^|[^0-9.])0\.8b/i.test(name) ? '0.8B' : /(^|[^0-9.])2b/i.test(name) ? '2B' : '';
      if (!tag) return '';
      for (var i = 0; i < E.CATALOG.length; i++) {
        var c = E.CATALOG[i];
        if (c.vision && c.file.indexOf('Qwen3.5-' + tag) === 0 && E.hasFile(c.vision.file, st)) return c.vision.file;
      }
      return '';
    }
    var ownCard = h('div', { class: 'card' }, h('h2', null, 'Your own model file'),
      h('p', { class: 'small muted', style: 'margin-top:0' }, 'Already have a GGUF model on the phone (from a computer or another app)? Copy it in. Small chat models of 0.5–2 billion parameters work best.'));
    own.forEach(function (m) {
      var inUse = p.model === m.name;
      ownCard.appendChild(h('div', { class: 'ai-model' + (inUse ? ' on' : '') },
        h('div', { class: 'strong small ellipsis' }, m.name), h('div', { class: 'small muted' }, mb(m.size)),
        h('div', { class: 'btn-row mt-12' },
          inUse ? null : h('button', { class: 'btn small primary', onclick: function () { useModel(m.name, ownVision(m.name)); } }, 'Use'),
          h('button', { class: 'btn small danger', onclick: function () {
            UI.confirm('Delete ' + m.name + '?', 'This removes the file from the app.', 'Delete', true).then(function (ok) {
              if (!ok) return;
              if (inUse) { p.model = ''; p.vision = ''; app.savePrefs(); }
              E.deleteModel(m.name).then(function () { app.render(); });
            });
          } }, 'Delete'))));
    });
    if (job && job.kind === 'import') ownCard.appendChild(progressBar(job));
    else ownCard.appendChild(h('button', { class: 'btn outline block', disabled: !!job, onclick: function () {
      E.importModel().then(function (r) {
        if (r && r.ok) { UI.toast('Copied ' + r.name); if (!p.model) useModel(r.name, ownVision(r.name)); }
        else if (r && !r.cancelled) UI.alertBox('Could not use that file', r.error || 'Please choose a .gguf model file.');
        app.render();
      });
    } }, UI.icon('file', 'sm'), 'Choose a .gguf file'));
    body.push(ownCard);

    // behaviour
    var beh = h('div', { class: 'card' }, h('h2', null, 'Answers'));
    beh.appendChild(UI.switchRow('Let the AI write the answers', 'The numbers always come from your data. When on, the AI words the answer and the app checks every number it uses.',
      p.writeAnswers !== false, function (v) { p.writeAnswers = v; app.savePrefs(); }));
    if (st.state === 'ready') beh.appendChild(h('button', { class: 'btn small outline mt-12', onclick: function () { E.unload(); UI.toast('AI model closed to free memory'); setTimeout(function () { app.render(); }, 300); } }, 'Close the model now (frees memory)'));
    body.push(beh);

    return { title: 'AI assistant', body: body, tabs: false };
  };

  /* ================================================================ small pieces for other screens */

  function appBarButton() {
    return h('button', { class: 'icon-btn ai-bar-btn', 'aria-label': 'Ask AI', onclick: function () { A().nav.go('ai'); } }, UI.icon('spark'));
  }

  function settingsCard() {
    var p = E.prefs(), supported = E.supported();
    var st = supported ? E.status() : null;
    var line = !supported ? 'Built-in answers. The AI model runs in the Android app.' :
      p.model ? (st.state === 'ready' ? 'Ready · ' : 'Model: ') + p.model : 'Not set up — download a small model once to ask in your own words.';
    return h('div', { class: 'card' }, h('h2', null, 'AI assistant'),
      h('p', { class: 'muted', style: 'margin-top:0' }, line),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn outline', onclick: function () { A().nav.go('ai'); } }, UI.icon('spark', 'sm'), 'Ask AI'),
        supported ? h('button', { class: 'btn outline', onclick: function () { A().nav.go('ai-settings'); } }, UI.icon('sliders', 'sm'), p.model ? 'Manage' : 'Set up') : null));
  }

  DM.aiUI = {
    homeCard: homeCard, appBarButton: appBarButton, settingsCard: settingsCard,
    draft: draft, draftBanner: draftBanner, send: send,
    _state: { chat: chat, addState: addState, drafts: drafts }
  };
})(window.DM = window.DM || {});
