#!/usr/bin/env node
// Makes the training and test data for tuning the on-device model to this app's own jobs.
//
//   node tools/finetune/gen_data.js <web/src/js dir> <out dir> [seed]
//
// Three jobs, each written exactly the way the app sends them to the model (the prompts come from the app's
// own code, so they can never drift apart):
//   1. question  -> query JSON   (AI.queryPrompt)   English, Tamil and Tanglish, with follow-ups
//   2. deposit text / receipt text -> deposit JSON   (AI.extractPrompt)
//   3. question + facts -> short answer sentence     (AI.answerPrompt)  — the target is the app's own template answer
// All families, names and amounts are invented. The answers are built from the phrases that produced the
// question, never read back from the app's rules, so the model learns the truth rather than the rules' habits.
'use strict';
const fs = require('fs'), path = require('path');
const DM = require(path.join(__dirname, '..', 'native-test', 'dm_node.js'))(process.argv[2]);
const OUT = process.argv[3];
const SEED = +(process.argv[4] || 1502);
if (!OUT) { console.error('usage: gen_data.js <src/js dir> <out dir> [seed]'); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });
const AI = DM.ai, M = DM.model, U = DM.util;

/* ------------------------------------------------------------------ random helpers */
function rng(seed) { let a = seed >>> 0; return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
let R = rng(SEED);
const rnd = () => R();
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = a => a[Math.floor(rnd() * a.length)];
const chance = p => rnd() < p;
function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = ri(0, i); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function sample(a, n) { return shuffle(a).slice(0, n); }

/* ------------------------------------------------------------------ invented family pools */
const MEMBER_POOL = ['Amma', 'Appa', 'Lakshmi', 'Meena Lakshmi', 'Ravi Kumar', 'Priya', 'Suresh', 'Anitha', 'Kannan', 'Selvi', 'Murugan',
  'Kavitha', 'Rajesh', 'Divya', 'Saravanan', 'Sundari', 'Venkatesh', 'Geetha', 'Arun', 'Deepa', 'Paati', 'Thatha', 'Chitra', 'Manikandan',
  'Revathi', 'Balu', 'Nirmala', 'Gopal', 'Janaki', 'Senthil', 'Vimala', 'Karthik', 'அம்மா', 'அப்பா', 'லட்சுமி', 'பாட்டி', 'தாத்தா', 'முருகன்'];
const BANK_POOL = ['SBI', 'Indian Bank', 'Canara Bank', 'Bank of Baroda', 'HDFC Bank', 'ICICI Bank', 'Union Bank', 'Karur Vysya Bank',
  'Post Office', 'Indian Overseas Bank', 'City Union Bank', 'Tamilnad Mercantile Bank', 'Axis Bank', 'Kotak Mahindra Bank',
  'Punjab National Bank', 'Federal Bank', 'South Indian Bank', 'Bajaj Finance', 'Shriram Finance', 'Co-operative Bank'];
const VILLAGE_POOL = ['Tambaram', 'Vellore', 'Madurai', 'Salem', 'Erode', 'Trichy', 'Thanjavur', 'Kumbakonam', 'Tirunelveli', 'Coimbatore',
  'Karur', 'Perambalur', 'Chidambaram', 'Pollachi', 'Nagercoil', 'Dindigul', 'Ambur', 'Arakkonam'];

const MONTH_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_SHORT = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_TA = ['ஜனவரி', 'பிப்ரவரி', 'மார்ச்', 'ஏப்ரல்', 'மே', 'ஜூன்', 'ஜூலை', 'ஆகஸ்ட்', 'செப்டம்பர்', 'அக்டோபர்', 'நவம்பர்', 'டிசம்பர்'];
const hasTamil = s => /[\u0B80-\u0BFF]/.test(s);

function makeFamily() {
  const names = sample(MEMBER_POOL, ri(2, 8));
  const banks = sample(BANK_POOL, ri(2, 6));
  const villagesAll = sample(VILLAGE_POOL, ri(0, 5));
  const members = names.map((n, i) => ({ id: 'M' + (i + 1), name: n, village: villagesAll.length && chance(0.7) ? pick(villagesAll) : '' }));
  const deposits = [];
  const nDep = ri(Math.max(6, banks.length), 18);
  for (let i = 0; i < nDep; i++) {
    const m = pick(members);
    const bank = i < banks.length ? banks[i] : pick(banks);
    const y = ri(2024, 2026), mo = ri(1, 12), da = ri(1, 28);
    deposits.push({
      id: String(i + 1), memberId: m.id, bank, depositAmount: pick([10000, 15000, 25000, 30000, 50000, 75000, 100000, 120000, 150000, 200000, 250000, 300000, 500000, 750000, 1000000]),
      interestRate: pick([5.5, 6, 6.5, 6.75, 7, 7.1, 7.25, 7.5, 7.75, 8, 8.25]), startDate: U.iso(y, mo, da), days: pick([180, 270, 365, 400, 444, 540, 730, 1095, 1825]),
      interestType: chance(0.5) ? 'Cumulative' : 'Simple', village: chance(0.2) && villagesAll.length ? pick(villagesAll) : '', status: chance(0.15) ? 'Closed' : 'Active'
    });
  }
  const data = M.normalizeData({ members, deposits });
  return data;
}
function randomToday() { return U.iso(ri(2026, 2027), ri(1, 12), ri(1, 28)); }

/* ------------------------------------------------------------------ phrasing tables (written independently of the app's rules) */
const LANGS = ['en', 'ta', 'tg'];
const T = {
  today: { en: ['today', 'due today'], ta: ['இன்று'], tg: ['indru', 'inniku', 'innaiku'] },
  this_week: { en: ['this week', 'in the coming week'], ta: ['இந்த வாரம்'], tg: ['intha vaaram', 'ithu vaaram'] },
  this_month: { en: ['this month'], ta: ['இந்த மாதம்'], tg: ['intha maasam', 'intha month'] },
  next_month: { en: ['next month'], ta: ['அடுத்த மாதம்'], tg: ['adutha maasam', 'adutha month'] },
  last_month: { en: ['last month'], ta: ['கடந்த மாதம்'], tg: ['kadantha maasam', 'last month'] },
  this_year: { en: ['this year'], ta: ['இந்த வருடம்', 'இந்த ஆண்டு'], tg: ['intha varusham', 'intha year'] },
  next_year: { en: ['next year'], ta: ['அடுத்த வருடம்', 'அடுத்த ஆண்டு'], tg: ['adutha varusham', 'adutha year'] },
  next_30_days: { en: ['in the next 30 days', 'within 30 days', 'in next 30 days'], ta: ['அடுத்த 30 நாட்களில்'], tg: ['adutha 30 naatkalil', 'next 30 days la'] },
  next_90_days: { en: ['in the next 90 days', 'within 90 days', 'in the next 3 months'], ta: ['அடுத்த 90 நாட்களில்'], tg: ['adutha 90 naatkalil', 'next 3 months la'] }
};
const STATUS_T = {
  open: { en: ['active', 'open', 'running', 'not closed'], ta: ['நடப்பில் உள்ள', 'இன்னும் முடியாத'], tg: ['running la ulla', 'active', 'close aagaadha'] },
  maturing_soon: { en: ['maturing soon', 'about to mature', 'maturing in the next 30 days'], ta: ['விரைவில் முதிர்வடையும்'], tg: ['seekiram mature aagura', 'maturing soon'] },
  matured: { en: ['already matured', 'matured'], ta: ['முதிர்ந்த'], tg: ['mature aana', 'already mature aagiduchu'] },
  closed: { en: ['closed', 'withdrawn'], ta: ['முடிந்த', 'மூடப்பட்ட'], tg: ['close aana', 'closed'] }
};
const NOUN = { en: ['deposits', 'FDs', 'fixed deposits'], ta: ['டெபாசிட்கள்', 'டெபாசிட்'], tg: ['deposits', 'deposit', 'FD'] };
const FIND_HEAD = {
  en: ['show', 'list', 'show me', 'give me', 'which are the', 'what are the', 'tell me the', 'display', 'find', 'can you list the'],
  ta: ['காட்டு', 'காட்டுங்கள்', 'சொல்லு', 'எவை'], tg: ['kaattu', 'sollu', 'kaamikkavum', 'list pannu', 'enna enna']
};
const TOTAL_Q = {
  en: ['total value of', 'what is the total of', 'total amount of', 'how much is the total of', 'sum of'],
  ta: ['மொத்த தொகை', 'மொத்தம் எவ்வளவு'], tg: ['total evlo', 'mothama evlo', 'total amount evlo']
};
const COUNT_Q = {
  en: ['how many', 'number of', 'count of', 'how many are there of'], ta: ['எத்தனை', 'எத்தனை டெபாசிட்'], tg: ['evlo', 'ethanai', 'how many']
};
const INT_Q = {
  en: ['how much interest', 'what is the interest', 'interest amount', 'interest income', 'total interest'], ta: ['எவ்வளவு வட்டி', 'வட்டி தொகை'], tg: ['evlo vaddi', 'vaddi evlo', 'interest evlo']
};

function moneyText(v, lang) {
  const opts = [];
  if (v % 100000 === 0) opts.push((v / 1e5) + ' lakh', (v / 1e5) + ' lakhs', (v / 1e5) + ' L');
  else if (v % 10000 === 0 && v > 100000) opts.push((v / 1e5) + ' lakh');
  if (v % 1000 === 0 && v < 100000) opts.push((v / 1000) + 'k', (v / 1000) + ' thousand');
  opts.push(String(v), '₹' + indian(v), 'Rs ' + indian(v));
  if (lang === 'ta' && v % 100000 === 0) opts.push((v / 1e5) + ' லட்சம்');
  return pick(opts);
}
function indian(v) {
  const s = String(Math.round(v)); if (s.length <= 3) return s;
  const last3 = s.slice(-3); let rest = s.slice(0, -3);
  rest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ','); return rest + ',' + last3;
}

