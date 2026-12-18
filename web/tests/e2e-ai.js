// End-to-end test of the AI features.
//  Part A — Android: a fake AndroidBridge that behaves like the native AI engine (downloads with
//           progress events, loading, grammar-forced JSON, streamed text, photo reading, cancel).
//  Part B — plain browser: no model; the built-in rules answer, and Add with AI fills the form.
// Run: PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers node tests/e2e-ai.js
const { chromium } = require('/opt/node22/lib/node_modules/playwright');
const path = require('path');
const fs = require('fs');

const APP = 'file://' + path.resolve(__dirname, '..', 'dist', 'DepositManager.html');
const OUT = path.join(__dirname, 'out');
const FAMILY = fs.readFileSync(path.join(__dirname, 'fixtures', 'family-16-columns.xlsx')).toString('base64');
fs.mkdirSync(OUT, { recursive: true });

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const BRIDGE = `
(() => {
  const m = window.__mock = { files: {}, ai: { state: 'idle', model: '', vision: '', models: [], file: null, chats: [], warms: 0, loads: [],
    queryAnswer: '', extractAnswer: '', answerText: '', photoText: '', hang: false, cancelled: false, pendingHang: null, deleted: [] } };
  const cb = (id, obj) => setTimeout(() => window.DMNativeCallback(id, JSON.stringify(obj)), 15);
  const ev = obj => window.DMNativeEvent && window.DMNativeEvent('ai', JSON.stringify(obj));
  const stream = (reqId, text, done) => {
    const pieces = text.match(/.{1,7}/gs) || [];
    let i = 0;
    const next = () => {
      if (i < pieces.length) { ev({ type: 'token', id: reqId, text: pieces[i++] }); setTimeout(next, 8); }
      else done();
    };
    setTimeout(next, 8);
  };
  window.AndroidBridge = {
    getInfo: () => JSON.stringify({ version: '1.0.0', sdk: 34, biometric: false }),
    loadFile: k => m.files[k] || '', saveFile: (k, s) => { m.files[k] = s; return 'ok'; }, deleteFile: k => { delete m.files[k]; },
    getLinkedFile: () => '', openExcel: id => cb(id, { ok: false, cancelled: true }), linkFile: () => JSON.stringify({ ok: true }),
    createExcel: (id) => cb(id, { ok: false, cancelled: true }), writeLinked: () => JSON.stringify({ ok: true }), readLinked: () => JSON.stringify({ ok: false }),
    unlinkFile: () => {}, saveCopy: (id) => cb(id, { ok: false, cancelled: true }), shareFile: () => JSON.stringify({ ok: true }),
    setReminders: () => {}, notificationStatus: () => JSON.stringify({ granted: true }), requestNotificationPermission: id => cb(id, { granted: true }),
    showNotification: () => {}, authenticate: id => cb(id, { ok: false }), setSecureScreen: () => {}, exitApp: () => {},
    consumeLaunchTarget: () => '', setSystemBars: () => {},

    aiStatus: () => JSON.stringify({ supported: true, engineError: '', state: m.ai.state, error: '', busy: false, model: m.ai.model, vision: m.ai.vision,
      visionError: '', models: m.ai.models, ramTotal: 6e9, ramAvailable: 3e9, lowRam: false, cores: 8, freeSpace: 2e10, metered: false, file: m.ai.file, image: null }),
    aiPartial: () => JSON.stringify({ bytes: 0 }),
    aiDownload: (id, url, name) => {
      m.ai.downloads = (m.ai.downloads || []).concat([url]);
      m.ai.file = { kind: 'download', name, state: 'starting', done: 0, total: -1 };
      ev({ type: 'file', job: m.ai.file });
      let done = 0;
      const tick = () => {
        done += 250;
        m.ai.file = { kind: 'download', name, state: done >= 1000 ? 'verifying' : 'downloading', done, total: 1000 };
        ev({ type: 'file', job: m.ai.file });
        if (done < 1000) { setTimeout(tick, 40); return; }
        setTimeout(() => {
          m.ai.models.push({ name, size: 1000, modified: Date.now() });
          m.ai.file = null;
          const result = { ok: true, name };
          ev({ type: 'file', job: null, result });
          cb(id, result);
        }, 40);
      };
      setTimeout(tick, 40);
    },
    aiCancelFile: () => {}, aiImportModel: id => cb(id, { ok: false, cancelled: true }),
    aiDeleteModel: (id, name) => { m.ai.deleted.push(name); m.ai.models = m.ai.models.filter(x => x.name !== name); if (m.ai.model === name) { m.ai.model = ''; m.ai.state = 'idle'; } cb(id, { ok: true }); },
    aiLoad: (id, name, vision) => { m.ai.loads.push([name, vision]); m.ai.state = 'ready'; m.ai.model = name; m.ai.vision = vision; ev({ type: 'state', state: 'ready' }); cb(id, { ok: true, model: name, vision, visionError: '' }); },
    aiUnload: () => { m.ai.state = 'idle'; m.ai.model = ''; m.ai.vision = ''; },
    aiWarm: () => { m.ai.warms++; },
    aiCancel: () => { m.ai.cancelled = true; if (m.ai.pendingHang) { const p = m.ai.pendingHang; m.ai.pendingHang = null; cb(p, { ok: false, status: 1, cancelled: true, text: '' }); } },
    aiPhoto: (id, camera) => { m.ai.photoAsked = camera; cb(id, { ok: true, id: 'img1', width: 800, height: 600, preview: '${PNG}' }); },
    aiForgetPhoto: () => {},
    aiChat: (id, reqId, json) => {
      const req = JSON.parse(json);
      m.ai.chats.push(req);
      if (req.maxTokens === 0) { cb(id, { ok: true, status: 0, text: '' }); return; }
      if (m.ai.hang) { m.ai.pendingHang = id; return; }
      const g = req.grammar || '';
      let text;
      if (g.includes('"\\\\"intent\\\\":"')) text = m.ai.queryAnswer;
      else if (g.includes('"\\\\"member\\\\":"')) text = m.ai.extractAnswer;
      else if (req.image) text = m.ai.photoText;
      else text = m.ai.answerText;
      stream(reqId, text, () => cb(id, { ok: true, status: 0, text }));
    }
  };
})();`;

