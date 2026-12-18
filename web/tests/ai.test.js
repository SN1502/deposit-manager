// Tests for the AI layer's own logic (no model needed): understanding questions in English, Tamil and
// Tanglish, answering them from the family's workbook, the checks on the model's sentences, reading
// deposits from typed text and receipt text, the model grammars, and the insights.
// Run: PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers node tests/ai.test.js
const { chromium } = require('/opt/node22/lib/node_modules/playwright');
const path = require('path');
const fs = require('fs');

const SRC = path.join(__dirname, '..', 'src', 'js');
const FIXTURE = fs.readFileSync(path.join(__dirname, 'fixtures', 'family-16-columns.xlsx')).toString('base64');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('pageerror', e => console.error('PAGE ERROR', e));
  await page.setContent('<!doctype html><html><body></body></html>');
  for (const f of ['vendor-jszip.min.js', 'core.js', 'xlsx.js', 'data.js', 'ai.js']) await page.addScriptTag({ path: path.join(SRC, f) });

  const result = await page.evaluate(async (fixtureB64) => {
    const U = DM.util, M = DM.model, AI = DM.ai, fails = [], passes = [];
    const eq = (a, b, msg) => { const A = JSON.stringify(a), B = JSON.stringify(b); if (A !== B) fails.push(msg + '\n   got ' + A + '\n   exp ' + B); else passes.push(msg); };
    const ok = (c, msg) => { if (!c) fails.push(msg); else passes.push(msg); };
    const today = '2026-09-26';

    const book = await DM.xlsx.read(U.base64ToBytes(fixtureB64));
    const data = M.prepareImport(book, today).data;
    M.syncSchedule(data, { today: today });
    const ids = res => res.deposits.map(d => d.id);
    const ask = (text, prev) => {
      const p = AI.parseQuestion(text, data, today, prev);
      const res = AI.runQuery(data, p.q, today);
      return { p, res, q: res.q, text: AI.answerText(res, data, today, p.lang) };
    };

    /* ---------- understanding questions (rules, no model) */
    let a = ask('Which deposits mature in October?');
    eq([a.q.intent, a.q.date, a.q.period, a.q.month], ['find', 'maturity', 'month', 10], 'October maturity question understood');
    eq(a.res.range, { from: '2026-10-01', to: '2026-10-31', period: 'month' }, 'October means this October');
    eq(ids(a.res), ['7', '9', '19'], 'three deposits mature in October, soonest first');
    ok(/3 deposits maturing in October 2026, totalling ₹3,40,000\. The first is S\.No 7/.test(a.text), 'English answer: ' + a.text);
    ok(a.p.confidence >= 0.7, 'rules are confident about it');

    a = ask('What matures next month?');
    eq(ids(a.res), ['7', '9', '19'], 'next month = October');

    a = ask('SBI total');
    eq([a.q.intent, a.q.bank, a.res.principal], ['total', 'SBI', 300000], 'SBI total is ₹3,00,000');
    ok(/The total is ₹3,00,000 across 4 deposits at SBI/.test(a.text), 'total answer: ' + a.text);

    a = ask('State Bank of India deposits');
    eq(a.q.bank, 'SBI', '"State Bank of India" finds the book\'s "SBI"');

    a = ask('How many closed deposits?');
    eq([a.q.intent, a.q.status, a.res.count], ['count', 'closed', 2], 'two closed deposits');
    ok(/There are 2 closed deposits\./.test(a.text), 'count answer: ' + a.text);

    a = ask('Lakshmi total evlo');
    eq([a.q.intent, a.q.memberName, a.res.principal], ['total', 'Lakshmi', 30000], 'Tanglish: Lakshmi (not Meena Lakshmi) total');

    a = ask('Meena Lakshmi deposits');
    eq(a.q.memberName, 'Meena Lakshmi', 'full name wins over the shorter one');

    a = ask('அடுத்த மாதம் எந்த டெபாசிட் முதிர்வடையும்?');
    eq([a.p.lang, a.q.period, a.q.date, a.res.count], ['ta', 'next_month', 'maturity', 3], 'Tamil question understood');
    ok(/அடுத்த மாதம் முதிர்வடையும் 3 டெபாசிட்கள், மொத்தம் ₹3,40,000/.test(a.text), 'Tamil answer: ' + a.text);

    a = ask('மார்ச் மாதம் முதிர்வடையும் டெபாசிட்');
    eq([a.q.month, ids(a.res)], [3, ['3', '13']], 'Tamil month name → March 2027');

    a = ask('deposits started in March');
    eq([a.q.date, ids(a.res)], ['start', ['3', '13']], 'started in March → March 2026 (the most recent)');

    a = ask('highest interest rate');
    eq([a.q.intent, a.res.sort, a.res.deposits[0].id], ['top', 'rate', '4'], 'highest rate is S.No 4 (7.25%, first of the ties)');
    ok(/The highest rate is S\.No 4: Meena Lakshmi, HDFC Bank, ₹60,000 at 7\.25%/.test(a.text), 'top answer: ' + a.text);

    a = ask('smallest deposit');
    eq([a.res.sort, a.res.deposits[0].id], ['amount_low', '16'], 'smallest open deposit is S.No 16');

    a = ask('deposits above 1 lakh');
    eq([a.q.min, ids(a.res).sort()], [100000, ['15', '19', '3', '7', '10'].sort()], 'above 1 lakh');

    a = ask('Tambaram deposits');
    eq(ids(a.res), ['10', '16', '2'], 'village from deposit or member');

    a = ask('maturing soon');
    eq(ids(a.res).sort(), ['19', '7', '9'], 'maturing soon');

    a = ask('interest coming in the next 3 months');
    const exp = data.payments.filter(p => p.status !== 'Received' && p.dueDate >= today && p.dueDate <= U.addDays(today, 90)).reduce((s, p) => s + p.expectedAmount, 0);
    eq([a.q.intent, a.q.interest, a.res.interest], ['interest', 'pending', U.round2(exp)], 'interest to come in 90 days');

    const prev = ask('SBI total').q;
    a = ask('and Canara Bank?', prev);
    eq([a.q.intent, a.q.bank, a.res.principal], ['total', 'Canara Bank', 390000], 'follow-up keeps the question, swaps the bank');

    a = ask('what is the weather today', prev);
    ok(a.p.confidence < 0.5, 'an unrelated question is not taken as a follow-up');
    a = ask('what about next month?', ask('interest coming this month').q);
    eq([a.q.intent, a.q.period], ['interest', 'next_month'], 'follow-up with only a time word keeps the question');

    eq(ask('help').q.intent, 'help', 'help');
    eq(ask('I want to add a new deposit').q.intent, 'add', 'add');
    ok(ask('what is the weather like').p.confidence < 0.7, 'unrelated question: rules are not confident (the model or a fallback takes over)');
    eq(ask('you may show all deposits').q.month, 0, '"may" alone is not the month');
    eq(ask('deposits maturing in may 2027').q.month, 5, '"in may 2027" is the month');

    a = ask('summary');
    ok(a.q.intent === 'summary' && /open deposits worth/.test(a.text), 'summary: ' + a.text);

    /* ---------- the model's JSON → query */
    let mq = AI.fromModelQuery('{"intent":"total","who":"Lakshmi","bank":"","village":"","status":"any","type":"any","date":"none","period":"any","month":0,"year":0,"min":0,"max":0,"sort":"default","interest":"any"}', data);
    eq([mq.intent, mq.memberName, mq.memberId !== ''], ['total', 'Lakshmi', true], 'model JSON maps to the member id');
    mq = AI.fromModelQuery('{"intent":"find","who":"Nobody","bank":"Unknown","village":"","status":"bogus","type":"any","date":"maturity","period":"month","month":13,"year":0,"min":0,"max":0,"sort":"x","interest":"any"}', data);
    eq([mq.memberId, mq.bank, mq.status, mq.period, mq.month, mq.sort], ['', '', 'any', 'any', 0, 'default'], 'invalid values are cleaned');
    eq(AI.fromModelQuery('not json', data), null, 'broken JSON is ignored');

    const g = AI.queryGrammar(data);
    ok(/^root ::= "\{" "\\"intent\\":" intent/.test(g) && g.includes('"\\"Arun Kumar\\""') && g.includes('"\\"Canara Bank\\""'), 'query grammar lists the family\'s names');
    ok(AI.extractGrammar(data).startsWith('root ::= "{" "\\"member\\":" str'), 'extraction grammar');
    ok(AI.queryPrompt(data, today).includes('Family members: Arun Kumar, Priya Devi'), 'query prompt has the names');

    /* ---------- checking the model's sentence */
    const res = ask('Which deposits mature in October?').res;
    const facts = AI.factsText(res, data, today);
    ok(facts.includes('S.No 7 · Vijay Anand · SBI · ₹1,50,000 at 7.1% · matures 12 Oct 2026'), 'facts list the deposits');
    ok(AI.acceptableAnswer('Three deposits mature in October 2026 — S.No 7, 9 and 19 — totalling ₹3,40,000.', facts, 'en'), 'good sentence accepted');
    ok(!AI.acceptableAnswer('Three deposits mature in October, totalling ₹3,50,000.', facts, 'en'), 'a made-up total is rejected');
    ok(!AI.acceptableAnswer('S.No 8 matures in October.', facts, 'en'), 'a wrong S.No is rejected');
    ok(!AI.acceptableAnswer('Three deposits mature in October.', facts, 'ta'), 'a Tamil question needs a Tamil answer');
    ok(AI.acceptableAnswer('அக்டோபர் 2026-இல் 3 டெபாசிட்கள் முதிர்வடையும், மொத்தம் ₹3,40,000.', facts, 'ta'), 'Tamil sentence accepted');
    eq(AI.cleanAnswer('<think>\n</think>\n\nAnswer: Hello'), 'Hello', 'thinking tags and labels removed');
    eq(AI.cleanAnswer('<think>The user wants 99 things'), '', 'unfinished thinking is not shown');

    /* ---------- deposits from typed text */
    let r = AI.parseDepositRules('Amma 1.5 lakh in Indian Bank, 7.25% for 2 years from 10 June 2026, cumulative', data, today);
    eq([r.draft.memberName, r.draft.bank, r.draft.depositAmount, r.draft.interestRate, r.draft.months, r.draft.startDate, r.draft.interestType],
      ['Amma', 'Indian Bank', 150000, 7.25, 24, '2026-06-10', 'Cumulative'], 'typed deposit read by rules');
    let form = AI.draftToForm(r.draft, data, today);
    eq([form.newMember, form.form.maturityDate, form.form.days, form.missing], ['Amma', '2028-06-10', 731, ['memberId']], 'form: new member, 2 years → mature date');

    r = AI.parseDepositRules('Kavitha 40000 axis 6.75% 180 days', data, today);
    form = AI.draftToForm(r.draft, data, today);
    eq([r.draft.memberName, r.draft.bank, form.form.memberId !== '', form.form.village, form.form.days, form.startGuessed],
      ['Kavitha', 'Axis Bank', true, 'Pallavaram', 180, true], 'known member and bank; start date guessed as today');

    r = AI.parseDepositRules('லட்சுமி 50,000 SBI 7.1% 1 வருடம்', data, today);
    eq([r.draft.depositAmount, r.draft.interestRate, r.draft.months, r.draft.bank], [50000, 7.1, 12, 'SBI'], 'Tamil typed deposit');

    /* ---------- deposits from receipt text (what the photo reader writes) */
    const receipt = ['STATE BANK OF INDIA', 'FIXED DEPOSIT ADVICE', 'Name: Mrs. Lakshmi', 'FD No: 40123456789', 'Deposit Amount: Rs. 30,000.00',
      'Rate of Interest: 7.10 % p.a.', 'Period: 180 Days', 'Date of Deposit: 20/07/2026', 'Maturity Date: 16/01/2027', 'Maturity Value: Rs. 31,050.00'].join('\n');
    r = AI.parseDepositRules(receipt, data, today);
    eq([r.draft.memberName, r.draft.bank, r.draft.accountNumber, r.draft.depositAmount, r.draft.interestRate, r.draft.days, r.draft.startDate, r.draft.maturityDate, r.draft.interestAmount, r.draft.interestType],
      ['Lakshmi', 'SBI', '40123456789', 30000, 7.1, 180, '2026-07-20', '2027-01-16', '', ''], 'receipt fields read');
    form = AI.draftToForm(r.draft, data, today);
    eq([form.form.maturityDate, form.form.days, form.missing], ['2027-01-16', 180, []], 'receipt fills the whole form');

    const receipt2 = 'Canara Bank\nTerm Deposit Receipt\nDepositor: K. Ramesh\nReceipt No. TD/2026/00918\nPrincipal Rs 2,50,000\nROI 7.25\nInterest amount: 18,125\nOpen Date 05-08-2026 Due Date 05-08-2027';
    r = AI.parseDepositRules(receipt2, data, today);
    eq([r.draft.memberName, r.draft.bank, r.draft.accountNumber, r.draft.depositAmount, r.draft.interestRate, r.draft.interestAmount, r.draft.startDate, r.draft.maturityDate],
      ['Ramesh', 'Canara Bank', 'TD/2026/00918', 250000, 7.25, 18125, '2026-08-05', '2027-08-05'], 'second receipt layout read');

    /* ---------- the model's deposit JSON and merging */
    const md = AI.fromModelDeposit('{"member":"Amma","bank":"Indian Bank","deposit_no":"","amount":99999,"rate":7.25,"start":"2026-06-10","days":0,"months":24,"maturity":"","type":"cumulative","interest":0,"village":"Tambaram","remarks":"senior"}');
    const rd = AI.parseDepositRules('Amma deposit in Indian Bank 7.25% two years from 10 June 2026', data, today).draft;
    const merged = AI.mergeDrafts(rd, md, 'Amma deposit in Indian Bank 7.25% two years from 10 June 2026');
    eq([merged.depositAmount, merged.months, merged.village, merged.notes], ['', 24, 'Tambaram', 'senior'], 'model fills gaps but an amount not in the text is dropped');
    eq(AI.fromModelDeposit('{"amount":"x"'), null, 'broken model JSON ignored');

    /* ---------- insights */
    let ins = AI.insights(data, today).map(i => i.id);
    ok(ins.includes('banks'), 'bank rate insight on the family book: ' + ins.join(', '));
    const d2 = M.normalizeData(JSON.parse(JSON.stringify(data)));
    d2.deposits.push({ id: '21', memberId: d2.members[0].id, village: '', bank: 'State Bank of India', accountNumber: '', interestType: 'Simple', interestRate: 7, depositAmount: 480000,
      startDate: '2025-09-01', days: 365, maturityDate: '2026-09-01', incomeDate: '2026-09-01', interestAmount: 33600, status: 'Active', closedDate: '', notes: '' });
    d2.deposits.push({ id: '22', memberId: d2.members[1].id, village: '', bank: 'Post Office', accountNumber: '', interestType: 'Simple', interestRate: 7.5, depositAmount: 900000,
      startDate: '2026-01-01', days: 365, maturityDate: '2027-01-01', incomeDate: '2027-01-01', interestAmount: 67500, status: 'Active', closedDate: '', notes: '' });
    M.syncSchedule(d2, { today: today });
    const ins2 = AI.insights(d2, today);
    const byId = {}; ins2.forEach(i => { byId[i.id.split('-')[0]] = i; });
    ok(byId.matured && /₹4,80,000 has matured/.test(byId.matured.title), 'matured and waiting: ' + (byId.matured && byId.matured.title));
    ok(byId.insurance && /Arun Kumar has ₹5,30,000 in/.test(byId.insurance.title), '"SBI" + "State Bank of India" counted together above ₹5 lakh: ' + (byId.insurance && byId.insurance.title));
    ok(!ins2.some(i => /Post Office/.test(i.title) && i.id.startsWith('insurance')), 'Post Office is not counted for bank deposit insurance');
    ok(byId.overdue && /interest is overdue/.test(byId.overdue.title), 'overdue interest');
    eq(AI.insights(M.emptyData(), today), [], 'no insights for an empty book');

    /* ---------- money words */
    eq([AI.toRupees('1.5', 'lakh'), AI.toRupees('2,50,000'), AI.toRupees('50', 'k'), AI.toRupees('1', 'crore')], [150000, 250000, 50000, 10000000], 'rupee amounts');

    return { fails, passes: passes.length };
  }, FIXTURE);

  await browser.close();
  if (result.fails.length) {
    console.log(result.fails.map(f => '✗ ' + f).join('\n'));
    console.log(result.fails.length + ' failed, ' + result.passes + ' passed');
    process.exit(1);
  }
  console.log('ai tests: all ' + result.passes + ' passed');
})();