/* ------------------------------------------------------------------ query specs and their wording */
function blankSpec() { return { intent: 'find', who: '', bank: '', village: '', status: 'any', type: 'any', date: 'none', period: 'any', month: 0, year: 0, min: 0, max: 0, sort: 'default', interest: 'any' }; }
function mentionName(name, lang) {
  const first = name.split(' ')[0];
  const o = [name, name.toLowerCase()]; if (first.length >= 3 && first !== name && !hasTamil(name)) o.push(first, first.toLowerCase());
  return pick(o);
}
function mentionBank(b) {
  const o = [b, b.toLowerCase()]; if (b === 'Indian Overseas Bank') o.push('IOB'); if (b === 'SBI') o.push('State Bank of India', 'sbi');
  if (b === 'Punjab National Bank') o.push('PNB'); if (b === 'Karur Vysya Bank') o.push('KVB'); if (b === 'Bank of Baroda') o.push('BOB');
  return pick(o);
}
function timeText(spec, lang) {
  if (spec.period === 'any') return '';
  if (spec.period === 'month') {
    const mo = spec.month - 1, yr = spec.year ? ' ' + spec.year : '';
    if (lang === 'ta') return pick([MONTH_TA[mo], MONTH_EN[mo]]) + yr + (chance(0.5) ? ' மாதம்' : '');
    const nm = chance(0.75) ? MONTH_EN[mo] : MONTH_SHORT[mo];
    return lang === 'tg' ? (pick([nm, nm.toLowerCase()]) + yr + (chance(0.5) ? ' la' : '')) : 'in ' + nm + yr;
  }
  if (spec.period === 'year') return lang === 'en' ? 'in ' + spec.year : spec.year + (lang === 'ta' ? ' ஆம் ஆண்டில்' : ' la');
  return pick(T[spec.period][lang]);
}
function amountText(spec, lang) {
  const out = [];
  if (spec.min && spec.max) {
    const a = moneyText(spec.min, lang), b = moneyText(spec.max, lang);
    return lang === 'en' ? pick(['between ' + a + ' and ' + b, 'from ' + a + ' to ' + b]) : lang === 'ta' ? a + ' முதல் ' + b + ' வரை' : a + ' to ' + b + ' kulla';
  }
  if (spec.min) { const a = moneyText(spec.min, lang); return lang === 'en' ? pick(['above ' + a, 'over ' + a, 'more than ' + a, 'at least ' + a]) : lang === 'ta' ? a + ' மேல்' : a + ' ku mela'; }
  if (spec.max) { const a = moneyText(spec.max, lang); return lang === 'en' ? pick(['below ' + a, 'under ' + a, 'less than ' + a, 'up to ' + a]) : lang === 'ta' ? a + ' க்கு கீழ்' : a + ' ku keezha'; }
  return '';
}
function whoText(spec, lang, nameOf) {
  if (!spec.who) return '';
  const n = mentionName(spec.who, lang);
  return lang === 'en' ? pick([n + "'s", 'of ' + n, 'for ' + n, n]) : lang === 'ta' ? n + ' உடைய' : pick([n + ' oda', n + ' name la ulla', n]);
}
function bankTextOf(spec, lang) {
  if (!spec.bank) return '';
  const b = mentionBank(spec.bank);
  return lang === 'en' ? pick(['in ' + b, 'at ' + b, b, 'with ' + b]) : lang === 'ta' ? b + ' இல்' : pick([b + ' la', b + ' bank la', b]);
}
function villageTextOf(spec, lang) {
  if (!spec.village) return '';
  const v = chance(0.8) ? spec.village : spec.village.toLowerCase();
  return lang === 'en' ? pick(['from ' + v, 'in ' + v, 'of ' + v + ' village', v]) : lang === 'ta' ? v + ' இல்' : v + ' la';
}
function statusTextOf(spec, lang) { return spec.status !== 'any' ? pick(STATUS_T[spec.status][lang]) : ''; }
function typeTextOf(spec, lang) { return spec.type !== 'any' ? pick([spec.type, spec.type + ' interest', spec.type + ' type']) : ''; }
function sortTextOf(spec, lang) {
  const m = {
    maturity: { en: ['soonest first', 'in order of maturity'], ta: ['முதிர்வு வரிசையில்'], tg: ['maturity order la'] },
    amount: { en: ['largest first', 'biggest first', 'by amount'], ta: ['பெரிய தொகை முதலில்'], tg: ['periya amount first'] },
    amount_low: { en: ['smallest first'], ta: ['சிறிய தொகை முதலில்'], tg: ['chinna amount first'] },
    rate: { en: ['highest rate first', 'by interest rate'], ta: ['அதிக வட்டி விகிதம் முதலில்'], tg: ['adhiga rate first'] },
    rate_low: { en: ['lowest rate first'], ta: ['குறைந்த வட்டி விகிதம் முதலில்'], tg: ['kuraivaana rate first'] }
  };
  return spec.sort !== 'default' && m[spec.sort] ? pick(m[spec.sort][lang]) : '';
}
function join(parts) { return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim(); }
function dress(text, lang) {
  let t = text;
  if (chance(0.25)) t = t.toLowerCase();
  if (chance(0.5)) t += pick(lang === 'en' ? ['?', '', ' please', '.'] : ['?', '', '?', ' pls']);
  return t;
}