const fails = [];
function check(cond, msg) { if (!cond) { fails.push(msg); console.log('  ✗ ' + msg); } else console.log('  ✓ ' + msg); }

async function loadFamily(page) {
  await page.evaluate(async (b64) => {
    const U = DM.util, M = DM.model, app = DM.app;
    const book = await DM.xlsx.read(U.base64ToBytes(b64));
    app.data = M.prepareImport(book, app.today).data;
    M.syncSchedule(app.data, { today: app.today });
    app.prefs.onboarded = true;
    app.prefs.notifyAsked = true;
    app.savePrefs();
    app.commit();
    app.nav.tab('home');
  }, FAMILY);
}

async function ask(page, text) {
  await page.fill('.ai-input', text);
  await page.click('.ai-send');
  await page.waitForFunction(() => !document.querySelector('.ai-msg.bot .ai-stage') && !document.querySelector('.ai-send.stop'), null, { timeout: 15000 });
  await page.waitForTimeout(120);
  return page.evaluate(() => {
    const bots = document.querySelectorAll('.ai-msg.bot');
    const last = bots[bots.length - 1];
    return { text: last.querySelector('.ai-text').textContent, meta: (last.querySelector('.ai-meta') || {}).textContent || '', items: last.querySelectorAll('.item').length };
  });
}

