/* Deposit Manager — AI layer: understands questions and deposit descriptions in English, Tamil and
 * Tanglish, answers them from the family's own data, and finds things worth attention.
 *
 * The rule of this file: numbers always come from the app's own calculations, never from the
 * language model. The model (when one is loaded) does two things only:
 *   1. turns free text into a small fixed JSON shape (forced by a grammar), and
 *   2. writes a short sentence around facts the app has already worked out — and that sentence is
 *      thrown away if it mentions any number that is not in those facts.
 * Without a model everything still works through the built-in rules and answer templates.
 * Pure logic, no DOM. */
(function (DM) {
  'use strict';
  var U = DM.util, M = DM.model;

  /* ================================================================ language */

  var TAMIL_RE = /[\u0B80-\u0BFF]/;
  function detectLang(text) { return TAMIL_RE.test(String(text || '')) ? 'ta' : 'en'; }

  /** Lower-case, unify quotes/dashes, drop most punctuation, keep Tamil letters and signs. */
  function norm(s) {
    return String(s || '').toLowerCase()
      .replace(/[\u2018\u2019\u201c\u201d"'`]/g, '')
      .replace(/[\u2013\u2014]/g, '-')
      .replace(/[^0-9a-z\u0B80-\u0BFF.%₹\-/ ]+/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  /** Whole-word (or whole-phrase) match; Tamil words also match with a suffix (அம்மாவின், மார்ச்சில்). */
  function hasPhrase(text, phrase) {
    var p = norm(phrase);
    if (!p) return false;
    if (TAMIL_RE.test(p)) return text.indexOf(p) >= 0;
    return new RegExp('(^|[^0-9a-z])' + escRe(p) + '($|[^0-9a-z])').test(text);
  }
  function anyPhrase(text, list) {
    for (var i = 0; i < list.length; i++) if (hasPhrase(text, list[i])) return list[i];
    return '';
  }

  var MONTHS = [
    ['january', 'jan', 'ஜனவரி', 'janavari'], ['february', 'feb', 'ஃபிப்ரவரி', 'பிப்ரவரி', 'pebravari'],
    ['march', 'mar', 'மார்ச்', 'maarch'], ['april', 'apr', 'ஏப்ரல்', 'epral'], ['may', 'மே'],
    ['june', 'jun', 'ஜூன்', 'ஜுன்'], ['july', 'jul', 'ஜூலை', 'ஜுலை'], ['august', 'aug', 'ஆகஸ்ட்', 'ஆகஸ்டு'],
    ['september', 'sep', 'sept', 'செப்டம்பர்', 'செப்டெம்பர்'], ['october', 'oct', 'அக்டோபர்'],
    ['november', 'nov', 'நவம்பர்'], ['december', 'dec', 'டிசம்பர்']
  ];
  var MONTHS_TA = ['ஜனவரி', 'பிப்ரவரி', 'மார்ச்', 'ஏப்ரல்', 'மே', 'ஜூன்', 'ஜூலை', 'ஆகஸ்ட்', 'செப்டம்பர்', 'அக்டோபர்', 'நவம்பர்', 'டிசம்பர்'];
  var MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  var KW = {
    help: ['help', 'what can you do', 'how to use', 'உதவி', 'என்ன செய்ய முடியும்'],
    add: ['add a deposit', 'add deposit', 'add new deposit', 'new deposit', 'add fd', 'new fd', 'create deposit', 'புதிய டெபாசிட்', 'டெபாசிட் சேர்', 'சேர்க்க', 'puthu deposit'],
    summary: ['summary', 'overview', 'briefing', 'how are my deposits', 'status of my deposits', 'report', 'சுருக்கம்', 'நிலவரம்', 'insights'],
    count: ['how many', 'number of', 'count', 'ethana', 'ethanai', 'evlo deposit', 'எத்தனை'],
    interest: ['interest', 'vatti', 'vaddi', 'வட்டி', 'income'],
    total: ['total', 'sum', 'how much', 'evlo', 'evalo', 'evvalavu', 'எவ்வளவு', 'மொத்தம்', 'motham', 'mottham', 'overall', 'altogether'],
    top: ['highest', 'biggest', 'largest', 'maximum', 'max', 'best rate', 'top', 'lowest', 'smallest', 'least', 'minimum', 'அதிகமான', 'அதிக', 'குறைந்த', 'பெரிய'],
    low: ['lowest', 'smallest', 'least', 'minimum', 'குறைந்த'],
    list: ['which', 'list', 'show', 'what are', 'details', 'find', 'enna', 'endha', 'entha', 'எந்த', 'எவை', 'காட்டு', 'பட்டியல்', 'விவரம்'],
    maturity: ['mature', 'matures', 'maturing', 'maturity', 'matured', 'expire', 'expires', 'expiring', 'expiry', 'முதிர்வு', 'முதிர்ச்சி', 'முதிர்வடை', 'mudhirvu', 'mudhirchi'],
    next: ['next', 'upcoming', 'soon', 'coming', 'nearest', 'adutha', 'aduththa', 'varum', 'அடுத்து', 'வரும்', 'வரவிருக்கும்'],
    started: ['started', 'opened', 'deposited on', 'made in', 'booked', 'போட்ட', 'தொடங்கிய'],
    rate: ['rate', 'percentage', 'percent', '%', 'வட்டி விகிதம்', 'சதவீதம்'],
    amount: ['amount', 'value', 'biggest deposit', 'largest deposit', 'தொகை'],
    overdue: ['overdue', 'late', 'not received', 'not come', 'pending from before', 'நிலுவை', 'வரவில்லை', 'தாமதம்'],
    received: ['received', 'got', 'came', 'credited', 'வந்த', 'வந்தது', 'பெற்ற'],
    pending: ['pending', 'to come', 'expected', 'due', 'will get', 'varum', 'வர வேண்டிய', 'வரும்'],
    closed: ['closed', 'close aana', 'மூடிய', 'மூடப்பட்ட'],
    matured: ['already matured', 'matured', 'முதிர்ந்த', 'முதிர்ந்துவிட்ட'],
    maturingSoon: ['maturing soon', 'soon maturing', 'விரைவில் முதிர்'],
    active: ['active', 'running', 'open', 'நடப்பு', 'செயலில்'],
    cumulative: ['cumulative', 'கூட்டு வட்டி'],
    simple: ['simple', 'non-cumulative', 'non cumulative', 'monthly interest', 'தனி வட்டி'],
    today: ['today', 'innaiku', 'inniku', 'இன்று', 'இன்னைக்கு'],
    thisWeek: ['this week', 'next 7 days', 'next seven days', 'இந்த வாரம்', 'indha vaaram'],
    thisMonth: ['this month', 'indha maasam', 'intha masam', 'indha masam', 'இந்த மாதம்', 'இந்த மாசம்'],
    nextMonth: ['next month', 'adutha maasam', 'aduththa masam', 'adutha masam', 'அடுத்த மாதம்', 'அடுத்த மாசம்'],
    lastMonth: ['last month', 'previous month', 'pona maasam', 'pona masam', 'கடந்த மாதம்', 'போன மாதம்', 'போன மாசம்'],
    thisYear: ['this year', 'indha varusham', 'intha varusham', 'இந்த ஆண்டு', 'இந்த வருடம்', 'இந்த வருஷம்'],
    nextYear: ['next year', 'adutha varusham', 'அடுத்த ஆண்டு', 'அடுத்த வருடம்', 'அடுத்த வருஷம்'],
    next30: ['next 30 days', 'next thirty days', 'within 30 days', 'in 30 days', 'அடுத்த 30 நாள்'],
    next90: ['next 3 months', 'next three months', 'next 90 days', 'within 3 months', 'அடுத்த 3 மாத', 'அடுத்த மூன்று மாத'],
    past: ['already', 'past', 'before today', 'ஏற்கனவே']
  };

  // Ways people write the same bank. The first entry is the full name used for a bank not yet in the book.
  var BANK_GROUPS = [
    ['State Bank of India', 'sbi', 'state bank', 'ஸ்டேட் பேங்க்', 'எஸ்பிஐ'],
    ['Indian Overseas Bank', 'iob', 'indian overseas'],
    ['Indian Bank', 'இந்தியன் வங்கி', 'இந்தியன் பேங்க்'],
    ['City Union Bank', 'cub', 'city union'], ['Tamilnad Mercantile Bank', 'tmb', 'tamilnad mercantile'],
    ['Karur Vysya Bank', 'kvb', 'karur vysya'], ['Canara Bank', 'canara', 'கனரா'], ['Bank of India', 'boi'],
    ['Bank of Baroda', 'bob', 'baroda'], ['Punjab National Bank', 'pnb'], ['Union Bank of India', 'union bank'],
    ['Central Bank of India', 'central bank'], ['UCO Bank', 'uco'], ['HDFC Bank', 'hdfc'], ['ICICI Bank', 'icici'],
    ['Axis Bank', 'axis'], ['Kotak Mahindra Bank', 'kotak'], ['IDFC First Bank', 'idfc'], ['IndusInd Bank', 'indusind'],
    ['Federal Bank', 'federal'], ['South Indian Bank', 'south indian'], ['Karnataka Bank', 'karnataka bank'],
    ['Equitas Small Finance Bank', 'equitas'], ['Ujjivan Small Finance Bank', 'ujjivan'], ['AU Small Finance Bank', 'au bank', 'au small finance'],
    ['Lakshmi Vilas Bank', 'lvb', 'lakshmi vilas'], ['Post Office', 'post office', 'india post', 'postal', 'தபால் நிலையம்', 'தபால்', 'அஞ்சல்'],
    ['Co-operative Bank', 'cooperative bank', 'co-operative bank', 'co-op bank', 'கூட்டுறவு']
  ];

  /* ================================================================ vocabulary from the data */

  function vocab(data) {
    var members = data.members.map(function (m) { return { id: m.id, name: m.name, key: norm(m.name) }; })
      .filter(function (m) { return m.key; });
    var banks = M.banks(data).map(function (b) { return { name: b, key: norm(b) }; }).filter(function (b) { return b.key; });
    var villages = M.villages(data).map(function (v) { return { name: v, key: norm(v) }; }).filter(function (v) { return v.key; });
    return { members: members, banks: banks, villages: villages };
  }

  function matchMember(text, voc) {
    var best = null;
    voc.members.forEach(function (m) {
      var hit = hasPhrase(text, m.key);
      if (!hit) {
        // first name alone ("Lakshmi" for "Lakshmi Narayanan"), at least 3 letters
        var first = m.key.split(' ')[0];
        if (first.length >= 3 && first !== m.key) hit = hasPhrase(text, first);
      }
      if (hit && (!best || m.key.length > best.key.length)) best = m;
    });
    return best;
  }

  function findByName(list, name) {
    var k = norm(name);
    if (!k) return null;
    for (var i = 0; i < list.length; i++) if (list[i].key === k) return list[i];
    // tolerant: prefix either way, at least 3 letters
    for (var j = 0; j < list.length; j++) {
      var o = list[j].key;
      if (k.length >= 3 && (o.indexOf(k) === 0 || k.indexOf(o) === 0)) return list[j];
    }
    return null;
  }

  /** The bank group a text mentions (by any of its names), or null. */
  function bankGroupIn(text) {
    var best = null, bestLen = 0;
    BANK_GROUPS.forEach(function (g) {
      g.forEach(function (alias) {
        var k = norm(alias);
        if (k.length > bestLen && hasPhrase(text, k)) { best = g; bestLen = k.length; }
      });
    });
    return best;
  }

  function sameBankGroup(g, key) {
    for (var i = 0; i < g.length; i++) {
      var a = norm(g[i]);
      if (a === key || (a.length >= 4 && (key.indexOf(a) === 0 || a.indexOf(key) === 0) && key.length >= 3)) return true;
    }
    return false;
  }

  /** A bank of the book that the text mentions, by its own name or another common name ("State Bank" for "SBI"). */
  function matchBank(text, voc) {
    var best = null;
    voc.banks.forEach(function (b) {
      if (hasPhrase(text, b.key) && (!best || b.key.length > best.key.length)) best = b;
    });
    if (best) return best;
    var g = bankGroupIn(text);
    if (!g) return null;
    for (var j = 0; j < voc.banks.length; j++) if (sameBankGroup(g, voc.banks[j].key)) return voc.banks[j];
    return null;
  }

  function matchVillage(text, voc) {
    var best = null;
    voc.villages.forEach(function (v) {
      if (hasPhrase(text, v.key) && (!best || v.key.length > best.key.length)) best = v;
    });
    return best;
  }

  function matchMonth(text) {
    for (var i = 0; i < MONTHS.length; i++) {
      for (var j = 0; j < MONTHS[i].length; j++) {
        var w = MONTHS[i][j];
        // "may" and "mar" are ordinary English words too; only take them with a date-ish neighbour
        if ((w === 'may' || w === 'mar') && !new RegExp('(in|on|of|by|before|after|during|till|until|from)\\s+' + w + '\\b|\\b' + w + '\\s+(\\d{4}|month)').test(text)) continue;
        if (hasPhrase(text, w)) return i + 1;
      }
    }
    return 0;
  }

  /* ================================================================ the query shape */

  var INTENTS = ['find', 'total', 'count', 'interest', 'top', 'summary', 'add', 'help', 'unknown'];
  var STATUSES = ['any', 'open', 'active', 'maturing_soon', 'matured', 'closed'];
  var TYPES = ['any', 'simple', 'cumulative'];
  var DATES = ['none', 'maturity', 'income', 'start'];
  var PERIODS = ['any', 'today', 'this_week', 'this_month', 'next_month', 'last_month', 'this_year', 'next_year',
    'next_30_days', 'next_90_days', 'past', 'month', 'year'];
  var SORTS = ['default', 'maturity', 'amount', 'rate', 'rate_low', 'amount_low'];
  var INTEREST_STATES = ['any', 'pending', 'received', 'overdue'];

  function blankQuery() {
    return {
      intent: 'unknown', memberId: '', memberName: '', bank: '', village: '', status: 'any', type: 'any',
      date: 'none', period: 'any', month: 0, year: 0, min: 0, max: 0, sort: 'default', interest: 'any'
    };
  }

  function pick(v, list, dflt) { return list.indexOf(v) >= 0 ? v : dflt; }

  /** Bring any query (from rules or from the model) into the canonical, valid shape. */
  function cleanQuery(q, data) {
    var o = blankQuery(), voc = vocab(data);
    q = q || {};
    o.intent = pick(q.intent, INTENTS, 'unknown');
    var mem = q.memberId ? M.member(data, q.memberId) : null;
    if (!mem && q.memberName) { var fm = findByName(voc.members, q.memberName); mem = fm ? M.member(data, fm.id) : null; }
    if (mem) { o.memberId = mem.id; o.memberName = mem.name; }
    if (q.bank) { var fb = findByName(voc.banks, q.bank); o.bank = fb ? fb.name : ''; }
    if (q.village) { var fv = findByName(voc.villages, q.village); o.village = fv ? fv.name : ''; }
    o.status = pick(q.status, STATUSES, 'any');
    o.type = pick(q.type, TYPES, 'any');
    o.date = pick(q.date, DATES, 'none');
    o.period = pick(q.period, PERIODS, 'any');
    var mo = parseInt(q.month, 10), yr = parseInt(q.year, 10);
    o.month = mo >= 1 && mo <= 12 ? mo : 0;
    o.year = yr >= 1990 && yr <= 2100 ? yr : 0;
    if (o.period === 'month' && !o.month) o.period = o.year ? 'year' : 'any';
    if (o.period === 'year' && !o.year) o.period = 'this_year';
    var mn = +q.min, mx = +q.max;
    o.min = isFinite(mn) && mn > 0 ? mn : 0;
    o.max = isFinite(mx) && mx > 0 ? mx : 0;
    o.sort = pick(q.sort, SORTS, 'default');
    o.interest = pick(q.interest, INTEREST_STATES, 'any');
    if (o.period !== 'any' && o.date === 'none') o.date = o.intent === 'interest' ? 'income' : 'maturity';
    return o;
  }

  /* ================================================================ rules: question → query */

  /**
   * Understands the common questions without a model. Returns { q, confidence (0..1), lang }.
   * `prev` is the previous query, so short follow-ups ("and Appa?", "SBI?") keep the question.
   */
  function parseQuestion(text, data, today, prev) {
    var t = norm(text), q = blankQuery(), voc = vocab(data), conf = 0, lang = detectLang(text);
    if (!t) return { q: q, confidence: 0, lang: lang };

    var mem = matchMember(t, voc), bank = matchBank(t, voc), village = matchVillage(t, voc);
    if (mem) { q.memberId = mem.id; q.memberName = mem.name; }
    if (bank) q.bank = bank.name;
    if (village && (!mem || norm(village.name) !== mem.key)) q.village = village.name;

    // ---- time
    var month = matchMonth(t), yearM = /\b(20\d\d)\b/.exec(t);
    if (anyPhrase(t, KW.today)) q.period = 'today';
    else if (anyPhrase(t, KW.thisWeek)) q.period = 'this_week';
    else if (anyPhrase(t, KW.next30)) q.period = 'next_30_days';
    else if (anyPhrase(t, KW.next90)) q.period = 'next_90_days';
    else if (anyPhrase(t, KW.nextMonth)) q.period = 'next_month';
    else if (anyPhrase(t, KW.lastMonth)) q.period = 'last_month';
    else if (anyPhrase(t, KW.thisMonth)) q.period = 'this_month';
    else if (anyPhrase(t, KW.nextYear)) q.period = 'next_year';
    else if (anyPhrase(t, KW.thisYear)) q.period = 'this_year';
    else if (month) { q.period = 'month'; q.month = month; }
    else if (yearM) { q.period = 'year'; }
    if (yearM) q.year = +yearM[1];

    // ---- status and type
    if (anyPhrase(t, KW.maturingSoon)) q.status = 'maturing_soon';
    else if (anyPhrase(t, KW.closed)) q.status = 'closed';
    else if (anyPhrase(t, ['already matured', 'முதிர்ந்த', 'முதிர்ந்துவிட்ட']) || (/\bmatured\b/.test(t) && q.period === 'any')) q.status = 'matured';
    else if (anyPhrase(t, KW.active)) q.status = 'open';
    if (anyPhrase(t, KW.cumulative)) q.type = 'cumulative';
    else if (anyPhrase(t, KW.simple)) q.type = 'simple';

    // ---- amounts ("above 1 lakh", "less than 50000")
    var amt = /(above|over|more than|greater than|at least|மேல்|மேற்பட்ட|below|under|less than|upto|up to|குறைவான|கீழ்)\s*(₹|rs\.?)?\s*([\d,.]+)\s*(lakhs?|lacs?|l|k|thousand|crores?|cr|லட்சம்|ஆயிரம்)?/.exec(t);
    if (amt) {
      var v = toRupees(amt[3], amt[4]);
      if (v > 0) {
        if (/above|over|more|greater|least|மேல்|மேற்பட்ட/.test(amt[1])) q.min = v; else q.max = v;
      }
    }

    // ---- intent
    var isInterest = !!anyPhrase(t, KW.interest) && !anyPhrase(t, ['interest rate', 'rate of interest', 'வட்டி விகிதம்']);
    var isMaturity = !!anyPhrase(t, KW.maturity);
    var wantsList = !!anyPhrase(t, KW.list);
    if (anyPhrase(t, KW.help) && t.split(' ').length <= 6) { q.intent = 'help'; conf = 0.95; }
    else if (anyPhrase(t, KW.add)) { q.intent = 'add'; conf = 0.9; }
    else if (anyPhrase(t, KW.summary)) { q.intent = 'summary'; conf = 0.9; }
    else if (anyPhrase(t, KW.top)) {
      q.intent = 'top';
      var low = !!anyPhrase(t, KW.low);
      if (anyPhrase(t, KW.rate)) q.sort = low ? 'rate_low' : 'rate';
      else if (anyPhrase(t, ['interest']) && !anyPhrase(t, ['amount'])) q.sort = low ? 'rate_low' : 'rate';
      else q.sort = low ? 'amount_low' : 'amount';
      conf = 0.85;
    } else if (isInterest && !wantsList) {
      q.intent = 'interest';
      if (anyPhrase(t, KW.overdue)) q.interest = 'overdue';
      else if (anyPhrase(t, KW.received)) q.interest = 'received';
      else if (anyPhrase(t, KW.pending) || q.period !== 'any') q.interest = 'pending';
      q.date = 'income';
      conf = 0.85;
    } else if (anyPhrase(t, KW.count)) {
      q.intent = 'count';
      conf = 0.85;
    } else if (anyPhrase(t, KW.total)) {
      q.intent = 'total';
      conf = 0.85;
    } else if (isMaturity && anyPhrase(t, KW.next) && q.period === 'any' && q.status === 'any') {
      q.intent = 'find'; q.sort = 'maturity'; q.status = 'open'; q.date = 'maturity'; q.period = 'next_365';
      conf = 0.85;
    } else {
      var aboutDeposits = !!anyPhrase(t, ['deposit', 'deposits', 'fd', 'fds', 'டெபாசிட்', 'வைப்பு']);
      var filters = q.memberId || q.bank || q.village || q.status !== 'any' || q.min || q.max;
      if (wantsList || isMaturity || filters || aboutDeposits) {
        q.intent = 'find';
        conf = wantsList || isMaturity || q.status !== 'any' || q.min || q.max ? 0.8 : 0.6;
      } else if (q.period !== 'any') {
        // only a time word ("today", "next month") and nothing about deposits: not enough to go on
        q.intent = 'find';
        conf = 0.3;
      }
    }
    if (anyPhrase(t, KW.overdue) && q.intent === 'find') { q.intent = 'interest'; q.interest = 'overdue'; q.date = 'income'; conf = 0.85; }

    // what the time words refer to
    if (q.period !== 'any' && q.date === 'none') {
      if (q.intent === 'interest') q.date = 'income';
      else if (anyPhrase(t, KW.started) && !isMaturity) q.date = 'start';
      else q.date = 'maturity';
    }
    if (q.intent === 'find' && q.date === 'maturity' && q.sort === 'default') q.sort = 'maturity';

    // a bare follow-up keeps the previous question and swaps the filters
    if (prev && prev.intent && ['find', 'total', 'count', 'interest', 'top'].indexOf(prev.intent) >= 0 && t.split(' ').length <= 6 &&
        (q.intent === 'find' || q.intent === 'unknown') && !wantsList && !isMaturity && (q.memberId || q.bank || q.village || q.period !== 'any') &&
        onlyFilterWords(t, [mem && mem.key, mem && mem.key.split(' ')[0], bank && bank.key, village && village.key])) {
      var keep = U.clone(prev);
      if (q.memberId || q.bank || q.village) { keep.memberId = q.memberId; keep.memberName = q.memberName; keep.bank = q.bank; keep.village = q.village; }
      if (q.period !== 'any') { keep.period = q.period; keep.month = q.month; keep.year = q.year; if (keep.date === 'none') keep.date = q.date; }
      q = keep;
      conf = 0.8;
    }
    if (q.period === 'next_365') q.period = 'any';
    return { q: q, confidence: conf, lang: lang };
  }

  var FILLER = ['and', 'what', 'about', 'how', 'for', 'in', 'at', 'the', 'also', 'then', 'with', 'of', 'only', 'same', 'deposits', 'deposit',
    'apo', 'appo', 'enna', 'mattum', 'அப்போ', 'மற்றும்', 'என்ன', 'மட்டும்', 'பற்றி'];

  /** True when the text is nothing but names, time words and filler — a follow-up like "and Canara Bank?". */
  function onlyFilterWords(t, names) {
    var rest = ' ' + t + ' ';
    names.concat(KW.today, KW.thisWeek, KW.next30, KW.next90, KW.nextMonth, KW.lastMonth, KW.thisMonth, KW.nextYear, KW.thisYear)
      .filter(Boolean).map(norm).sort(function (a, b) { return b.length - a.length; })
      .forEach(function (n) { rest = rest.split(' ' + n + ' ').join(' '); });
    MONTHS.forEach(function (ms) { ms.forEach(function (w) { rest = rest.split(' ' + norm(w) + ' ').join(' '); }); });
    var left = rest.trim().split(' ').filter(function (w) { return w && FILLER.indexOf(w) < 0 && !/^(20\d\d|bank)$/.test(w); });
    return left.length === 0;
  }

  function toRupees(numText, unit) {
    var n = U.toNumber(String(numText).replace(/,(?=\d{3}\b)|,(?=\d{2},)/g, '').replace(/,/g, ''));
    if (!isFinite(n)) return 0;
    var u = String(unit || '').toLowerCase();
    if (/^(lakhs?|lacs?|l|லட்சம்)$/.test(u)) n *= 1e5;
    else if (/^(k|thousand|ஆயிரம்)$/.test(u)) n *= 1e3;
    else if (/^(crores?|cr)$/.test(u)) n *= 1e7;
    return Math.round(n * 100) / 100;
  }

  /* ================================================================ model: question → query */

  function gbnfString(s) {
    return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '') + '"';
  }
  function jsonLit(s) { return gbnfString(JSON.stringify(String(s))); }
  function enumRule(values) { return values.map(jsonLit).join(' | '); }

  function listForPrompt(items, max) {
    var names = items.slice(0, max).map(function (x) { return x.name; });
    if (items.length > max) names.push('…');
    return names.length ? names.join(', ') : '(none yet)';
  }

  /** The grammar that forces the model's answer into the query shape, with the family's own names. */
  function queryGrammar(data) {
    var voc = vocab(data);
    var who = [''].concat(voc.members.slice(0, 60).map(function (m) { return m.name; }));
    var banks = [''].concat(voc.banks.slice(0, 60).map(function (b) { return b.name; }));
    var vill = [''].concat(voc.villages.slice(0, 60).map(function (v) { return v.name; }));
    return [
      'root ::= "{" ' + [
        '"\\"intent\\":" intent', '",\\"who\\":" who', '",\\"bank\\":" bank', '",\\"village\\":" village',
        '",\\"status\\":" status', '",\\"type\\":" type', '",\\"date\\":" date', '",\\"period\\":" period',
        '",\\"month\\":" month', '",\\"year\\":" year', '",\\"min\\":" money', '",\\"max\\":" money',
        '",\\"sort\\":" sort', '",\\"interest\\":" istate'
      ].join(' ') + ' "}"',
      'intent ::= ' + enumRule(INTENTS),
      'who ::= ' + enumRule(who),
      'bank ::= ' + enumRule(banks),
      'village ::= ' + enumRule(vill),
      'status ::= ' + enumRule(STATUSES),
      'type ::= ' + enumRule(TYPES),
      'date ::= ' + enumRule(DATES),
      'period ::= ' + enumRule(PERIODS),
      'month ::= "0" | [1-9] | "1" [0-2]',
      'year ::= "0" | "20" [0-9] [0-9]',
      'money ::= "0" | [1-9] [0-9]{0,9}',
      'sort ::= ' + enumRule(SORTS),
      'istate ::= ' + enumRule(INTEREST_STATES)
    ].join('\n');
  }

  function exampleJson(o) {
    var b = { intent: 'find', who: '', bank: '', village: '', status: 'any', type: 'any', date: 'none', period: 'any', month: 0, year: 0, min: 0, max: 0, sort: 'default', interest: 'any' };
    for (var k in o) b[k] = o[k];
    return JSON.stringify(b);
  }

  /** Instructions and examples for reading a question. They only change when the names in the book change. */
  function queryPrompt(data, today) {
    var voc = vocab(data);
    var m1 = voc.members[0] ? voc.members[0].name : 'Amma', b1 = voc.banks[0] ? voc.banks[0].name : 'SBI';
    var sys = [
      'You turn a question about a family\'s bank fixed deposits into JSON. Reply with JSON only.',
      'Today is ' + today + '.',
      'Family members: ' + listForPrompt(voc.members, 40) + '.',
      'Banks: ' + listForPrompt(voc.banks, 40) + '.',
      'Villages: ' + listForPrompt(voc.villages, 40) + '.',
      'Fields:',
      '- intent: find = list deposits; total = total deposit value; count = how many; interest = interest income; top = highest or lowest; summary = overall picture; add = user wants to add a new deposit; help; unknown',
      '- who, bank, village: exactly one of the names above, or "" for all',
      '- status: any, open (not closed), active, maturing_soon (within 30 days), matured (date passed, not closed), closed',
      '- type: any, simple, cumulative',
      '- date: which date the time words are about: maturity, income (interest date), start (deposit date), none',
      '- period: any, today, this_week, this_month, next_month, last_month, this_year, next_year, next_30_days, next_90_days, past, month (give month 1-12), year (give year)',
      '- month: 1-12 only when period is month, else 0. year: four digits if the question names a year, else 0',
      '- min, max: deposit value limits in rupees (1 lakh = 100000), 0 when not asked',
      '- sort: default, maturity (soonest first), amount (largest first), amount_low, rate (highest % first), rate_low',
      '- interest: any, pending (still to come), received, overdue',
      'Questions can be English, Tamil or Tanglish (Tamil in English letters).',
      'Examples:',
      'Q: which deposits mature in march', exampleJson({ date: 'maturity', period: 'month', month: 3, sort: 'maturity' }),
      'Q: ' + m1 + ' total deposit evlo', exampleJson({ intent: 'total', who: m1 }),
      'Q: அடுத்த மாதம் எவ்வளவு வட்டி வரும்', exampleJson({ intent: 'interest', date: 'income', period: 'next_month', interest: 'pending' }),
      'Q: highest interest rate deposit', exampleJson({ intent: 'top', status: 'open', sort: 'rate' }),
      'Q: how many ' + b1 + ' deposits are closed', exampleJson({ intent: 'count', bank: b1, status: 'closed' }),
      'Q: deposits above 2 lakh maturing this year', exampleJson({ date: 'maturity', period: 'this_year', min: 200000, sort: 'maturity' }),
      'Q: overdue interest', exampleJson({ intent: 'interest', date: 'income', interest: 'overdue' })
    ].join('\n');
    return sys;
  }

  /** Map the model's JSON (short keys) into a query. Returns null when it is not usable. */
  function fromModelQuery(json, data) {
    var o;
    try { o = typeof json === 'string' ? JSON.parse(json) : json; } catch (e) { return null; }
    if (!o || typeof o !== 'object') return null;
    return cleanQuery({
      intent: o.intent, memberName: o.who, bank: o.bank, village: o.village, status: o.status, type: o.type,
      date: o.date, period: o.period, month: o.month, year: o.year, min: o.min, max: o.max, sort: o.sort, interest: o.interest
    }, data);
  }

  /* ================================================================ answering from the data */

  function monthRange(y, m) {
    var from = U.iso(y, m, 1);
    return { from: from, to: U.iso(y, m, U.daysInMonth(y, m)) };
  }

  /** The date range a query's time words mean, relative to today. Null when there are none. */
  function resolveRange(q, today) {
    var t = U.parseISO(today), r = null;
    switch (q.period) {
      case 'today': r = { from: today, to: today }; break;
      case 'this_week': r = { from: today, to: U.addDays(today, 6) }; break;
      case 'this_month': r = monthRange(t.y, t.m); break;
      case 'next_month': r = monthRange(t.m === 12 ? t.y + 1 : t.y, t.m === 12 ? 1 : t.m + 1); break;
      case 'last_month': r = monthRange(t.m === 1 ? t.y - 1 : t.y, t.m === 1 ? 12 : t.m - 1); break;
      case 'this_year': r = { from: U.iso(t.y, 1, 1), to: U.iso(t.y, 12, 31) }; break;
      case 'next_year': r = { from: U.iso(t.y + 1, 1, 1), to: U.iso(t.y + 1, 12, 31) }; break;
      case 'next_30_days': r = { from: today, to: U.addDays(today, 30) }; break;
      case 'next_90_days': r = { from: today, to: U.addDays(today, 90) }; break;
      case 'past': r = { from: '1900-01-01', to: U.addDays(today, -1) }; break;
      case 'year': r = { from: U.iso(q.year || t.y, 1, 1), to: U.iso(q.year || t.y, 12, 31) }; break;
      case 'month': {
        var y = q.year;
        if (!y) {
          // maturity and income dates: the next such month; deposit dates: the most recent one
          if (q.date === 'start') y = q.month > t.m ? t.y - 1 : t.y;
          else y = q.month < t.m ? t.y + 1 : t.y;
        }
        r = monthRange(y, q.month);
        break;
      }
      default: r = null;
    }
    if (r) r.period = q.period;
    return r;
  }

  function rangeLabel(q, range, lang) {
    if (!range) return '';
    var ta = lang === 'ta';
    switch (q.period) {
      case 'today': return ta ? 'இன்று' : 'today';
      case 'this_week': return ta ? 'இந்த வாரம்' : 'in the next 7 days';
      case 'this_month': return ta ? 'இந்த மாதம்' : 'this month';
      case 'next_month': return ta ? 'அடுத்த மாதம்' : 'next month';
      case 'last_month': return ta ? 'கடந்த மாதம்' : 'last month';
      case 'next_30_days': return ta ? 'அடுத்த 30 நாட்களில்' : 'in the next 30 days';
      case 'next_90_days': return ta ? 'அடுத்த 90 நாட்களில்' : 'in the next 90 days';
      case 'past': return ta ? 'இதுவரை' : 'before today';
      case 'this_year': case 'next_year': case 'year': {
        var y = range.from.slice(0, 4);
        return ta ? y + ' ஆண்டில்' : 'in ' + y;
      }
      case 'month': {
        var p = U.parseISO(range.from);
        return ta ? MONTHS_TA[p.m - 1] + ' ' + p.y + '-இல்' : 'in ' + MONTHS_EN[p.m - 1] + ' ' + p.y;
      }
    }
    return '';
  }

  function statusMatch(dep, status, today) {
    var pos = M.position(dep, today);
    switch (status) {
      case 'open': return dep.status !== 'Closed';
      case 'active': return pos === 'Active';
      case 'maturing_soon': return pos === 'Maturing Soon';
      case 'matured': return pos === 'Matured';
      case 'closed': return dep.status === 'Closed';
      default: return true;
    }
  }

  function depositFilter(data, q, today) {
    return data.deposits.filter(function (d) {
      if (q.memberId && d.memberId !== q.memberId) return false;
      if (q.bank && U.normKey(d.bank) !== U.normKey(q.bank)) return false;
      if (q.village) {
        var m = M.member(data, d.memberId);
        if (U.normKey(d.village) !== U.normKey(q.village) && !(m && U.normKey(m.village) === U.normKey(q.village))) return false;
      }
      if (!statusMatch(d, q.status, today)) return false;
      if (q.type === 'simple' && d.interestType !== 'Simple') return false;
      if (q.type === 'cumulative' && d.interestType !== 'Cumulative') return false;
      if (q.min && (+d.depositAmount || 0) < q.min) return false;
      if (q.max && (+d.depositAmount || 0) > q.max) return false;
      return true;
    });
  }

  function sortDeposits(list, sort, data) {
    var idn = function (d) { return parseInt(String(d.id).replace(/\D/g, ''), 10) || 0; };
    list.sort(function (a, b) {
      var r = 0;
      if (sort === 'maturity') r = (a.maturityDate || '9999') < (b.maturityDate || '9999') ? -1 : (a.maturityDate || '9999') > (b.maturityDate || '9999') ? 1 : 0;
      else if (sort === 'amount') r = (+b.depositAmount || 0) - (+a.depositAmount || 0);
      else if (sort === 'amount_low') r = (+a.depositAmount || 0) - (+b.depositAmount || 0);
      else if (sort === 'rate') r = (+b.interestRate || 0) - (+a.interestRate || 0);
      else if (sort === 'rate_low') r = (+a.interestRate || 0) - (+b.interestRate || 0);
      else if (sort === 'start' || sort === 'income') {
        var f = sort === 'start' ? 'startDate' : 'incomeDate';
        r = (a[f] || '9999') < (b[f] || '9999') ? -1 : (a[f] || '9999') > (b[f] || '9999') ? 1 : 0;
      }
      else r = M.memberName(data, a.memberId).localeCompare(M.memberName(data, b.memberId));
      return r || idn(a) - idn(b);
    });
    return list;
  }

  /**
   * Runs a query against the data. Everything the answer says comes from here.
   * Result: { q, range, kind, deposits, payments, count, principal, interest, stats }
   */
  function runQuery(data, q, today) {
    q = cleanQuery(q, data);
    var res = { q: q, range: resolveRange(q, today), kind: q.intent, deposits: [], payments: [], count: 0, principal: 0, interest: 0 };
    if (q.intent === 'summary') {
      res.stats = M.computeStats(data, today);
      res.insights = insights(data, today);
      return res;
    }
    if (q.intent === 'help' || q.intent === 'add' || q.intent === 'unknown') return res;

    var deps = depositFilter(data, q, today);

    if (q.intent === 'interest') {
      var ids = {};
      deps.forEach(function (d) { ids[d.id] = true; });
      var range = res.range;
      var pays = data.payments.filter(function (p) {
        if (!ids[p.depositId]) return false;
        var overdue = p.status !== 'Received' && p.dueDate < today;
        if (q.interest === 'received' && p.status !== 'Received') return false;
        if (q.interest === 'pending' && (p.status === 'Received' || overdue)) return false;
        if (q.interest === 'overdue' && !overdue) return false;
        var when = p.status === 'Received' && q.interest === 'received' ? (p.receivedDate || p.dueDate) : p.dueDate;
        if (range && (when < range.from || when > range.to)) return false;
        return true;
      }).sort(function (a, b) { return a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0; });
      res.payments = pays;
      res.count = pays.length;
      res.interest = U.round2(pays.reduce(function (s, p) {
        return s + (+(p.status === 'Received' ? (p.receivedAmount || p.expectedAmount) : p.expectedAmount) || 0);
      }, 0));
      var seen = {};
      pays.forEach(function (p) { if (!seen[p.depositId]) { seen[p.depositId] = true; var d = M.deposit(data, p.depositId); if (d) res.deposits.push(d); } });
      res.principal = U.round2(res.deposits.reduce(function (s, d) { return s + (+d.depositAmount || 0); }, 0));
      return res;
    }

    if (res.range && q.date !== 'none') {
      var field = q.date === 'start' ? 'startDate' : q.date === 'income' ? 'incomeDate' : 'maturityDate';
      deps = deps.filter(function (d) { var v = d[field]; return U.isValidISO(v) && v >= res.range.from && v <= res.range.to; });
    }
    var sort = q.sort;
    if (q.intent === 'top' && sort === 'default') sort = 'amount';
    if (sort === 'default' && res.range && q.date === 'start') sort = 'start';
    if (sort === 'default' && res.range && q.date === 'income') sort = 'income';
    if (q.intent === 'top' && q.status === 'any') deps = deps.filter(function (d) { return d.status !== 'Closed'; });
    if ((sort === 'rate' || sort === 'rate_low') && q.intent === 'top') deps = deps.filter(function (d) { return +d.interestRate > 0; });
    sortDeposits(deps, sort, data);
    res.deposits = deps;
    res.count = deps.length;
    res.principal = U.round2(deps.reduce(function (s, d) { return s + (+d.depositAmount || 0); }, 0));
    res.interest = U.round2(deps.reduce(function (s, d) { return s + (+d.interestAmount || 0); }, 0));
    res.sort = sort;
    return res;
  }

  /* ---------------------------------------------------------------- wording */

  function depWord(n, lang) {
    if (lang === 'ta') return n + ' டெபாசிட்' + (n === 1 ? '' : 'கள்');
    return n + (n === 1 ? ' deposit' : ' deposits');
  }

  /** "for Amma at SBI in Tambaram, open, cumulative" in the answer's language. */
  function filterWords(q, lang) {
    var parts = [];
    if (lang === 'ta') {
      if (q.memberName) parts.push(q.memberName + ' பெயரில்');
      if (q.bank) parts.push(q.bank + ' வங்கியில்');
      if (q.village) parts.push(q.village + ' ஊரில்');
      var st = { open: 'நடப்பில் உள்ள', active: 'நடப்பில் உள்ள', maturing_soon: 'விரைவில் முதிர்வடையும்', matured: 'முதிர்ந்த', closed: 'மூடப்பட்ட' }[q.status];
      if (st) parts.push(st);
      if (q.type === 'cumulative') parts.push('கூட்டு வட்டி');
      if (q.type === 'simple') parts.push('தனி வட்டி');
      if (q.min) parts.push(U.fmtMoney(q.min) + '-க்கு மேல்');
      if (q.max) parts.push(U.fmtMoney(q.max) + '-க்கு கீழ்');
      return parts.join(' ');
    }
    if (q.status !== 'any') parts.push({ open: 'open', active: 'active', maturing_soon: 'maturing soon', matured: 'matured', closed: 'closed' }[q.status]);
    if (q.type !== 'any') parts.push(q.type);
    var pre = parts.join(', ');
    var post = [];
    if (q.memberName) post.push('for ' + q.memberName);
    if (q.bank) post.push('at ' + q.bank);
    if (q.village) post.push('in ' + q.village);
    if (q.min) post.push('above ' + U.fmtMoney(q.min));
    if (q.max) post.push('up to ' + U.fmtMoney(q.max));
    return { pre: pre, post: post.join(' ') };
  }

  function dateWord(q, lang) {
    if (q.date === 'start') return lang === 'ta' ? 'போடப்பட்ட' : 'started';
    if (q.date === 'income') return lang === 'ta' ? 'வட்டி தேதி வரும்' : 'with interest due';
    return lang === 'ta' ? 'முதிர்வடையும்' : 'maturing';
  }

  function depositFact(data, d, today) {
    var m = M.member(data, d.memberId);
    return 'S.No ' + d.id + ' · ' + (m ? m.name : 'Unknown') + ' · ' + (d.bank || 'bank not set') + ' · ' + U.fmtMoney(d.depositAmount) +
      (+d.interestRate ? ' at ' + U.fmtRate(d.interestRate) : '') +
      (U.isValidISO(d.maturityDate) ? ' · matures ' + U.fmtDate(d.maturityDate) : '') +
      (+d.interestAmount ? ' · interest ' + U.fmtMoney(d.interestAmount) + (U.isValidISO(d.incomeDate) ? ' on ' + U.fmtDate(d.incomeDate) : '') : '') +
      ' · ' + M.position(d, today);
  }

  /** The app's own answer (used as is without a model, and as the fallback when the model's sentence fails the checks). */
  function answerText(res, data, today, lang) {
    var q = res.q, ta = lang === 'ta', r = rangeLabel(q, res.range, lang), f = filterWords(q, lang);
    var first = res.deposits[0];
    if (q.intent === 'help') return helpText(lang);
    if (q.intent === 'unknown') return ta ? 'மன்னிக்கவும், கேள்வி புரியவில்லை. கீழே உள்ள மாதிரிகளில் ஒன்றை முயற்சிக்கவும்.' : 'Sorry, I could not understand that. Try one of the examples below.';
    if (q.intent === 'add') return ta ? 'புதிய டெபாசிட்டின் விவரங்களை எழுதுங்கள் அல்லது ரசீதை ஸ்கேன் செய்யுங்கள்.' : 'Describe the new deposit, or scan its receipt, and I will fill in the form for you to check.';
    if (q.intent === 'summary') return summaryText(res, lang);

    if (q.intent === 'interest') {
      var what = { overdue: ta ? 'நிலுவையில் உள்ள வட்டி' : 'Overdue interest', received: ta ? 'வந்த வட்டி' : 'Interest received',
        pending: ta ? 'வர வேண்டிய வட்டி' : 'Interest to come', any: ta ? 'வட்டி' : 'Interest' }[q.interest];
      if (ta) {
        var head = [f, r].filter(Boolean).join(' ');
        if (!res.count) return (head ? head + ' ' : '') + what + ' எதுவும் இல்லை.';
        return (head ? head + ' ' : '') + what + ': ' + U.fmtMoney(res.interest) + ' (' + depWord(res.deposits.length, 'ta') + ').';
      }
      var scope = [f.post, r].filter(Boolean).join(' ');
      if (!res.count) return 'No ' + what.toLowerCase() + (scope ? ' ' + scope : '') + '.';
      var tail = res.payments.length === 1 ? ', on ' + U.fmtDate(res.payments[0].dueDate) + ' from S.No ' + res.payments[0].depositId : ' from ' + depWord(res.deposits.length, 'en');
      return what + (scope ? ' ' + scope : '') + ': ' + U.fmtMoney(res.interest) + tail + '.';
    }

    var dw = res.range && q.date !== 'none' ? dateWord(q, lang) : '';
    if (q.intent === 'top') {
      if (!first) return ta ? 'பொருந்தும் டெபாசிட் எதுவும் இல்லை.' : 'There are no matching deposits.';
      var mm = M.member(data, first.memberId), who = mm ? mm.name : '';
      var byRate = res.sort === 'rate' || res.sort === 'rate_low';
      var high = res.sort === 'rate' || res.sort === 'amount';
      if (ta) {
        return (byRate ? (high ? 'அதிக' : 'குறைந்த') + ' வட்டி விகிதம்: ' : (high ? 'பெரிய' : 'சிறிய') + ' டெபாசிட்: ') +
          'S.No ' + first.id + ' — ' + who + ', ' + first.bank + ', ' + U.fmtMoney(first.depositAmount) + ' ' + U.fmtRate(first.interestRate) + '.';
      }
      return 'The ' + (byRate ? (high ? 'highest rate' : 'lowest rate') : (high ? 'largest deposit' : 'smallest deposit')) + (f.post ? ' ' + f.post : '') + ' is S.No ' + first.id +
        ': ' + who + ', ' + (first.bank || 'bank not set') + ', ' + U.fmtMoney(first.depositAmount) + (+first.interestRate ? ' at ' + U.fmtRate(first.interestRate) : '') +
        (U.isValidISO(first.maturityDate) ? ', maturing ' + U.fmtDate(first.maturityDate) : '') + '.';
    }

    if (ta) {
      var lead = [f, r, dw].filter(Boolean).join(' ');
      if (!res.count) return (lead ? lead + ' ' : '') + 'டெபாசிட் எதுவும் இல்லை.';
      if (q.intent === 'count') return (lead ? lead + ' ' : '') + depWord(res.count, 'ta') + ' உள்ளன.';
      var s = (lead ? lead + ' ' : '') + depWord(res.count, 'ta') + ', மொத்தம் ' + U.fmtMoney(res.principal) + '.';
      if (q.sort === 'maturity' && first && U.isValidISO(first.maturityDate)) s += ' முதலில்: S.No ' + first.id + ', ' + U.fmtDate(first.maturityDate) + '.';
      return s;
    }
    var noun = (f.pre ? f.pre + ' ' : '') + 'deposit';
    var scope2 = [f.post, dw ? dw + ' ' + r : r].filter(Boolean).join(' ');
    if (!res.count) return 'There are no ' + noun + 's' + (scope2 ? ' ' + scope2 : '') + '.';
    if (q.intent === 'count') return 'There ' + (res.count === 1 ? 'is 1 ' + noun : 'are ' + res.count + ' ' + noun + 's') + (scope2 ? ' ' + scope2 : '') + '.';
    if (q.intent === 'total') {
      return 'The total is ' + U.fmtMoney(res.principal) + ' across ' + res.count + ' ' + noun + (res.count === 1 ? '' : 's') + (scope2 ? ' ' + scope2 : '') +
        (res.interest ? ', with ' + U.fmtMoney(res.interest) + ' interest over their terms' : '') + '.';
    }
    var out = (res.count === 1 ? '1 ' + noun : res.count + ' ' + noun + 's') + (scope2 ? ' ' + scope2 : '') + ', totalling ' + U.fmtMoney(res.principal) + '.';
    if (q.sort === 'maturity' && first && U.isValidISO(first.maturityDate)) {
      var fm = M.member(data, first.memberId);
      out += ' ' + (res.count === 1 ? 'It' : 'The first') + ' is S.No ' + first.id + ' (' + (fm ? fm.name : '') + ', ' + (first.bank || 'bank not set') + ', ' +
        U.fmtMoney(first.depositAmount) + ') on ' + U.fmtDate(first.maturityDate) + '.';
    }
    return out;
  }

  function summaryText(res, lang) {
    var st = res.stats;
    if (lang === 'ta') {
      return depWord(st.active, 'ta') + ' நடப்பில், மொத்தம் ' + U.fmtMoney(st.principal) + '. அடுத்த 30 நாட்களில் வட்டி ' + U.fmtMoney(st.upcoming30.amount) +
        (st.overdue.count ? '; நிலுவை ' + U.fmtMoney(st.overdue.amount) : '') + (st.maturingSoon.length ? '; ' + depWord(st.maturingSoon.length, 'ta') + ' விரைவில் முதிர்வடையும்' : '') + '.';
    }
    return st.active + ' open deposit' + (st.active === 1 ? '' : 's') + ' worth ' + U.fmtMoney(st.principal) + '. ' +
      'Interest due in the next 30 days: ' + U.fmtMoney(st.upcoming30.amount) + '.' +
      (st.overdue.count ? ' Overdue interest: ' + U.fmtMoney(st.overdue.amount) + '.' : ' Nothing is overdue.') +
      (st.maturingSoon.length ? ' ' + depWord(st.maturingSoon.length, 'en') + ' mature' + (st.maturingSoon.length === 1 ? 's' : '') + ' within 30 days.' : '') +
      (st.matured.length ? ' ' + depWord(st.matured.length, 'en') + ' matured and ' + (st.matured.length === 1 ? 'is' : 'are') + ' waiting to be renewed or closed.' : '');
  }

  function helpText(lang) {
    if (lang === 'ta') return 'உங்கள் டெபாசிட்கள் பற்றி தமிழிலோ ஆங்கிலத்திலோ கேளுங்கள்: எந்த டெபாசிட் எப்போது முதிர்வடையும், யாருக்கு எவ்வளவு, எவ்வளவு வட்டி வரும். புதிய டெபாசிட்டை எழுதியோ ரசீதை ஸ்கேன் செய்தோ சேர்க்கலாம்.';
    return 'Ask about your deposits in English, Tamil or Tanglish: what matures when, totals for a person or bank, interest coming or overdue, highest rates. You can also add a deposit by describing it or scanning its receipt.';
  }

  /** Facts handed to the model to word the answer. Only these numbers may appear in its sentence. */
  function factsText(res, data, today) {
    var lines = ['Answer from the app: ' + answerText(res, data, today, 'en')];
    if (res.q.intent === 'summary') {
      (res.insights || []).slice(0, 5).forEach(function (i) { lines.push('Note: ' + i.title + '. ' + i.text); });
      return lines.join('\n');
    }
    if (res.q.intent === 'interest') {
      res.payments.slice(0, 8).forEach(function (p) {
        var d = M.deposit(data, p.depositId), m = d ? M.member(data, d.memberId) : null;
        lines.push('S.No ' + p.depositId + ' · ' + (m ? m.name : '') + ' · ' + (d ? d.bank : '') + ' · interest ' + U.fmtMoney(p.status === 'Received' ? (p.receivedAmount || p.expectedAmount) : p.expectedAmount) +
          ' · due ' + U.fmtDate(p.dueDate) + (p.status === 'Received' ? ' · received' : p.dueDate < today ? ' · overdue' : ''));
      });
    } else {
      res.deposits.slice(0, 8).forEach(function (d) { lines.push(depositFact(data, d, today)); });
    }
    if (res.count > 8) lines.push('…and ' + (res.count - 8) + ' more');
    return lines.join('\n');
  }

  function answerPrompt(lang) {
    return [
      'You are the helper inside a family\'s fixed-deposit app. Write a short, friendly answer (1 to 3 sentences) to the question using ONLY the facts given.',
      'Copy amounts, dates and S.No numbers exactly as written in the facts. Do not calculate anything new. Do not add advice.',
      lang === 'ta' ? 'Write the answer in Tamil (Tamil script). Keep S.No numbers, amounts with ₹ and dates as they are.' : 'Write in simple English. If the question was in Tanglish, you may answer in simple Tanglish.',
      'Never invent deposits, banks, people or numbers.'
    ].join('\n');
  }

  /* ---------------------------------------------------------------- checking the model's sentence */

  function numbersIn(text) {
    var out = [];
    String(text).replace(/\d[\d,]*(\.\d+)?/g, function (m) {
      var n = m.replace(/,/g, '').replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
      if (n) out.push(n);
      return m;
    });
    return out;
  }

  /** True when every number in the model's sentence also appears in the facts (so it made nothing up). */
  function numbersConsistent(answer, facts) {
    var allowed = {};
    numbersIn(facts).forEach(function (n) { allowed[n] = true; });
    var bad = numbersIn(answer).filter(function (n) { return !allowed[n]; });
    return bad.length === 0;
  }

  /** Clean the model's text: drop thinking tags, stray quotes, keep at most a few sentences. */
  function cleanAnswer(text) {
    var s = String(text || '').replace(/<think>[\s\S]*?<\/think>/g, '');
    var open = s.indexOf('<think>');
    if (open >= 0) s = s.slice(0, open); // still "thinking": nothing usable after this point
    s = s.replace(/<\/?think>/g, '');
    s = s.replace(/^\s*(answer|reply|a)\s*:\s*/i, '').replace(/^["'\s]+|["'\s]+$/g, '').trim();
    return s;
  }

  function acceptableAnswer(text, facts, lang) {
    var s = cleanAnswer(text);
    if (s.length < 4 || s.length > 600) return false;
    if (lang === 'ta' && !TAMIL_RE.test(s)) return false;
    return numbersConsistent(s, facts);
  }

  /* ================================================================ deposits from text (typing or a receipt) */

  var DRAFT_FIELDS = ['memberName', 'bank', 'accountNumber', 'depositAmount', 'interestRate', 'startDate', 'days', 'months', 'maturityDate',
    'interestType', 'interestAmount', 'village', 'notes'];

  function blankDraft() {
    return { memberName: '', bank: '', accountNumber: '', depositAmount: '', interestRate: '', startDate: '', days: '', months: '', maturityDate: '',
      interestType: '', interestAmount: '', village: '', notes: '' };
  }

  function guessBank(t, voc) {
    var b = matchBank(t, voc);
    if (b) return b.name;
    var g = bankGroupIn(t);
    if (g) return g[0];
    // "<Name> Bank" written out
    var m = /([a-z][a-z.&]*(?: [a-z][a-z.&]*){0,3}) bank\b/.exec(t);
    if (m && !/^(the|my|in|at|of|from|to)$/.test(m[1])) {
      var words = m[1].split(' ').filter(function (w) { return !/^(the|my|in|at|from|to|with|for|amount)$/.test(w); });
      if (words.length) return words.map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); }).join(' ') + ' Bank';
    }
    return '';
  }

  function findDates(raw) {
    var out = [], s = String(raw);
    var re = /(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}(?:st|nd|rd|th)?[-/ .]*[A-Za-z]{3,9}\.?[-/ .,]*\d{2,4}|[A-Za-z]{3,9}\.? \d{1,2},? \d{4})/g, m;
    while ((m = re.exec(s))) {
      var iso = U.parseFlexibleDate(m[1]);
      if (iso) out.push({ iso: iso, at: m.index, text: m[1] });
    }
    return out;
  }

  /** The text just before a position (for labels such as "Maturity Date: …"). */
  function labelBefore(raw, at) {
    var before = String(raw).slice(Math.max(0, at - 40), at).toLowerCase();
    var nl = before.lastIndexOf('\n');
    return nl >= 0 ? before.slice(nl + 1) : before;
  }

  /**
   * Reads a deposit from free text or a receipt's OCR text with plain rules: "Amma 50,000 SBI 7.1% 1 year from 5 Jan 2026",
   * or a bank receipt with labels. Returns { draft, found: count of fields found }.
   */
  function parseDepositRules(text, data, today) {
    var raw = String(text || ''), t = norm(raw), voc = vocab(data), d = blankDraft(), found = 0;
    var mem = matchMember(t, voc);
    if (mem) { d.memberName = mem.name; found++; }
    else {
      // "Name: Mrs. K. Lakshmi" on a receipt, "for Amma" / "in the name of Ravi" when typed, or a name typed first ("Amma 50,000 …")
      var nm = /(?:name|depositor|depositer|customer|applicant)\s*(?:name)?\s*[:\-]\s*([A-Za-z][A-Za-z .]{2,40})/i.exec(raw) ||
        /\b(?:for|in the name of)\s+([A-Z][a-z]{2,}(?:\s[A-Z][a-z]+)?)\b/.exec(raw) ||
        /^\s*([A-Z][a-z]{2,}(?:\s[A-Z][a-z]+)?)\s+(?=(?:rs\.?\s*|₹\s*)?\d)/.exec(raw);
      if (nm) {
        var cand = nm[1].replace(/\s+/g, ' ').trim().replace(/\b(mr|mrs|ms|smt|shri|sri|thiru|tmt)\.?\s+/gi, '').replace(/^([a-z]\.\s*)+/i, '').trim();
        if (cand && !bankGroupIn(norm(cand)) && !matchMonth(norm(cand)) && !/^(fixed|deposit|bank|new|add|the)$/i.test(cand)) { d.memberName = cand; found++; }
      }
    }
    var bank = guessBank(t, voc);
    if (bank) { d.bank = bank; found++; }
    var vil = matchVillage(t, voc);
    if (vil && (!mem || norm(vil.name) !== mem.key)) { d.village = vil.name; }

    // deposit / receipt number
    var acc = /(?:fd|fdr|tdr|deposit|receipt|account|a\/c|acc|ac)\.?\s*(?:no|number|#)\.?\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-\/]{3,24})/i.exec(raw);
    if (acc && /\d{3}/.test(acc[1])) { d.accountNumber = acc[1].replace(/[\-\/]+$/, ''); found++; }

    // rate: "7.1%", "7.1 percent", "rate 7.1", "ROI: 7.10"
    var rate = /(\d{1,2}(?:\.\d{1,3})?)\s*(?:%|percent|per cent|p\.?a\.?|சதவீதம்)/i.exec(raw) ||
      /(?:rate|roi|interest rate|rate of interest|வட்டி விகிதம்)\s*(?:of interest)?\s*[:\-]?\s*(\d{1,2}(?:\.\d{1,3})?)/i.exec(raw);
    if (rate && +rate[1] > 0 && +rate[1] < 20) { d.interestRate = +rate[1]; found++; }

    // tenure: days / months / years
    var ten = /(\d{1,4})\s*(days?|d\b|நாட்கள்|நாள்)/i.exec(raw);
    var tenM = /(\d{1,3})\s*(months?|mths?|மாதம்|மாதங்கள்)/i.exec(raw);
    var tenY = /(\d{1,2}(?:\.\d)?)\s*(years?|yrs?|ஆண்டு|ஆண்டுகள்|வருடம்|varusham)/i.exec(raw);
    if (ten && +ten[1] >= 7 && +ten[1] <= 3700) { d.days = +ten[1]; found++; }
    else if (tenM && +tenM[1] >= 1 && +tenM[1] <= 120) { d.months = +tenM[1]; found++; }
    else if (tenY && +tenY[1] > 0 && +tenY[1] <= 10) {
      var yrs = +tenY[1];
      if (yrs % 1 === 0) d.months = yrs * 12; else d.months = Math.round(yrs * 12);
      found++;
    }

    // dates: labelled ones first, then "from"/"on" + date, then the order they appear in
    var dates = findDates(raw);
    dates.forEach(function (x) {
      var lab = labelBefore(raw, x.at);
      if (/matur|due date|maturity|முதிர்வு|till|until|to\s*$/.test(lab) && !d.maturityDate) d.maturityDate = x.iso;
      else if (/deposit date|date of deposit|issue|opened|from|start|value date|dated|on\s*$|போட்ட|தேதி/.test(lab) && !d.startDate) d.startDate = x.iso;
    });
    var rest = dates.filter(function (x) { return x.iso !== d.startDate && x.iso !== d.maturityDate; }).map(function (x) { return x.iso; }).sort();
    if (!d.startDate && rest.length) { d.startDate = rest.shift(); }
    if (!d.maturityDate && rest.length) { var later = rest.filter(function (x) { return x > d.startDate; }); if (later.length) d.maturityDate = later[later.length - 1]; }
    if (!d.startDate && /\b(today|innaiku|inniku)\b|இன்று/.test(t)) d.startDate = today;
    if (d.startDate) found++;
    if (d.maturityDate) found++;

    // amounts: labelled deposit amount, else the biggest plausible rupee figure that is not a year/number
    var labelled = /(?:deposit amount|principal|amount deposited|deposit value|amount|தொகை)\s*(?:rs\.?|₹|inr)?\s*[:\-]?\s*(?:rs\.?|₹|inr)?\s*([\d,]+(?:\.\d{1,2})?)\s*(lakhs?|lacs?|l\b|k\b|thousand|லட்சம்|ஆயிரம்)?/i.exec(raw);
    var amount = labelled ? toRupees(labelled[1], labelled[2]) : 0;
    if (!amount) {
      var re = /(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(lakhs?|lacs?|l\b|k\b|thousand|crores?|லட்சம்|ஆயிரம்)?/gi, mm, best = 0;
      while ((mm = re.exec(raw))) {
        var tail = raw.slice(mm.index + mm[0].length, mm.index + mm[0].length + 3);
        if (/^\s*(%|days?|months?|years?|yrs?|mths?|நாள்|மாத|ஆண்டு)/i.test(raw.slice(mm.index + mm[0].length, mm.index + mm[0].length + 8))) continue;
        if (/^[-/.]\d/.test(tail)) continue; // part of a date
        var v = toRupees(mm[1], mm[2]);
        if (!mm[2] && /^(19|20)\d\d$/.test(mm[1])) continue; // a year
        if (v >= 500 && v > best && v < 1e10) best = v;
      }
      amount = best;
    }
    if (amount) { d.depositAmount = amount; found++; }

    var mv = /(?:interest amount|amount of interest|interest earned|interest payable|total interest|வட்டித் தொகை)\s*[:\-]?\s*(?:rs\.?|₹|inr)?\s*([\d,]+(?:\.\d{1,2})?)/i.exec(raw);
    if (mv) { var iv = toRupees(mv[1]); if (iv > 0 && iv < (amount || Infinity)) d.interestAmount = iv; }

    if (anyPhrase(t, KW.cumulative) || /reinvest/i.test(raw)) d.interestType = 'Cumulative';
    else if (anyPhrase(t, KW.simple) || /monthly|quarterly|payout/i.test(raw)) d.interestType = 'Simple';
    return { draft: d, found: found };
  }

  /* ---- with the model */

  function extractGrammar(data) {
    var str = 'str ::= "\\"" ( [^"\\\\\\x00-\\x1f] | "\\\\" ["\\\\/nt] ){0,80} "\\""';
    return [
      'root ::= "{" ' + [
        '"\\"member\\":" str', '",\\"bank\\":" str', '",\\"deposit_no\\":" str', '",\\"amount\\":" num',
        '",\\"rate\\":" rate', '",\\"start\\":" date', '",\\"days\\":" int', '",\\"months\\":" int', '",\\"maturity\\":" date',
        '",\\"type\\":" itype', '",\\"interest\\":" num', '",\\"village\\":" str', '",\\"remarks\\":" str'
      ].join(' ') + ' "}"',
      str,
      'num ::= "0" | [1-9] [0-9]{0,10} ( "." [0-9]{1,2} )?',
      'int ::= "0" | [1-9] [0-9]{0,3}',
      'rate ::= "0" | [1-9] [0-9]? ( "." [0-9]{1,3} )? | "0." [0-9]{1,3}',
      'date ::= "\\"\\"" | "\\"" [12] [0-9] [0-9] [0-9] "-" [01] [0-9] "-" [0-3] [0-9] "\\""',
      'itype ::= "\\"\\"" | "\\"simple\\"" | "\\"cumulative\\""'
    ].join('\n');
  }

  function extractPrompt(data, today) {
    var voc = vocab(data);
    return [
      'You read a description or a bank receipt of ONE fixed deposit and fill in JSON. Reply with JSON only.',
      'Today is ' + today + '. Write dates as YYYY-MM-DD. Amounts are rupees: 1 lakh = 100000, 1 crore = 10000000.',
      'Use "" or 0 for anything the text does not say. Never guess numbers.',
      'member: the depositor. Family members: ' + listForPrompt(voc.members, 40) + '. Use one of these names if the text means them, otherwise the name as written.',
      'bank: bank name (known: ' + listForPrompt(voc.banks, 30) + '). deposit_no: FD / receipt / account number.',
      'amount: deposit value. rate: interest % per year. start: deposit date. days or months: the term (use months for "1 year" = 12). maturity: mature date.',
      'type: simple (interest paid out) or cumulative (interest added at maturity) or "". interest: interest amount for the whole term if written.',
      'village: village or town if written. remarks: anything else useful, short.',
      'Example: "Amma 1.5 lakh in Indian Bank 7.25% for 2 years from 10 June 2026, cumulative"',
      '{"member":"Amma","bank":"Indian Bank","deposit_no":"","amount":150000,"rate":7.25,"start":"2026-06-10","days":0,"months":24,"maturity":"","type":"cumulative","interest":0,"village":"","remarks":""}'
    ].join('\n');
  }

  function fromModelDeposit(json) {
    var o;
    try { o = typeof json === 'string' ? JSON.parse(json) : json; } catch (e) { return null; }
    if (!o || typeof o !== 'object') return null;
    var d = blankDraft();
    d.memberName = U.str(o.member).trim();
    d.bank = U.str(o.bank).trim();
    d.accountNumber = U.str(o.deposit_no).trim();
    d.depositAmount = +o.amount > 0 ? +o.amount : '';
    d.interestRate = +o.rate > 0 && +o.rate < 25 ? +o.rate : '';
    d.startDate = U.isValidISO(o.start) ? o.start : '';
    d.days = +o.days >= 7 && +o.days <= 3700 ? Math.round(+o.days) : '';
    d.months = +o.months >= 1 && +o.months <= 120 ? Math.round(+o.months) : '';
    d.maturityDate = U.isValidISO(o.maturity) ? o.maturity : '';
    d.interestType = o.type === 'cumulative' ? 'Cumulative' : o.type === 'simple' ? 'Simple' : '';
    d.interestAmount = +o.interest > 0 ? +o.interest : '';
    d.village = U.str(o.village).trim();
    d.notes = U.str(o.remarks).trim();
    return d;
  }

  /**
   * Combine the rules' reading with the model's. Plain rules are exact when they find something with a clear
   * label (numbers, dates), so they win for those; the model fills the gaps and resolves names.
   */
  function mergeDrafts(rule, model, sourceText) {
    var out = blankDraft();
    rule = rule || blankDraft();
    model = model || blankDraft();
    DRAFT_FIELDS.forEach(function (k) {
      var r = rule[k], m = model[k];
      var has = function (v) { return v !== '' && v !== undefined && v !== null && v !== 0; };
      out[k] = has(r) ? r : (has(m) ? m : '');
    });
    // a number the model gives must appear in the text (it may not invent amounts)
    var digits = String(sourceText || '').replace(/[,\s]/g, '');
    ['depositAmount', 'interestAmount'].forEach(function (k) {
      if (out[k] !== '' && out[k] === model[k] && out[k] !== rule[k]) {
        var n = String(out[k]), lakh = +out[k] / 1e5;
        if (digits.indexOf(n) < 0 && digits.indexOf(String(lakh)) < 0) out[k] = '';
      }
    });
    if (out.interestRate !== '' && out.interestRate === model.interestRate && out.interestRate !== rule.interestRate &&
        String(sourceText || '').indexOf(String(out.interestRate)) < 0) out.interestRate = '';
    return out;
  }

  /**
   * Turn a draft into the Add deposit form's fields. Works out days ↔ mature date from months,
   * matches the member, and reports what still needs the user's attention.
   */
  function draftToForm(draft, data, today) {
    var voc = vocab(data), d = draft || blankDraft();
    var f = { memberId: '', village: '', bank: d.bank || '', accountNumber: d.accountNumber || '', interestType: d.interestType || 'Simple',
      interestRate: d.interestRate === '' ? '' : +d.interestRate, depositAmount: d.depositAmount === '' ? '' : +d.depositAmount,
      startDate: U.isValidISO(d.startDate) ? d.startDate : today, days: '', maturityDate: '', incomeDate: '',
      interestAmount: d.interestAmount === '' ? '' : +d.interestAmount, notes: d.notes || '' };
    var newMember = '';
    if (d.memberName) {
      var fm = findByName(voc.members, d.memberName) || matchMember(norm(d.memberName), voc);
      if (fm) f.memberId = fm.id; else newMember = d.memberName;
    } else if (data.members.length === 1) f.memberId = data.members[0].id;
    var mem = f.memberId ? M.member(data, f.memberId) : null;
    f.village = d.village || (mem ? mem.village : '');
    if (U.isValidISO(d.maturityDate) && d.maturityDate > f.startDate) {
      f.maturityDate = d.maturityDate;
      f.days = U.diffDays(f.startDate, f.maturityDate);
    } else if (+d.days > 0) {
      f.days = +d.days;
      f.maturityDate = U.addDays(f.startDate, f.days);
    } else if (+d.months > 0) {
      var p = U.parseISO(f.startDate);
      f.maturityDate = U.addMonths(f.startDate, +d.months, p.d);
      f.days = U.diffDays(f.startDate, f.maturityDate);
    }
    if (f.maturityDate) f.incomeDate = f.maturityDate;
    var missing = [];
    if (!f.memberId) missing.push('memberId');
    if (!f.bank) missing.push('bank');
    if (f.depositAmount === '') missing.push('depositAmount');
    if (f.interestRate === '') missing.push('interestRate');
    if (!f.maturityDate) missing.push('days');
    return { form: f, newMember: newMember, missing: missing, startGuessed: !U.isValidISO(d.startDate) };
  }

  /* ================================================================ insights */

  var INSURANCE_LIMIT = 500000; // DICGC deposit insurance: ₹5 lakh per depositor per bank (principal + interest)

  /**
   * Things worth attention, worked out from the data. Each: { id, level: 'warn'|'info'|'good', title, text, action: {label, path} }.
   * Plain observations from the family's own book; no outside rates and no advice to buy anything.
   */
  function insights(data, today, opts) {
    opts = opts || {};
    var limit = opts.insuranceLimit || INSURANCE_LIMIT, out = [];
    var st = M.computeStats(data, today);
    var open = data.deposits.filter(function (d) { return d.status !== 'Closed'; });
    if (!data.deposits.length) return out;

    // 1. matured but not renewed or closed
    if (st.matured.length) {
      var idle = U.round2(st.matured.reduce(function (s, d) { return s + (+d.depositAmount || 0); }, 0));
      out.push({ id: 'matured', level: 'warn', title: U.fmtMoney(idle) + ' has matured and is waiting',
        text: depWord(st.matured.length, 'en') + ' passed the Mature Date but ' + (st.matured.length === 1 ? 'is' : 'are') + ' not renewed or closed yet' +
          (st.matured.length === 1 ? ' (S.No ' + st.matured[0].id + ', ' + U.fmtDate(st.matured[0].maturityDate) + ').' : ', the oldest since ' + U.fmtDate(st.matured[0].maturityDate) + '.'),
        action: { label: 'View', path: st.matured.length === 1 ? 'deposit/' + st.matured[0].id : 'search?position=Matured' } });
    }

    // 2. overdue interest
    if (st.overdue.count) {
      out.push({ id: 'overdue', level: 'warn', title: U.fmtMoney(st.overdue.amount) + ' interest is overdue',
        text: st.overdue.count + ' interest ' + (st.overdue.count === 1 ? 'payment has' : 'payments have') + ' not been marked as received after the Income Date.',
        action: { label: 'Check', path: 'payments' } });
    }

    // 3. above the deposit-insurance cover in one bank
    var per = {};
    open.forEach(function (d) {
      if (/post\s*office|^po$|india post/i.test(d.bank || '')) return; // Post Office deposits are not bank deposits
      var g = bankGroupIn(norm(d.bank)), bankKey = g ? g[0] : U.normKey(d.bank); // "SBI" and "State Bank of India" are one bank
      var k = d.memberId + '|' + bankKey;
      if (!per[k]) per[k] = { memberId: d.memberId, bank: d.bank, total: 0, count: 0 };
      per[k].total += +d.depositAmount || 0;
      per[k].count++;
    });
    Object.keys(per).map(function (k) { return per[k]; }).filter(function (x) { return x.bank && x.total > limit; })
      .sort(function (a, b) { return b.total - a.total; }).slice(0, 3).forEach(function (x) {
        out.push({ id: 'insurance-' + x.memberId + '-' + U.normKey(x.bank), level: 'info',
          title: M.memberName(data, x.memberId) + ' has ' + U.fmtMoney(U.round2(x.total)) + ' in ' + x.bank,
          text: 'That is above the ' + U.fmtMoney(limit) + ' deposit insurance cover (DICGC), which counts all deposits of one person in one bank together.',
          action: { label: 'View', path: 'search?bank=' + encodeURIComponent(x.bank) } });
      });

    // 4. the month with the most money maturing in the next 12 months
    var until = U.addDays(today, 365), byMonth = {}, openTotal = 0;
    open.forEach(function (d) {
      openTotal += +d.depositAmount || 0;
      if (U.isValidISO(d.maturityDate) && d.maturityDate >= today && d.maturityDate <= until) {
        var k = d.maturityDate.slice(0, 7);
        if (!byMonth[k]) byMonth[k] = { total: 0, count: 0 };
        byMonth[k].total += +d.depositAmount || 0;
        byMonth[k].count++;
      }
    });
    var peak = Object.keys(byMonth).sort(function (a, b) { return byMonth[b].total - byMonth[a].total; })[0];
    if (peak && byMonth[peak].count >= 2 && openTotal > 0 && byMonth[peak].total / openTotal >= 0.3) {
      out.push({ id: 'cluster', level: 'info', title: U.fmtMoney(U.round2(byMonth[peak].total)) + ' matures in ' + U.fmtMonthYear(peak + '-01'),
        text: depWord(byMonth[peak].count, 'en') + ' — ' + Math.round(byMonth[peak].total / openTotal * 100) + '% of the open money — mature in the same month.',
        action: { label: 'View', path: 'search?position=All' } });
    }

    // 5. deposits maturing soon at a rate well below the family's recent deposits
    var recent = data.deposits.filter(function (d) { return U.isValidISO(d.startDate) && d.startDate >= U.addDays(today, -365) && +d.interestRate > 0; });
    if (recent.length) {
      var bestRecent = recent.reduce(function (a, b) { return +b.interestRate > +a.interestRate ? b : a; });
      var soonLow = open.filter(function (d) {
        return U.isValidISO(d.maturityDate) && d.maturityDate >= today && d.maturityDate <= U.addDays(today, 90) &&
          +d.interestRate > 0 && +bestRecent.interestRate - +d.interestRate >= 0.75;
      }).sort(function (a, b) { return a.maturityDate < b.maturityDate ? -1 : 1; });
      if (soonLow.length) {
        var s0 = soonLow[0];
        out.push({ id: 'rate-' + s0.id, level: 'info', title: 'S.No ' + s0.id + ' earns ' + U.fmtRate(s0.interestRate) + ' and matures ' + U.fmtDate(s0.maturityDate),
          text: 'A deposit made this year got ' + U.fmtRate(bestRecent.interestRate) + ' at ' + (bestRecent.bank || 'a bank') + ' (S.No ' + bestRecent.id + '). Worth comparing rates when it renews.' +
            (soonLow.length > 1 ? ' ' + (soonLow.length - 1) + ' more like this in the next 90 days.' : ''),
          action: { label: 'Open', path: 'deposit/' + s0.id } });
      }
    }

    // 6. interest coming in the next 30 days
    if (st.upcoming30.count) {
      out.push({ id: 'income30', level: 'good', title: U.fmtMoney(st.upcoming30.amount) + ' interest in the next 30 days',
        text: 'From ' + st.upcoming30.count + ' Income Date' + (st.upcoming30.count === 1 ? '' : 's') + '. Mark each one as received when it arrives.',
        action: { label: 'See dates', path: 'payments' } });
    }

    // 7. average rate by bank (only with at least two banks)
    var byBank = {};
    open.forEach(function (d) {
      if (!d.bank || !(+d.interestRate > 0)) return;
      var k = U.normKey(d.bank);
      if (!byBank[k]) byBank[k] = { bank: d.bank, w: 0, amt: 0 };
      byBank[k].w += (+d.interestRate) * (+d.depositAmount || 0);
      byBank[k].amt += +d.depositAmount || 0;
    });
    var bankList = Object.keys(byBank).map(function (k) { return byBank[k]; }).filter(function (b) { return b.amt > 0; })
      .map(function (b) { return { bank: b.bank, rate: U.round2(b.w / b.amt), amt: b.amt }; }).sort(function (a, b) { return b.rate - a.rate; });
    if (bankList.length >= 2 && bankList[0].rate - bankList[bankList.length - 1].rate >= 0.5) {
      var hi = bankList[0], lo = bankList[bankList.length - 1];
      out.push({ id: 'banks', level: 'info', title: hi.bank + ' pays the most on average (' + U.fmtRate(hi.rate) + ')',
        text: 'Lowest is ' + lo.bank + ' at ' + U.fmtRate(lo.rate) + ' (weighted by deposit value, open deposits only).',
        action: { label: 'Banks', path: 'search?sort=bank' } });
    }

    // 8. incomplete rows
    if (st.incomplete.length) {
      out.push({ id: 'incomplete', level: 'warn', title: depWord(st.incomplete.length, 'en') + ' missing dates',
        text: 'Without a Mature Date or Income Date there are no reminders for ' + (st.incomplete.length === 1 ? 'it' : 'them') + ' (first: S.No ' + st.incomplete[0].id + ').',
        action: { label: 'Fix', path: 'deposit-edit/' + st.incomplete[0].id } });
    }

    if (!out.length && open.length) {
      out.push({ id: 'allgood', level: 'good', title: 'Everything is in order', text: 'Nothing is overdue or waiting, and every open deposit has its dates.', action: null });
    }
    return out;
  }

  function briefingPrompt(lang) {
    return [
      'You write a short monthly briefing for a family about their bank fixed deposits, using ONLY the notes given.',
      'Write 2 to 4 plain sentences, most important first. Copy amounts, dates and S.No numbers exactly. Do not calculate. Do not recommend products or banks.',
      lang === 'ta' ? 'Write in Tamil (Tamil script).' : 'Write in simple English.'
    ].join('\n');
  }

  function briefingFacts(list, data, today) {
    var st = M.computeStats(data, today);
    var lines = [st.active + ' open deposits worth ' + U.fmtMoney(st.principal) + '. Today is ' + U.fmtDate(today) + '.'];
    list.slice(0, 6).forEach(function (i) { lines.push('- ' + i.title + '. ' + i.text); });
    return lines.join('\n');
  }

  /* ================================================================ suggestions */

  function suggestions(data, lang) {
    var m = data.members[0] ? data.members[0].name : '', b = M.banks(data)[0] || '';
    if (lang === 'ta') {
      return ['அடுத்த மாதம் எந்த டெபாசிட் முதிர்வடையும்?', 'இந்த மாதம் எவ்வளவு வட்டி வரும்?', m ? m + ' பெயரில் மொத்தம் எவ்வளவு?' : 'மொத்தம் எவ்வளவு?', 'நிலுவையில் உள்ள வட்டி'];
    }
    return ['What matures next month?', 'Interest coming this month?', m ? 'Total for ' + m : 'Total of all deposits', b ? 'How many ' + b + ' deposits are open?' : 'Highest interest rate', 'Summary'];
  }

  DM.ai = {
    detectLang: detectLang, norm: norm, vocab: vocab,
    parseQuestion: parseQuestion, cleanQuery: cleanQuery, blankQuery: blankQuery,
    queryGrammar: queryGrammar, queryPrompt: queryPrompt, fromModelQuery: fromModelQuery,
    resolveRange: resolveRange, runQuery: runQuery, answerText: answerText, factsText: factsText, answerPrompt: answerPrompt,
    numbersConsistent: numbersConsistent, cleanAnswer: cleanAnswer, acceptableAnswer: acceptableAnswer,
    parseDepositRules: parseDepositRules, extractGrammar: extractGrammar, extractPrompt: extractPrompt, fromModelDeposit: fromModelDeposit,
    mergeDrafts: mergeDrafts, draftToForm: draftToForm, blankDraft: blankDraft,
    insights: insights, briefingPrompt: briefingPrompt, briefingFacts: briefingFacts, suggestions: suggestions, helpText: helpText,
    INSURANCE_LIMIT: INSURANCE_LIMIT, toRupees: toRupees, gbnfString: gbnfString, matchBank: matchBank, guessBank: guessBank
  };
})(window.DM = window.DM || {});