function wording(spec, lang) {
  const noun = pick(NOUN[lang]);
  const filt = join([statusTextOf(spec, lang), typeTextOf(spec, lang)]);
  const mid = join([whoText(spec, lang), bankTextOf(spec, lang), villageTextOf(spec, lang)]);
  const tm = timeText(spec, lang);
  const amt = amountText(spec, lang);
  const matVerb = { en: ['maturing', 'that mature', 'with maturity'], ta: ['முதிர்வடையும்'], tg: ['mature aagum', 'maturity aagura'] }[lang];
  const startVerb = { en: ['started', 'made', 'opened'], ta: ['தொடங்கிய'], tg: ['start pannina', 'podapatta'] }[lang];
  const dateWords = spec.date === 'maturity' && tm ? pick(matVerb) : spec.date === 'start' && tm ? pick(startVerb) : '';
  const sortT = sortTextOf(spec, lang);

  switch (spec.intent) {
    case 'find': {
      const body = lang === 'en'
        ? join([filt, noun, mid, amt, dateWords, tm, sortT])
        : join([mid, filt, noun, amt, tm, dateWords, sortT]);
      const head = pick(FIND_HEAD[lang]);
      return lang === 'en' || (lang === 'tg' && chance(0.5)) ? join([head, body]) : join([body, head]);
    }
    case 'total': {
      const q = pick(TOTAL_Q[lang]);
      const core = lang === 'en' ? join([q, filt, noun, mid, amt, dateWords, tm]) : join([mid, filt, noun, amt, tm, dateWords, q]);
      return core;
    }
    case 'count': {
      const q = pick(COUNT_Q[lang]);
      return lang === 'en' ? join([q, filt, noun, 'are there', mid, amt, dateWords, tm].filter((x, i) => !(i === 2 && chance(0.5))))
        : join([mid, filt, noun, amt, tm, dateWords, q]);
    }
    case 'interest': {
      const q = pick(INT_Q[lang]);
      const st = { pending: { en: ['will I get', 'is coming', 'is pending', 'is due'], ta: ['வரும்', 'வர வேண்டிய'], tg: ['varum', 'baaki'] },
        received: { en: ['did I receive', 'has been received', 'was received', 'came'], ta: ['வந்தது', 'பெற்றது'], tg: ['vandhuchu', 'vandhathu'] },
        overdue: { en: ['is overdue', 'is late', 'is not received yet and overdue'], ta: ['தாமதமான', 'நிலுவையில் உள்ள'], tg: ['overdue', 'late aana'] }, any: { en: [''], ta: [''], tg: [''] } }[spec.interest][lang];
      const s = pick(st);
      return lang === 'en' ? join([q, s, mid, bankTextOf(spec, lang) ? '' : '', tm]) : join([mid, tm, q, s]);
    }
    case 'top': {
      const dir = { rate: { en: ['highest interest rate', 'best rate'], ta: ['அதிக வட்டி விகிதம்'], tg: ['adhiga interest rate', 'highest rate'] },
        rate_low: { en: ['lowest interest rate', 'lowest rate'], ta: ['குறைந்த வட்டி விகிதம்'], tg: ['kuraivaana rate', 'lowest rate'] },
        amount: { en: ['highest amount', 'biggest', 'largest'], ta: ['அதிக தொகை'], tg: ['periya amount', 'highest amount'] },
        amount_low: { en: ['lowest amount', 'smallest'], ta: ['குறைந்த தொகை'], tg: ['chinna amount', 'lowest amount'] } }[spec.sort][lang];
      return lang === 'en' ? join([pick(['which is the', 'show the', 'what is the']), pick(dir), noun.replace(/s$/, ''), mid]) : join([mid, pick(dir), noun.replace(/s$/, ''), pick(FIND_HEAD[lang])]);
    }
    case 'summary': return pick({ en: ['give me a summary', 'overall summary', 'overview of all deposits', 'how are my deposits doing', 'summary of everything'], ta: ['மொத்த சுருக்கம் சொல்லு', 'எல்லா டெபாசிட் சுருக்கம்'], tg: ['summary sollu', 'overall summary kaattu', 'ellam summary'] }[lang]);
    case 'add': {
      const w = spec.who ? mentionName(spec.who, lang) : '';
      return lang === 'en' ? join([pick(['add a new deposit', 'I want to add a deposit', 'create new FD', 'add deposit']), w ? 'for ' + w : ''])
        : lang === 'ta' ? join([w, pick(['புதிய டெபாசிட் சேர்', 'புதிய டெபாசிட் சேர்க்க வேண்டும்'])]) : join([w, pick(['new deposit add pannu', 'puthusa deposit add pannanum', 'FD add pannu'])]);
    }
    case 'help': return pick({ en: ['help', 'what can you do', 'how do I use this', 'what can I ask you'], ta: ['உதவி', 'நீ என்ன செய்வாய்'], tg: ['help pannu', 'nee enna panna mudiyum', 'enna ketkalam'] }[lang]);
    default: return pick({ en: ['what is the weather today', 'tell me a joke', 'who is the prime minister', 'what is 25 times 4', 'write a poem about rain', 'who won the match yesterday', 'how do I cook rice', 'what is the capital of France', 'sing a song'],
      ta: ['இன்று வானிலை எப்படி', 'ஒரு நகைச்சுவை சொல்லு', 'பிரதமர் யார்', 'சமையல் எப்படி செய்வது'], tg: ['weather enna today', 'oru joke sollu', 'prime minister yaaru', 'saadham eppadi samaikanum', 'cricket score enna'] }[lang]);
  }
}