(async () => {
  const browser = await chromium.launch();

  /* ================================================================ Part A: Android */
  console.log('A. Android app with the on-device engine');
  {
    const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await ctx.addInitScript(BRIDGE);
    await ctx.clock.setFixedTime(new Date('2026-09-26T10:00:00+05:30'));
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    const settle = ms => page.waitForTimeout(ms || 300);
    const mock = () => page.evaluate(() => window.__mock.ai);
    await page.goto(APP);
    await settle(500);
    await loadFamily(page);
    await settle();

    check(await page.isVisible('.ai-askbar'), 'Home shows the Ask box');
    check(await page.isVisible('.appbar .ai-bar-btn'), 'app bar has the AI button');

    console.log('A1. Set up a model');
    await page.click('.tab:has-text("Settings")');
    await settle();
    check(await page.isVisible('text=Not set up'), 'Settings says the AI is not set up');
    await page.click('.card:has(h2:has-text("AI assistant")) button:has-text("Set up")');
    await settle();
    check(await page.locator('.ai-model').count() === 3, 'three recommended models listed');
    await page.screenshot({ path: path.join(OUT, 'ai-01-settings.png'), fullPage: true });
    await page.click('.ai-model:has-text("Qwen3.5 0.8B") button:has-text("Download")');
    await page.waitForSelector('.dialog');
    check(/about 533 MB, downloaded once from huggingface\.co/.test(await page.textContent('.dialog')), 'download is confirmed with its size and source');
    await page.click('.dialog .btn.primary');
    await page.waitForSelector('.ai-progress', { timeout: 3000 });
    check(true, 'progress bar shows while downloading');
    await page.waitForFunction(() => document.body.innerText.includes('Ready'), null, { timeout: 5000 });
    let m = await mock();
    check(m.downloads[0] === 'https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/main/Qwen3.5-0.8B-Q4_K_M.gguf', 'downloads the model from Hugging Face');
    check(m.loads.length === 1 && m.loads[0][0] === 'Qwen3.5-0.8B-Q4_K_M.gguf', 'the downloaded model is loaded and used');

    await page.click('.ai-addon button:has-text("Download")');
    await page.click('.dialog .btn.primary');
    await page.waitForFunction(() => document.body.innerText.includes('can read photos'), null, { timeout: 5000 });
    m = await mock();
    check(m.loads[m.loads.length - 1][1] === 'Qwen3.5-0.8B-mmproj-F16.gguf', 'photo reader add-on downloaded and loaded with the model');
    await page.screenshot({ path: path.join(OUT, 'ai-02-settings-ready.png'), fullPage: true });

    console.log('A2. Ask AI');
    await page.evaluate(() => DM.app.nav.tab('home'));
    await settle();
    await page.click('.ai-askbar');
    await settle(400);
    check(await page.isVisible('.ai-input'), 'Ask AI screen opens');
    m = await mock();
    check(m.warms >= 1, 'prompts are prepared ahead (warm-up)');

    await page.evaluate(() => {
      const a = window.__mock.ai;
      a.queryAnswer = '{"intent":"count","who":"","bank":"HDFC Bank","village":"","status":"any","type":"any","date":"none","period":"any","month":0,"year":0,"min":0,"max":0,"sort":"default","interest":"any"}';
      a.answerText = 'You have 3 deposits with HDFC Bank.';
    });
    const before = (await mock()).chats.filter(c => c.maxTokens > 0).length;
    let ans = await ask(page, 'the bank giving the best returns, what do we hold there?');
    m = await mock();
    const used = m.chats.filter(c => c.maxTokens > 0).slice(before);
    check(used.length === 2 && used[0].grammar.includes('"\\"HDFC Bank\\""') && used[0].temperature === 0, 'unclear question goes to the model with the JSON grammar');
    check(used[1].messages[1].content.includes('Answer from the app: There are 3 deposits at HDFC Bank.'), 'the model gets the app\'s facts to word');
    check(ans.text === 'You have 3 deposits with HDFC Bank.' && /Written by the on-device AI/.test(ans.meta), 'answer worded by the model: ' + ans.text);
    check(ans.items === 3, 'the three HDFC deposits are listed under the answer');

    await page.evaluate(() => { window.__mock.ai.answerText = 'HDFC has 7 deposits worth ₹9,99,999.'; });
    ans = await ask(page, 'the bank giving the best returns, what do we hold there?');
    check(ans.text === 'There are 3 deposits at HDFC Bank.' && /did not match the numbers/.test(ans.meta), 'a sentence with made-up numbers is replaced by the app\'s answer');

    await page.evaluate(() => { window.__mock.ai.answerText = '3 deposits mature in October 2026, totalling ₹3,40,000. The first is S.No 7 on 12 Oct 2026.'; });
    const n0 = (await mock()).chats.length;
    ans = await ask(page, 'Which deposits mature in October?');
    m = await mock();
    const newChats = m.chats.slice(n0).filter(c => c.maxTokens > 0);
    check(newChats.length === 1 && !newChats[0].grammar, 'a clear question skips the model\'s reading step (rules are enough)');
    check(/₹3,40,000/.test(ans.text) && ans.items === 3, 'October answer with 3 deposits');
    await page.screenshot({ path: path.join(OUT, 'ai-03-chat.png'), fullPage: true });

    console.log('A3. Stop');
    await page.evaluate(() => { window.__mock.ai.hang = true; });
    await page.fill('.ai-input', 'something the rules do not know at all');
    await page.click('.ai-send');
    await page.waitForSelector('.ai-send.stop');
    await page.click('.ai-send.stop');
    await page.waitForFunction(() => !document.querySelector('.ai-send.stop'), null, { timeout: 5000 });
    m = await mock();
    check(m.cancelled, 'Stop cancels the model');
    await page.evaluate(() => { window.__mock.ai.hang = false; });

    console.log('A4. Read a receipt photo');
    await page.evaluate(() => {
      const a = window.__mock.ai;
      a.photoText = 'STATE BANK OF INDIA\nName: Mrs. Lakshmi\nFD No: 40123456789\nDeposit Amount: Rs. 30,000.00\nRate of Interest: 7.10 % p.a.\nPeriod: 180 Days\nDate of Deposit: 20/07/2026\nMaturity Date: 16/01/2027';
      a.extractAnswer = '{"member":"Lakshmi","bank":"SBI","deposit_no":"40123456789","amount":30000,"rate":7.1,"start":"2026-07-20","days":180,"months":0,"maturity":"2027-01-16","type":"","interest":0,"village":"","remarks":""}';
    });
    await page.evaluate(() => DM.app.nav.go('ai-add'));
    await settle();
    await page.click('button:has-text("Take photo")');
    await page.waitForSelector('text=What I found', { timeout: 8000 });
    m = await mock();
    const photoChat = m.chats.find(c => c.image);
    check(m.photoAsked === true && photoChat && photoChat.imageId === 'img1', 'camera photo is read by the model');
    check(m.chats.some(c => (c.grammar || '').includes('"\\"member\\":"') && c.messages[1].content.includes('Deposit Amount: Rs. 30,000.00')), 'the read text goes through the deposit grammar');
    const found = await page.textContent('.ai-fields');
    check(/Lakshmi/.test(found) && /₹30,000/.test(found) && /7\.1%/.test(found) && /180 days · matures 16 Jan 2027/.test(found), 'fields found: ' + found.replace(/\s+/g, ' ').slice(0, 160));
    check(await page.isVisible('.ai-photo img'), 'photo preview shown');
    await page.screenshot({ path: path.join(OUT, 'ai-04-photo.png'), fullPage: true });
    await page.click('button:has-text("Review and save")');
    await settle();
    check(await page.isVisible('text=Filled in by AI'), 'form opens with the AI banner');
    const vals = await page.evaluate(() => [...document.querySelectorAll('#main input, #main select')].map(e => e.value));
    check(vals.includes('30,000') || vals.includes('30000'), 'Deposit Value filled');
    check(vals.includes('7.1') && vals.includes('2027-01-16') && vals.includes('180'), 'rate, mature date and days filled');
    await page.click('.sticky-actions .btn.primary');
    await settle(500);
    const saved = await page.evaluate(() => { const d = DM.app.data.deposits.find(x => x.accountNumber === '40123456789'); return d && { amount: d.depositAmount, mat: d.maturityDate, who: DM.model.memberName(DM.app.data, d.memberId) }; });
    check(saved && saved.amount === 30000 && saved.mat === '2027-01-16' && saved.who === 'Lakshmi', 'deposit saved from the photo: ' + JSON.stringify(saved));

    console.log('A5. Delete the model');
    await page.evaluate(() => { DM.ui.closeAll(); DM.app.nav.go('ai-settings'); });
    await settle();
    await page.click('.ai-model.on button:has-text("Delete")');
    await page.click('.dialog .btn.danger-solid');
    await settle(400);
    m = await mock();
    check(m.deleted.includes('Qwen3.5-0.8B-Q4_K_M.gguf') && await page.evaluate(() => DM.app.prefs.ai.model === ''), 'model deleted and unset');

    check(errors.length === 0, 'no JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
    await ctx.close();
  }

  /* ================================================================ Part B: browser, no model */
  console.log('B. Browser without a model (built-in answers)');
  {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'en-IN' });
    await ctx.addInitScript(() => { delete window.showOpenFilePicker; delete window.showSaveFilePicker; });
    await ctx.clock.setFixedTime(new Date('2026-09-26T10:00:00+05:30'));
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    const settle = ms => page.waitForTimeout(ms || 300);
    await page.goto(APP);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await settle(400);
    await loadFamily(page);
    await settle();

    await page.click('.appbar .ai-bar-btn');
    await settle();
    check(await page.isVisible('text=The AI model runs in the Android app'), 'explains that the model runs in the Android app');
    let ans = await ask(page, 'Which deposits mature in October?');
    check(/^3 deposits maturing in October 2026, totalling ₹3,40,000\./.test(ans.text) && /Worked out from your data/.test(ans.meta), 'built-in answer: ' + ans.text);
    ans = await ask(page, 'SBI total');
    ans = await ask(page, 'and Canara Bank?');
    check(/The total is ₹3,90,000 across 3 deposits at Canara Bank/.test(ans.text), 'follow-up: ' + ans.text);
    ans = await ask(page, 'அடுத்த மாதம் எவ்வளவு வட்டி வரும்?');
    check(/அடுத்த மாதம் வர வேண்டிய வட்டி/.test(ans.text), 'Tamil answer: ' + ans.text);
    ans = await ask(page, 'what is the weather today');
    check(/could not understand/.test(ans.text) && await page.locator('.ai-msg.bot:last-child .fchip').count() > 0, 'unknown question offers examples');
    await page.click('.ai-msg.bot:nth-last-child(5) .item >> nth=0').catch(() => {});
    await page.screenshot({ path: path.join(OUT, 'ai-05-browser-chat.png'), fullPage: true });

    console.log('B2. Add with AI (typed) → new family member → saved');
    await page.evaluate(() => DM.app.nav.go('ai-add'));
    await settle();
    check(await page.isVisible('text=Reading photos works in the Android app'), 'photo reading explained in the browser');
    await page.fill('#main textarea', 'Amma 1.5 lakh in Indian Bank, 7.25% for 2 years from 10 June 2026, cumulative');
    await page.click('button:has-text("Fill the form")');
    await page.waitForSelector('text=What I found');
    check(/“Amma” is not in the family list yet/.test(await page.textContent('#main')), 'new member noticed');
    await page.click('button:has-text("Review and save")');
    await settle();
    check(await page.isVisible('text=Filled in by AI') && await page.isVisible('button:has-text("Add Amma to the family")'), 'form offers to add Amma');
    await page.click('button:has-text("Add Amma to the family")');
    await page.waitForSelector('.sheet h3:has-text("Add family member")');
    check(await page.inputValue('.sheet input >> nth=0') === 'Amma', 'member sheet prefilled with the name');
    await page.click('.sheet .btn.primary');
    await settle(400);
    const sel = await page.evaluate(() => { const s = document.querySelector('#main select'); return s.options[s.selectedIndex].text; });
    check(/^Amma/.test(sel), 'Amma is now the depositer');
    await page.click('.sticky-actions .btn.primary');
    await settle(500);
    const dep = await page.evaluate(() => DM.app.data.deposits.find(d => d.depositAmount === 150000 && d.bank === 'Indian Bank'));
    check(dep && dep.interestRate === 7.25 && dep.maturityDate === '2028-06-10' && dep.interestType === 'Cumulative', 'typed deposit saved: ' + JSON.stringify(dep && [dep.interestRate, dep.maturityDate, dep.interestType]));

    console.log('B3. Insights and settings');
    await page.evaluate(() => { DM.ui.closeAll(); DM.app.nav.go('ai-insights'); });
    await settle();
    check(await page.locator('.ai-insight').count() >= 1, 'insight cards shown');
    await page.click('button:has-text("Write a briefing")');
    await page.waitForFunction(() => !document.querySelector('.ai-stage'), null, { timeout: 5000 });
    check((await page.textContent('#main')).includes('Briefing'), 'briefing (built-in) shown');
    await page.screenshot({ path: path.join(OUT, 'ai-06-insights.png'), fullPage: true });
    await page.evaluate(() => DM.app.nav.go('ai-settings'));
    await settle();
    check(await page.isVisible('text=AI models run in the Android app'), 'settings explain where models run');

    console.log('B4. A stand-in model in the browser');
    await page.evaluate(() => {
      DM.aiEngine.useMock({
        status: () => ({ supported: true, state: 'ready', models: [] }), ready: () => true, ensureLoaded: () => Promise.resolve({ ok: true }),
        chat: (req, onText) => {
          const t = req.grammar ? '{"intent":"total","who":"Arun Kumar","bank":"","village":"","status":"any","type":"any","date":"none","period":"any","month":0,"year":0,"min":0,"max":0,"sort":"default","interest":"any"}'
            : 'அருண் குமார் பெயரில் மொத்தம் ₹50,000.';
          if (!req.grammar) onText(t);
          return Promise.resolve({ ok: true, text: t });
        }
      });
      DM.app.prefs.ai.model = 'mock.gguf';
    });
    await page.evaluate(() => DM.app.nav.go('ai'));
    await settle();
    ans = await ask(page, 'அருணுக்கு எவ்வளவு?');
    check(ans.text === 'அருண் குமார் பெயரில் மொத்தம் ₹50,000.' && /Written by the on-device AI/.test(ans.meta), 'Tamil question read by the model, Tamil answer kept: ' + ans.text);

    check(errors.length === 0, 'no JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
    await ctx.close();
  }

  await browser.close();
  console.log(fails.length ? '\n' + fails.length + ' FAILED' : '\nALL PASSED');
  process.exit(fails.length ? 1 : 0);
})();