/* ------------------------------------------------------------------ choosing a spec */
function randomSpec(data) {
  const s = blankSpec();
  const members = data.members.map(m => m.name).filter(Boolean);
  const banks = M.banks(data), villages = M.villages(data);
  const r = rnd();
  s.intent = r < 0.40 ? 'find' : r < 0.55 ? 'total' : r < 0.67 ? 'count' : r < 0.79 ? 'interest' : r < 0.86 ? 'top' : r < 0.90 ? 'summary' : r < 0.93 ? 'add' : r < 0.95 ? 'help' : 'unknown';
  const filters = s.intent === 'find' || s.intent === 'total' || s.intent === 'count';
  if (s.intent === 'unknown' || s.intent === 'help' || s.intent === 'summary') return s;
  if (s.intent === 'add') { if (chance(0.5)) s.who = pick(members); return s; }
  if (chance(0.4)) s.who = pick(members);
  if (chance(0.3) && banks.length) s.bank = pick(banks);
  if (chance(0.12) && villages.length) s.village = pick(villages);
  if (s.intent === 'top') {
    s.sort = pick(['rate', 'rate_low', 'amount', 'amount_low']); s.status = 'open'; return s;
  }
  if (s.intent === 'interest') {
    s.interest = pick(['pending', 'pending', 'received', 'overdue', 'any']); s.date = 'income';
    if (s.interest !== 'overdue' && chance(0.7)) setTime(s, 'income');
    if (s.interest === 'overdue') { s.bank = chance(0.2) ? s.bank : ''; }
    return s;
  }
  // find / total / count
  if (chance(0.35)) s.status = pick(['open', 'maturing_soon', 'matured', 'closed', 'closed', 'open']);
  if (chance(0.15)) s.type = pick(['simple', 'cumulative']);
  if (chance(0.15)) { const v = pick([25000, 50000, 100000, 200000, 300000, 500000, 1000000]); const k = rnd(); if (k < 0.45) s.min = v; else if (k < 0.8) s.max = v; else { s.min = v; s.max = v * pick([2, 3, 5]); } }
  const dateKind = chance(0.75) ? 'maturity' : 'start';
  if (s.status === 'maturing_soon' || s.status === 'matured' || s.status === 'closed') { if (chance(0.7)) {} else setTime(s, dateKind); }
  else if (chance(0.6)) setTime(s, dateKind);
  if (s.intent === 'find') {
    if (s.date === 'maturity' && s.period !== 'any') s.sort = 'maturity';
    else if (chance(0.12)) s.sort = pick(['amount', 'amount_low', 'rate', 'rate_low', 'maturity']);
  }
  return s;
}
function setTime(s, kind) {
  s.date = kind;
  const p = pick(['today', 'this_week', 'this_month', 'next_month', 'last_month', 'this_year', 'next_year', 'next_30_days', 'next_90_days', 'month', 'month', 'month', 'year']);
  s.period = p;
  if (p === 'month') { s.month = ri(1, 12); if (chance(0.25)) s.year = ri(2025, 2028); }
  if (p === 'year') s.year = ri(2025, 2029);
  if (kind === 'start' && (p === 'next_month' || p === 'next_year' || p === 'next_30_days' || p === 'next_90_days' || p === 'today' || p === 'this_week')) { s.period = pick(['last_month', 'this_year', 'month']); if (s.period === 'month') s.month = ri(1, 12); }
}
function specToJson(s) {
  const o = { intent: s.intent, who: s.who, bank: s.bank, village: s.village, status: s.status, type: s.type, date: s.date, period: s.period, month: s.month, year: s.year, min: s.min, max: s.max, sort: s.sort, interest: s.interest };
  return JSON.stringify(o);
}
/** Same meaning as the app gives it: the app fills the date kind when a time is named. */
function sane(s, data) {
  const q = AI.fromModelQuery(JSON.parse(specToJson(s)), data);
  if (!q) return false;
  return q.intent === s.intent && (q.memberName || '') === s.who && q.bank === s.bank && q.village === s.village && q.status === s.status && q.type === s.type &&
    q.date === s.date && q.period === s.period && q.month === s.month && q.year === s.year && q.min === s.min && q.max === s.max && q.sort === s.sort && q.interest === s.interest;
}

/* ------------------------------------------------------------------ follow-ups ("and Appa?") */
function followUp(prevSpec, data, lang) {
  if (['find', 'total', 'count', 'interest', 'top'].indexOf(prevSpec.intent) < 0) return null;
  const s = JSON.parse(JSON.stringify(prevSpec));
  const members = data.members.map(m => m.name), banks = M.banks(data);
  const k = pick(['who', 'bank', 'month']);
  let txt;
  if (k === 'who' && members.length > 1) {
    const cand = members.filter(m => m !== s.who); s.who = pick(cand); const n = mentionName(s.who, lang);
    txt = lang === 'en' ? pick(['and ' + n + '?', 'what about ' + n + '?', n + '?', 'only ' + n]) : lang === 'ta' ? pick(['அப்போ ' + n + '?', n + ' மட்டும்?']) : pick(['apo ' + n + '?', n + ' mattum?', 'and ' + n + '?']);
  } else if (k === 'bank' && banks.length > 1) {
    const cand = banks.filter(b => b !== s.bank); s.bank = pick(cand); const b = mentionBank(s.bank);
    txt = lang === 'en' ? pick(['and ' + b + '?', 'what about ' + b + '?', b + '?', 'only ' + b]) : lang === 'ta' ? pick(['அப்போ ' + b + '?', b + ' மட்டும்?']) : pick(['apo ' + b + '?', b + ' mattum?', 'and ' + b + '?']);
  } else if (prevSpec.intent !== 'top' && !(prevSpec.date === 'none' && prevSpec.intent !== 'find' && prevSpec.intent !== 'total' && prevSpec.intent !== 'count')) {
    const mo = ri(1, 12);
    if (s.date === 'none') s.date = prevSpec.intent === 'interest' ? 'income' : 'maturity';
    s.period = 'month'; s.month = mo; s.year = 0;
    if (s.date === 'maturity' && s.intent === 'find') s.sort = 'maturity';
    txt = lang === 'en' ? pick(['and ' + MONTH_EN[mo - 1] + '?', 'what about ' + MONTH_EN[mo - 1] + '?', MONTH_EN[mo - 1] + '?']) : lang === 'ta' ? 'அப்போ ' + MONTH_TA[mo - 1] + '?' : pick(['apo ' + MONTH_EN[mo - 1].toLowerCase() + '?', MONTH_EN[mo - 1].toLowerCase() + ' la?']);
  } else return null;
  return { spec: s, text: txt };
}

/* ------------------------------------------------------------------ job 1: questions */
function queryExample(data, today, kind) {
  const lang = pick(LANGS);
  const spec = randomSpec(data);
  let text, prevText = '', target = spec;
  if (kind === 'follow') {
    const base = randomSpec(data);
    if (!sane(base, data)) return null;
    prevText = dress(wording(base, lang), lang);
    const f = followUp(base, data, lang);
    if (!f) return null;
    target = f.spec; text = f.text;
  } else {
    text = dress(wording(spec, lang), lang);
  }
  if (!sane(target, data)) return null;
  if (!text || text.length < 2) return null;
  return {
    task: 'query', lang,
    messages: [{ role: 'system', content: AI.queryPrompt(data, today) },
      { role: 'user', content: (prevText ? 'Previous question: ' + prevText + '\n' : '') + 'Q: ' + text },
      { role: 'assistant', content: specToJson(target) }]
  };
}

/* ------------------------------------------------------------------ job 2: reading a deposit */
function fmtDate(iso, style) {
  const p = U.parseISO(iso);
  const dd = String(p.d), mm = String(p.m), d2 = dd.padStart(2, '0'), m2 = mm.padStart(2, '0');
  switch (style) {
    case 0: return dd + ' ' + MONTH_EN[p.m - 1] + ' ' + p.y;
    case 1: return d2 + '/' + m2 + '/' + p.y;
    case 2: return d2 + '-' + m2 + '-' + p.y;
    case 3: return MONTH_EN[p.m - 1] + ' ' + dd + ', ' + p.y;
    case 4: return iso;
    default: return dd + ' ' + MONTH_SHORT[p.m - 1] + ' ' + p.y;
  }
}
function randomDeposit(data) {
  const members = data.members.map(m => m.name);
  const known = chance(0.8);
  const member = known ? pick(members) : pick(['Kumar', 'Selva', 'Pushpa', 'Mohan', 'Rukmani', 'Baskar']);
  const startIso = U.iso(ri(2023, 2027), ri(1, 12), ri(1, 28));
  const termKind = pick(['months', 'years', 'days', 'maturity', 'maturity', 'none']);
  const d = { known, member, memberText: known ? mentionName(member, 'en') : member, bank: chance(0.9) ? pick(BANK_POOL) : '', deposit_no: chance(0.3) ? pick(['FD', 'TD', '']) + ri(1000000, 99999999) : '',
    amount: pick([10000, 25000, 40000, 50000, 75000, 100000, 125000, 150000, 200000, 250000, 350000, 500000, 1000000]), rate: pick([5.5, 6.25, 6.5, 6.75, 7, 7.1, 7.25, 7.4, 7.5, 7.8, 8, 8.1]),
    start: chance(0.9) ? startIso : '', days: 0, months: 0, maturity: '', type: chance(0.45) ? pick(['simple', 'cumulative']) : '', interest: 0, village: chance(0.12) ? pick(VILLAGE_POOL) : '', remarks: '', termKind };
  if (!d.start) d.termKind = 'none';
  if (d.termKind === 'months') d.months = pick([3, 6, 9, 12, 15, 18, 24, 36, 60]);
  if (d.termKind === 'years') { const y = pick([1, 2, 3, 5]); d.months = y * 12; d.years = y; }
  if (d.termKind === 'days') d.days = pick([91, 180, 270, 365, 400, 444, 555, 700, 730]);
  if (d.termKind === 'maturity') { const p = U.parseISO(startIso); d.maturity = U.iso(p.y + ri(1, 3), Math.min(12, Math.max(1, p.m + ri(-1, 1))), Math.min(28, p.d)); if (d.maturity <= d.start) d.maturity = U.iso(p.y + 2, p.m, Math.min(28, p.d)); }
  if (chance(0.15)) d.interest = Math.round(d.amount * d.rate / 100 * pick([1, 2]) / 100) * 100;
  if (chance(0.1)) d.remarks = pick(['auto renewal', 'joint with spouse', 'nominee: son', 'senior citizen rate']);
  return d;
}
function termText(d, lang) {
  if (d.termKind === 'months') return lang === 'ta' ? d.months + ' மாதங்கள்' : d.months + ' months';
  if (d.termKind === 'years') return lang === 'ta' ? d.years + ' ஆண்டுகள்' : d.years + (d.years === 1 ? ' year' : ' years');
  if (d.termKind === 'days') return lang === 'ta' ? d.days + ' நாட்கள்' : d.days + ' days';
  return '';
}
function depositText(d, lang) {
  const ds = pick([0, 1, 2, 3, 4, 5]);
  const amt = moneyText(d.amount, lang);
  const startT = d.start ? fmtDate(d.start, ds) : '', matT = d.maturity ? fmtDate(d.maturity, ds) : '';
  const rateT = pick([d.rate + '%', d.rate + ' percent', d.rate + ' % p.a.']);
  const typeT = d.type ? pick([d.type, d.type + ' interest']) : '';
  const bank = d.bank ? mentionBank(d.bank) : '';
  let parts;
  if (lang === 'en') {
    parts = [d.memberText, amt, bank && 'in ' + bank, 'at ' + rateT, termText(d, 'en') && 'for ' + termText(d, 'en'), startT && 'from ' + startT, matT && 'maturing on ' + matT, typeT, d.interest && 'interest ' + indian(d.interest), d.deposit_no && 'FD no ' + d.deposit_no, d.village && d.village, d.remarks];
  } else if (lang === 'ta') {
    parts = [d.memberText, bank && bank + ' இல்', amt + ' டெபாசிட்', rateT + ' வட்டி', termText(d, 'ta') && termText(d, 'ta') + 'க்கு', startT && startT + ' அன்று', matT && 'முதிர்வு ' + matT, typeT, d.interest && 'வட்டி தொகை ' + indian(d.interest), d.deposit_no && 'எண் ' + d.deposit_no, d.village, d.remarks];
  } else {
    parts = [d.memberText, bank && bank + ' la', amt + ' FD', rateT, termText(d, 'en') && termText(d, 'en') + ' ku', startT && startT + ' la start', matT && 'maturity ' + matT, typeT, d.interest && 'interest ' + indian(d.interest), d.deposit_no && 'no ' + d.deposit_no, d.village, d.remarks];
  }
  return parts.filter(Boolean).join(pick([', ', ' ', ' - ', '; ']));
}
function receiptText(d) {
  const ds = pick([1, 2, 0, 4]);
  const L = [];
  const bankName = d.bank || 'Bank';
  L.push(pick([bankName.toUpperCase(), bankName]), pick(['FIXED DEPOSIT RECEIPT', 'TERM DEPOSIT ADVICE', 'FD CERTIFICATE', 'Deposit Receipt']));
  if (d.village && chance(0.5)) L.push('Branch: ' + d.village);
  L.push(pick(['Depositor', 'Name of Depositor', 'Customer Name', 'Name']) + ': ' + (chance(0.5) && d.known ? d.memberText.toUpperCase() : d.memberText));
  if (d.deposit_no) L.push(pick(['Deposit No', 'FD No', 'Receipt No', 'Account No']) + ': ' + d.deposit_no);
  L.push(pick(['Deposit Amount', 'Principal Amount', 'Amount']) + ': ' + pick(['Rs. ', '₹', 'INR ']) + indian(d.amount) + pick(['', '.00']));
  L.push(pick(['Rate of Interest', 'Interest Rate', 'ROI']) + ': ' + d.rate + pick(['%', ' % p.a.', '% per annum']));
  if (d.start) L.push(pick(['Date of Deposit', 'Deposit Date', 'Start Date', 'Value Date']) + ': ' + fmtDate(d.start, ds));
  if (d.termKind === 'months' || d.termKind === 'years') L.push(pick(['Period', 'Tenure', 'Term']) + ': ' + d.months + ' Months');
  if (d.termKind === 'days') L.push(pick(['Period', 'Tenure', 'Term']) + ': ' + d.days + ' Days');
  if (d.maturity) L.push(pick(['Maturity Date', 'Date of Maturity', 'Due Date']) + ': ' + fmtDate(d.maturity, ds));
  if (d.type) L.push(pick(['Interest Payment', 'Scheme', 'Type']) + ': ' + (d.type === 'cumulative' ? pick(['Cumulative', 'Reinvestment', 'Cumulative Interest']) : pick(['Simple', 'Quarterly Payout', 'Monthly Payout'])));
  if (d.interest) L.push(pick(['Interest Amount', 'Total Interest']) + ': Rs. ' + indian(d.interest));
  if (d.remarks) L.push('Remarks: ' + d.remarks);
  if (chance(0.5)) L.push(pick(['Authorised Signatory', 'This is a computer generated receipt', 'Thank you for banking with us']));
  let s = L.join('\n');
  if (chance(0.25)) s = s.replace(/o/g, (m) => chance(0.04) ? '0' : m).replace(/ +/g, ' ');
  return s;
}
function extractTarget(d) {
  const o = { member: d.member, bank: d.bank, deposit_no: d.deposit_no, amount: d.amount, rate: d.rate, start: d.start, days: d.days, months: d.months, maturity: d.maturity,
    type: d.type, interest: d.interest, village: d.village, remarks: d.remarks };
  return JSON.stringify(o);
}
function extractExample(data, today) {
  const d = randomDeposit(data);
  const receipt = chance(0.35);
  const lang = receipt ? 'en' : pick(LANGS);
  const text = receipt ? receiptText(d) : depositText(d, lang);
  if (!/^\s*\{/.test(extractTarget(d))) return null;
  return { task: 'extract', lang: receipt ? 'receipt' : lang, messages: [{ role: 'system', content: AI.extractPrompt(data, today) }, { role: 'user', content: text }, { role: 'assistant', content: extractTarget(d) }] };
}

/* ------------------------------------------------------------------ job 3: wording an answer from the facts */
function answerExample(data, today) {
  const lang = pick(['en', 'en', 'ta', 'tg']);
  const spec = randomSpec(data);
  if (['find', 'total', 'count', 'interest', 'top'].indexOf(spec.intent) < 0 || !sane(spec, data)) return null;
  const text = dress(wording(spec, lang), lang);
  const q = AI.fromModelQuery(JSON.parse(specToJson(spec)), data);
  const res = AI.runQuery(data, AI.cleanQuery(q, data), today);
  const facts = AI.factsText(res, data, today);
  const tmpl = AI.answerText(res, data, today, AI.detectLang(text));
  if (!tmpl || tmpl.length > 500) return null;
  return { task: 'answer', lang, messages: [{ role: 'system', content: AI.answerPrompt(AI.detectLang(text)) },
    { role: 'user', content: 'Question: ' + text + '\nFacts:\n' + facts }, { role: 'assistant', content: tmpl }] };
}

/* ------------------------------------------------------------------ run */
function build(nQuery, nFollow, nExtract, nAnswer, seed) {
  R = rng(seed);
  const rows = [];
  const tally = { query: 0, follow: 0, extract: 0, answer: 0, rejected: 0 };
  function fill(n, label, make) {
    let made = 0, tries = 0;
    while (made < n && tries < n * 30) {
      tries++;
      if (made % 40 === 0 || !fill.fam) { fill.fam = makeFamily(); M.syncSchedule(fill.fam, { today: randomToday() }); fill.today = randomToday(); }
      let row = null;
      try { row = make(fill.fam, fill.today); } catch (e) { row = null; }
      if (row) { row.kind = label; rows.push(row); made++; tally[label]++; } else tally.rejected++;
    }
  }
  fill(nQuery, 'query', (d, t) => queryExample(d, t, 'plain'));
  fill(nFollow, 'follow', (d, t) => queryExample(d, t, 'follow'));
  fill(nExtract, 'extract', (d, t) => extractExample(d, t));
  fill(nAnswer, 'answer', (d, t) => answerExample(d, t));
  return { rows: shuffle(rows), tally };
}
function write(name, rows) { fs.writeFileSync(path.join(OUT, name), rows.map(r => JSON.stringify(r)).join('\n') + '\n'); }

const train = build(4200, 600, 1400, 400, SEED);
const evalSet = build(300, 60, 120, 40, SEED + 7919);
write('train.jsonl', train.rows);
write('eval.jsonl', evalSet.rows);

/* hand-written real-life questions, on one fixed family, that no template made */
const fam = M.normalizeData({
  members: [{ id: 'M1', name: 'Amma', village: 'Tambaram' }, { id: 'M2', name: 'Appa', village: 'Vellore' }, { id: 'M3', name: 'Ravi Kumar', village: '' }, { id: 'M4', name: 'Priya', village: 'Madurai' }],
  deposits: [
    { id: '1', memberId: 'M1', bank: 'SBI', depositAmount: 100000, interestRate: 7.1, startDate: '2026-01-05', days: 365 },
    { id: '2', memberId: 'M2', bank: 'Indian Bank', depositAmount: 250000, interestRate: 7.25, startDate: '2025-03-10', days: 730, interestType: 'Cumulative' },
    { id: '3', memberId: 'M3', bank: 'Canara Bank', depositAmount: 50000, interestRate: 6.75, startDate: '2026-06-20', days: 400 },
    { id: '4', memberId: 'M4', bank: 'Post Office', depositAmount: 150000, interestRate: 7.5, startDate: '2024-11-15', days: 1825 }
  ]
});
const HT = '2026-12-18';
const hw = [
  ['Appa oda deposit ellam kaattu', { who: 'Appa' }],
  ['how much money does Amma have in fixed deposits', { intent: 'total', who: 'Amma' }],
  ['next month enna enna deposit mature aagudhu', { date: 'maturity', period: 'next_month', sort: 'maturity' }],
  ['which FD gives me the best interest', { intent: 'top', status: 'open', sort: 'rate' }],
  ['Priya ku evlo vaddi varum adutha maasam', { intent: 'interest', who: 'Priya', date: 'income', period: 'next_month', interest: 'pending' }],
  ['இந்த வருடம் முடியும் டெபாசிட்கள்', { date: 'maturity', period: 'this_year', sort: 'maturity' }],
  ['kya SBI me kitna hai', { intent: 'total', bank: 'SBI' }],
  ['any interest I forgot to collect?', { intent: 'interest', date: 'income', interest: 'overdue' }],
  ['how many deposits does Ravi have', { intent: 'count', who: 'Ravi Kumar' }],
  ['deposits above 2 lakh', { min: 200000 }],
  ['ellam summary sollu', { intent: 'summary' }],
  ['Canara Bank deposit eppo mudiyum', { bank: 'Canara Bank', date: 'maturity', sort: 'maturity' }],
  ['what is the weather like', { intent: 'unknown' }],
  ['அம்மா பேர்ல எவ்வளவு டெபாசிட் இருக்கு', { intent: 'total', who: 'Amma' }],
  ['smallest deposit we have', { intent: 'top', status: 'open', sort: 'amount_low' }],
  ['cumulative deposits only', { type: 'cumulative' }],
  ['deposits that started in 2025', { date: 'start', period: 'year', year: 2025 }],
  ['I want to put 1 lakh for Priya', { intent: 'add', who: 'Priya' }],
  ['interest received this year', { intent: 'interest', date: 'income', period: 'this_year', interest: 'received' }],
  ['Madurai deposits', { village: 'Madurai' }]
].map(([text, over]) => {
  const s = Object.assign(blankSpec(), over);
  if (s.period !== 'any' && s.date === 'none') s.date = s.intent === 'interest' ? 'income' : 'maturity';
  return { task: 'query', kind: 'handwritten', lang: AI.detectLang(text) === 'ta' ? 'ta' : 'mix',
    messages: [{ role: 'system', content: AI.queryPrompt(fam, HT) }, { role: 'user', content: 'Q: ' + text }, { role: 'assistant', content: specToJson(s) }] };
});
write('handwritten.jsonl', hw);

const stats = { seed: SEED, train: train.tally, eval: evalSet.tally, handwritten: hw.length };
fs.writeFileSync(path.join(OUT, 'stats.json'), JSON.stringify(stats, null, 2));
console.log(JSON.stringify(stats));
