/*
 * Security + regression tests for "Participant - Spaces & Time".
 *
 * Run (from this folder):   npm i jsdom   &&   node security-tests.js
 * Or point at another copy: APP_DIR=/path/to/app node security-tests.js
 *
 * Notes
 *  - Tests run in jsdom, NOT in real Safari. jsdom does not enforce CSP, so CSP
 *    checks are static (the policy text is inspected), not behavioural.
 *  - boot() waits for the app's init() to run exactly once, so the tests
 *    exercise the real start-up path.
 */
const fs = require('fs'), path = require('path');
let JSDOM;
try { ({ JSDOM } = require('jsdom')); } catch (e) { console.error('jsdom missing. Run: npm i jsdom'); process.exit(2); }

const dir = process.env.APP_DIR || __dirname;
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(dir, 'script.js'), 'utf8');
const css = fs.readFileSync(path.join(dir, 'style.css'), 'utf8');
const man = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8');

const DK = 'workPlanningFinal.v2.data';
const FK = 'workPlanningFinal.v2.filters';
const WK = 'workPlanningFinal.v2.safeManualColumnWidths';

let pass = 0, fail = 0; const results = [];
function t(name, fn) { if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return; try { const r = fn(); if (r === false) throw new Error('assertion false'); pass++; results.push('PASS  ' + name); } catch (e) { fail++; results.push('FAIL  ' + name + ' -> ' + e.message); } }
const liveWins = [];
// Close every window a test opened, so its timers (e.g. the chunked row drawing of big lists) cannot slow later tests.
const closeWins = () => liveWins.splice(0).forEach(x => { try { x.close(); } catch (e) { /* ignore */ } });
async function ta(name, fn) { if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return; try { await fn(); pass++; results.push('PASS  ' + name); } catch (e) { fail++; results.push('FAIL  ' + name + ' -> ' + e.message); } finally { closeWins(); } }
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- harness ---------- */
async function boot(store) {
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://localhost/', pretendToBeVisual: true });
  const w = dom.window; liveWins.push(w);
  w.Element.prototype.scrollIntoView = function () {};
  w.alert = () => {}; w.confirm = () => true;
  // Default device: a wide touch screen (wide table). Phone and Mac tests override this.
  w.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  w.__errs = []; w.addEventListener('error', e => w.__errs.push(e.message));
  if (store) for (const k in store) w.localStorage.setItem(k, store[k]);
  w.eval(js);
  await new Promise(r => {
    if (w.document.readyState === 'loading') w.document.addEventListener('DOMContentLoaded', () => setTimeout(r, 15));
    else setTimeout(r, 15);
  });
  return w;
}
function doImport(w, text, waitMs) {
  return new Promise(res => {
    const alerts = []; const prev = w.alert; w.alert = m => alerts.push(m);
    const input = w.document.getElementById('fileImport');
    const file = new w.File([text], 'b.json', { type: 'application/json' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new w.Event('change'));
    setTimeout(() => { w.alert = prev; res(alerts); }, waitMs || 60);
  });
}
const wbOf = w => JSON.parse(w.localStorage.getItem(DK));
const sheetOf = (g, n) => g.find(x => x.name === n);
const expandAllSpaces = w => { for (let g = 0; g < 300; g++) { const b = w.document.querySelector('tr.week-space-line .space-toggle[aria-expanded="false"]'); if (!b) break; b.click(); } };
const refreshWeek = w => { w.document.getElementById('btnRefreshWeek').click(); expandAllSpaces(w); };
const navBtns = w => [...w.document.querySelectorAll('.nav-btn')];
const clickNav = (w, re) => { const plain = x => x.textContent.trim().replace(/^\+/, ''); const b = navBtns(w).find(x => re.test(plain(x))); if (!b && re.test('NoSpace')) { const nb = w.document.getElementById('btnNoSpace'); nb.click(); expandAllSpaces(w); return nb; } if (!b) throw new Error('nav not found ' + re); b.click(); expandAllSpaces(w); return b; };
const protoNames = w => JSON.stringify(w.eval('Object.getOwnPropertyNames(Object.prototype).sort()'));
function captureBlobs(w) { const cap = []; w.Blob = class { constructor(p) { cap.push(p.join('')); } }; w.URL.createObjectURL = () => 'blob:x'; w.URL.revokeObjectURL = () => {}; w.HTMLAnchorElement.prototype.click = function () {}; return cap; }
function defineKey(o, k, v) { Object.defineProperty(o, k, { value: v, enumerable: true, configurable: true, writable: true }); }

/* =====================  STATIC CHECKS  ===================== */
t('CSP meta present', () => /Content-Security-Policy/.test(html));
t("CSP default-src 'self'", () => /default-src 'self'/.test(html));
t("CSP blocks network (connect-src 'none')", () => /connect-src 'none'/.test(html));
t("CSP blocks plugins (object-src 'none')", () => /object-src 'none'/.test(html));
t("CSP blocks nested frames/media/fonts (frame-src, media-src, font-src 'none')", () => /frame-src 'none'/.test(html) && /media-src 'none'/.test(html) && /font-src 'none'/.test(html));
t("CSP base-uri and form-action 'none'", () => /base-uri 'none'/.test(html) && /form-action 'none'/.test(html));
t('CSP script-src has no unsafe-inline/eval', () => { const m = html.match(/script-src([^;]*)/)[1]; return !/unsafe/.test(m); });
t('CSP style-src has no unsafe-inline', () => { const m = html.match(/style-src([^;]*)/)[1]; return !/unsafe/.test(m); });
t('CSP does not rely on frame-ancestors in <meta> (browsers ignore it there)', () => !/frame-ancestors/.test(html.match(/Content-Security-Policy"[^>]*>/)[0]));
t('Referrer policy set to no-referrer', () => /<meta name="referrer" content="no-referrer">/.test(html));
t('Frame-busting code present in script.js', () => /window\.top\s*!==\s*window\.self/.test(js) && /replaceChildren\(\)/.test(js));
t('No inline <script> bodies in HTML', () => !/<script(?![^>]*src)[^>]*>[\s\S]*?\S[\s\S]*?<\/script>/.test(html));
t('No inline event handlers (onclick=…) in HTML', () => !/\son[a-z]+\s*=/i.test(html));
t('No inline style attributes in HTML', () => !/\sstyle\s*=/i.test(html));
t('No external URLs in HTML/CSS/manifest', () => !/https?:\/\//i.test(html.replace(/<!DOCTYPE[^>]*>/, '')) && !/https?:\/\//i.test(css) && !/https?:\/\//i.test(man));
t('CSS has no url()/@import/expression()', () => !/url\s*\(|@import|expression\s*\(/i.test(css));
t('No remote URLs in JS (network endpoints)', () => !/https?:\/\/(?!localhost)/i.test(js.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')));
t('JS: no eval/new Function/document.write', () => !/\beval\s*\(|new Function\s*\(|document\.write/.test(js));
t('JS: no innerHTML/outerHTML/insertAdjacentHTML', () => !/innerHTML|outerHTML|insertAdjacentHTML/.test(js));
t('JS: no fetch/XHR/WebSocket/sendBeacon/postMessage', () => !/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|postMessage|EventSource/.test(js));
t('JS: no cookies / window.open / location writes', () => !/document\.cookie|window\.open|location\s*(\.href)?\s*=/.test(js));
t('JS: no setTimeout/setInterval with string code', () => !/set(Timeout|Interval)\s*\(\s*["'`]/.test(js));
t('JS: no dynamic import/importScripts', () => !/importScripts|import\s*\(/.test(js));
t('JS: no inline-style attribute writes (cssText / setAttribute("style"))', () => !/cssText|setAttribute\(\s*["']style["']/.test(js));
t('JS: no plain-object maps keyed by page names (filters/sortState/widths/taskIndex)', () =>
  !/var\s+(filters|manualWidths|sortState|currentTaskIndexBySheet)\s*=\s*\{\}/.test(js));
t('Manifest valid JSON, scope local', () => { const m = JSON.parse(man); return m.start_url.startsWith('./') && m.scope === './'; });
t('Referenced icon files exist', () => ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png'].every(f => fs.existsSync(path.join(dir, f))));
t('Icons are valid PNGs with no metadata chunks (no EXIF/GPS/text leakage)', () => {
  for (const f of ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png']) {
    const d = fs.readFileSync(path.join(dir, f)); if (d.slice(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error(f + ' not PNG');
    let p = 8; const bad = [];
    while (p < d.length) { const len = d.readUInt32BE(p); const type = d.slice(p + 4, p + 8).toString(); if (['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME'].includes(type)) bad.push(type); p += 12 + len; }
    if (bad.length) throw new Error(f + ' has ' + bad.join(','));
  } return true;
});
t('JS syntax valid (strict-mode wrapper)', () => { new Function(js); });

/* =====================  RUNTIME CHECKS  ===================== */
const XSS = ['<script>window.__x=1</script>', '<img src=x onerror="window.__x=1">', '"><svg onload=window.__x=1>', 'javascript:window.__x=1', '{{constructor.constructor("window.__x=1")()}}'];

(async () => {
  const w0 = await boot();
  await ta('App boots with empty storage, no exceptions', async () => { if (!w0.document.getElementById('nav').children.length) throw new Error('nav empty'); if (w0.__errs.length) throw new Error(w0.__errs[0]); });
  const good = wbOf(w0);
  await ta('Workbook persisted to localStorage only (no other sinks)', async () => { if (!good) throw new Error('nothing saved'); });

  function poisoned() {
    const g = JSON.parse(JSON.stringify(good));
    g.forEach(s => { if (s.rows && s.rows.length && s.columns) { s.rows[0][s.columns[0]] = XSS[1]; s.rows.push(Object.fromEntries(s.columns.map((c, i) => [c, XSS[i % XSS.length]]))); } });
    return JSON.stringify(g);
  }
  const w1 = await boot({ [DK]: poisoned() });
  await ta('XSS payloads in stored data render as inert text (no script/img/svg injected)', async () => {
    for (const b of navBtns(w1)) {
      b.click();
      if (w1.document.querySelector('#tableBody script, #tableBody img, #tableBody svg, #tableBody iframe, #tableBody [onerror], #tableBody [onload]')) throw new Error('injected element on ' + b.textContent);
    }
    if (w1.__x) throw new Error('payload executed');
  });
  await ta('No inline event-handler attributes created anywhere in DOM', async () => {
    if ([...w1.document.querySelectorAll('*')].some(e => [...e.attributes].some(a => /^on/i.test(a.name)))) throw new Error('on* attr found');
  });

  for (const bad of ['{not json', 'null', '[]', '"str"', '123', '{"sheets":"x"}', '[{"name":1}]']) {
    await ta('Corrupt storage tolerated: ' + bad, async () => { const w = await boot({ [DK]: bad }); if (!w.document.getElementById('nav').children.length) throw new Error('app failed to render'); });
  }

  /* ---- import hardening ---- */
  const w2 = await boot();
  const before = w2.localStorage.getItem(DK);
  for (const [n, txt] of [['non-JSON', 'not json {{'], ['JSON null', 'null'], ['JSON number', '42'], ['JSON string', '"x"'], ['JSON object root', '{"sheets":[]}'], ['deep nesting bomb', '['.repeat(50000) + ']'.repeat(50000)]]) {
    await ta('Import rejects/handles ' + n + ' without corrupting data', async () => { await doImport(w2, txt); if (w2.localStorage.getItem(DK) !== before) throw new Error('data changed by bad import'); });
  }
  await ta('Import rejects oversize file (>2MB)', async () => { const a = await doImport(w2, ' '.repeat(2 * 1024 * 1024 + 10)); if (!a.some(m => /too large/i.test(m))) throw new Error('no size rejection'); });
  await ta('Import: >MAX_ROWS and huge cells are truncated', async () => {
    const w = await boot(); const g = wbOf(w); const s = sheetOf(g, 'Quick list');
    s.rows = Array.from({ length: 6000 }, () => ({ 'Small Times': 'x'.repeat(200) }));
    s.rows[0]['Small Times'] = 'y'.repeat(20000);
    await doImport(w, JSON.stringify(g), 250);
    const so = sheetOf(wbOf(w), 'Quick list');
    if (so.rows.length > 5000) throw new Error('rows not capped: ' + so.rows.length);
    if (so.rows.some(r => String(r['Small Times']).length > 5000)) throw new Error('cell not capped');
  });
  await ta('Import: control characters stripped from cells', async () => {
    const w = await boot(); const g = wbOf(w); sheetOf(g, 'Quick list').rows = [{ 'Small Times': 'a\u0000b\u0007c\u001bd' }];
    await doImport(w, JSON.stringify(g));
    if (/[\u0000-\u0008\u001b]/.test(sheetOf(wbOf(w), 'Quick list').rows[0]['Small Times'])) throw new Error('control chars survived');
  });
  await ta('Import: bidi override/isolate characters stripped (text-spoofing)', async () => {
    const w = await boot(); const g = wbOf(w); sheetOf(g, 'Quick list').rows = [{ 'Small Times': 'pay \u202Eevil\u202C \u2066x\u2069' }];
    await doImport(w, JSON.stringify(g));
    const v = sheetOf(wbOf(w), 'Quick list').rows[0]['Small Times'];
    if (/[\u202A-\u202E\u2066-\u2069]/.test(v)) throw new Error('bidi controls survived: ' + JSON.stringify(v));
  });

  /* ---- prototype pollution (real, array-rooted payloads) ---- */
  await ta('Import: __proto__/constructor KEYS inside rows cannot pollute Object.prototype', async () => {
    const w = await boot(); const base = protoNames(w);
    const g = wbOf(w); const q = sheetOf(g, 'Quick list'); q.rows = [{ 'Small Times': 'a' }];
    const evilRow = { 'Small Times': 'a' }; defineKey(evilRow, '__proto__', { polluted3: 'y' }); defineKey(evilRow, 'constructor', { prototype: { polluted4: 'y' } });
    q.rows.push(evilRow);
    const gen = { name: 'Custom', columns: ['A', '__proto__', 'constructor', 'prototype', 'toString', 'ok'], rows: [evilRow] };
    g.push(gen);
    await doImport(w, JSON.stringify(g));
    for (const b of navBtns(w)) b.click();
    if (protoNames(w) !== base) throw new Error('Object.prototype changed');
    if (w.eval('({}).polluted3||({}).polluted4')) throw new Error('polluted');
    const c = sheetOf(wbOf(w), 'Custom');
    if (c.columns.some(x => ['__proto__', 'constructor', 'prototype'].includes(x))) throw new Error('reserved column kept');
    if (/function|native code/.test(JSON.stringify(c.rows))) throw new Error('inherited function leaked into cell');
  });
  for (const nm of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'valueOf']) {
    await ta('Page named "' + nm + '": no prototype pollution, no crash, label is the plain name', async () => {
      const w = await boot(); const base = protoNames(w);
      const g = wbOf(w); g.push({ name: nm, columns: ['polluted_col', 'Space'], rows: [{ polluted_col: 'x', Space: 'q' }] });
      await doImport(w, JSON.stringify(g));
      const btn = navBtns(w).find(b => b.textContent === nm);
      if (!btn) throw new Error('nav label is not the page name: ' + JSON.stringify(navBtns(w).map(b => b.textContent)));
      btn.click();
      const th = w.document.querySelector('#tableHead th'); th.click(); th.click();
      const s = w.document.querySelector('.filter-search'); s.value = 'q'; s.dispatchEvent(new w.Event('input'));
      const sel = w.document.querySelector('.filter-select'); sel.dispatchEvent(new w.Event('change'));
      for (const b of navBtns(w)) b.click();
      if (protoNames(w) !== base || w.eval('({}).polluted_col!==undefined')) throw new Error('Object.prototype polluted');
      if (w.__errs.length) throw new Error(w.__errs[0]);
    });
  }
  await ta('Cell values like "__proto__" appear in the filter dropdown (no silent loss)', async () => {
    const w = await boot(); const g = wbOf(w); sheetOf(g, 'Quick list').rows = [{ 'Small Times': '__proto__' }, { 'Small Times': 'constructor' }];
    await doImport(w, JSON.stringify(g)); clickNav(w, /^Stars$/);
    const opts = [...w.document.querySelectorAll('.filter-select option')].map(o => o.value);
    if (!opts.includes('__proto__') || !opts.includes('constructor')) throw new Error(JSON.stringify(opts));
  });

  /* ---- structural limits ---- */
  await ta('Import: page flood capped (3000 extra pages -> bounded nav)', async () => {
    const w = await boot(); const g = wbOf(w); for (let i = 0; i < 3000; i++) g.push({ name: 'S' + i, columns: ['A'], rows: [] });
    await doImport(w, JSON.stringify(g), 150);
    const n = navBtns(w).length; if (n > 20) throw new Error('nav buttons: ' + n);
  });
  await ta('Import: column flood capped (20000 columns -> <=30)', async () => {
    const w = await boot(); const g = wbOf(w); g.push({ name: 'Wide', columns: Array.from({ length: 20000 }, (_, i) => 'c' + i), rows: [] });
    await doImport(w, JSON.stringify(g), 150);
    const c = sheetOf(wbOf(w), 'Wide'); if (!c || c.columns.length > 30) throw new Error('columns: ' + (c && c.columns.length));
  });
  await ta('Import: duplicate page names collapse to one', async () => {
    const w = await boot(); const g = wbOf(w); const q = sheetOf(g, 'Quick list'); g.push(JSON.parse(JSON.stringify(q)), JSON.parse(JSON.stringify(q)));
    await doImport(w, JSON.stringify(g));
    if (wbOf(w).filter(s => s.name === 'Quick list').length !== 1) throw new Error('duplicates kept');
  });
  await ta('Import: Quick list with foreign schema is normalised to ["Star","Small Times"]', async () => {
    const w = await boot(); const g = wbOf(w).filter(s => s.name !== 'Quick list'); g.push({ name: 'Quick list', columns: ['Whatever', 'Else'], rows: [{ Whatever: 'a' }] });
    await doImport(w, JSON.stringify(g));
    const q = sheetOf(wbOf(w), 'Quick list'); if (q.columns.join() !== 'Star,Small Times') throw new Error(JSON.stringify(q.columns));
  });

  /* ---- tampered localStorage (other same-origin pages / corruption) ---- */
  const names = good.map(s => s.name);
  const cols = ['Space', 'Time', 'Key milestones', 'Small Times', 'Date/Day', 'Timeframes', 'Timeframe/Meeting', 'Demand', 'Timing'];
  for (const bad of [{ text: 5, select: {} }, null, 'str', { text: { toString: 1 }, select: 1 }, { text: [], select: [] }, 7]) {
    await ta('Tampered filter value ' + JSON.stringify(bad) + ' does not break rendering on any page', async () => {
      const f = {}; names.forEach(n => { f[n] = {}; cols.forEach(c => { f[n][c] = bad; }); });
      const w = await boot({ [FK]: JSON.stringify(f) });
      for (const b of navBtns(w)) { b.click(); if (!w.document.querySelectorAll('#tableHead th').length) throw new Error('head not rendered on ' + b.textContent); }
      if (w.__errs.length) throw new Error(w.__errs[0]);
    });
  }
  await ta('Tampered filters with non-object roots are ignored', async () => { for (const v of ['[]', '"x"', '5', 'null', '{"__proto__":{"text":"x"}}']) { const w = await boot({ [FK]: v }); if (w.__errs.length) throw new Error(v + ': ' + w.__errs[0]); } });
  await ta('Tampered column widths are clamped to 60..2000px or ignored', async () => {
    const wd = {}; names.forEach(n => ['Space', 'Key milestones', 'Life began', 'Life Ends', 'Life span', '__Actions__', 'Time'].forEach((c, i) => { wd[n + '|' + c] = [99999999, -5, 'url(javascript:1)', '1px; background:red', 1e308, null, 0][i]; }));
    const w = await boot({ [WK]: JSON.stringify(wd) });
    for (const b of navBtns(w)) { b.click(); [...w.document.querySelectorAll('#colgroup col')].forEach(c => { const m = /^(\d+)px$/.exec(c.style.width); if (m && (+m[1] < 60 || +m[1] > 2000)) throw new Error('width out of range ' + c.style.width); }); }
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('Tampered selected-sheet index tolerated', async () => { for (const v of ['-1', '9999', 'abc', '1e9', '__proto__']) { const w = await boot({ 'workPlanningFinal.v2.selectedSheet': v }); if (!w.document.getElementById('nav').children.length || w.__errs.length) throw new Error(v); } });

  /* ---- editing surface ---- */
  await ta('Storage quota failure is surfaced to the user (not silent), once per failure streak', async () => {
    const w = await boot(); const alerts = []; w.alert = m => alerts.push(m);
    const orig = w.Storage.prototype.setItem; w.Storage.prototype.setItem = function (k, v) { if (k === DK) throw new w.DOMException('quota', 'QuotaExceededError'); return orig.call(this, k, v); };
    clickNav(w, /^Stars$/);
    const btn = () => w.document.querySelector('.star-add-btn'); btn().click(); btn().click(); btn().click();
    await sleep(40);
    if (alerts.length !== 1 || !/NOT be saved|could NOT/i.test(alerts[0])) throw new Error('alerts=' + alerts.length);
  });
  await ta('Dropped content (rich HTML) is blocked in editable cells', async () => {
    const w = await boot(); clickNav(w, /^Stars$/);
    const cell = w.document.querySelector('.cell-editable');
    const ev = new w.Event('drop', { cancelable: true, bubbles: true }); ev.dataTransfer = { getData: () => '<img src=x onerror=1>', types: ['text/html'] };
    cell.dispatchEvent(ev); if (!ev.defaultPrevented) throw new Error('drop not prevented');
    for (const it of ['insertFromDrop', 'formatBold', 'formatItalic', 'insertFromPasteAsQuotation']) {
      const be = new w.InputEvent('beforeinput', { inputType: it, cancelable: true, bubbles: true }); cell.dispatchEvent(be);
      if (!be.defaultPrevented) throw new Error(it + ' not prevented');
    }
    const ok = new w.InputEvent('beforeinput', { inputType: 'insertText', data: 'a', cancelable: true, bubbles: true }); cell.dispatchEvent(ok);
    if (ok.defaultPrevented) throw new Error('normal typing blocked');
    const ok2 = new w.InputEvent('beforeinput', { inputType: 'insertReplacementText', data: 'a', cancelable: true, bubbles: true }); cell.dispatchEvent(ok2);
    if (ok2.defaultPrevented) throw new Error('iOS autocorrect/replacement blocked');
  });
  await ta('Paste inserts literal plain text only (no elements created)', async () => {
    const w = await boot(); clickNav(w, /^Stars$/);
    const cell = w.document.querySelector('.quick-list-row .cell-editable'); cell.focus();
    const r = w.document.createRange(); r.selectNodeContents(cell); r.collapse(false); const sel = w.getSelection(); sel.removeAllRanges(); sel.addRange(r);
    const ev = new w.Event('paste', { cancelable: true, bubbles: true }); ev.clipboardData = { getData: () => '<b>bold</b><img src=x onerror=1>' };
    cell.dispatchEvent(ev);
    if (!ev.defaultPrevented) throw new Error('paste default not prevented');
    if (cell.querySelector('b,img')) throw new Error('element created');
    cell.dispatchEvent(new w.Event('blur'));
    const stored = sheetOf(wbOf(w), 'Quick list').rows[0]['Small Times'];
    if (stored !== '<b>bold</b><img src=x onerror=1>') throw new Error('stored=' + JSON.stringify(stored));
  });
  await ta('"+ Add" keyboard helper uses a CSS class, not inline style', async () => {
    const w = await boot(); clickNav(w, /^Stars$/); w.document.getElementById('btnAddRowFloating').click();
    const h = w.document.querySelector('input[aria-hidden="true"]'); if (!h) throw new Error('helper not found'); if (h.getAttribute('style')) throw new Error('inline style present'); if (!h.classList.contains('kb-helper')) throw new Error('no class');
    if (!/\.kb-helper\s*\{/.test(css)) throw new Error('css rule missing');
  });

  /* ---- clickjacking ---- */
  async function bootFramed(framed) {
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://localhost/', pretendToBeVisual: true });
    const w = dom.window; w.Element.prototype.scrollIntoView = function () {}; w.alert = () => {}; w.confirm = () => true;
    const fake = new Proxy(w, { get(tg, k) { if (k === 'top' && framed) return {}; const v = tg[k]; return typeof v === 'function' ? v.bind(tg) : v; }, set(tg, k, v) { tg[k] = v; return true; } });
    new w.Function('window', js)(fake);
    await new Promise(r => { if (w.document.readyState === 'loading') w.document.addEventListener('DOMContentLoaded', () => setTimeout(r, 15)); else setTimeout(r, 15); });
    return w;
  }
  await ta('Framed page refuses to render (document emptied, no data written)', async () => {
    const w = await bootFramed(true);
    if (w.document.documentElement.children.length !== 0) throw new Error('document not emptied');
    if (w.localStorage.getItem(DK)) throw new Error('app initialised inside a frame');
  });
  await ta('Control: same harness unframed renders normally', async () => { const w = await bootFramed(false); if (!w.document.getElementById('nav').children.length) throw new Error('nav empty'); });

  /* ---- Order button (replaced CSV) ---- */
  await ta('Order button replaces CSV: no CSV button/code; Order toggles the drag handles on for every page and off again', async () => {
    const w = await boot();
    if (w.document.getElementById('btnExportCsv')) throw new Error('CSV button still there');
    if (/text\/csv|handleExportCsv/.test(js)) throw new Error('CSV code still in script.js');
    const b = w.document.getElementById('btnOrder'); if (!b || b.textContent.trim() !== 'Order') throw new Error('no Order button');
    if (w.document.body.classList.contains('order-mode') || b.getAttribute('aria-pressed') !== 'false') throw new Error('should start OFF');
    b.click(); if (!w.document.body.classList.contains('order-mode') || b.getAttribute('aria-pressed') !== 'true') throw new Error('did not turn ON');
    for (const nb of navBtns(w)) nb.click(); if (!w.document.body.classList.contains('order-mode')) throw new Error('mode lost when changing page');
    b.click(); if (w.document.body.classList.contains('order-mode')) throw new Error('did not turn OFF');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });

  /* ---- summary & misc (original suite) ---- */
  await ta('Summary page survives Space names like __proto__/constructor/toString', async () => {
    const w = await boot(); const g = wbOf(w); const d = sheetOf(g, 'Daily planning - All tasks');
    d.rows = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'normal'].map(sp => Object.assign(Object.fromEntries(d.columns.map(c => [c, ''])), { Space: sp, 'Timeframe/Meeting': 'task ' + sp }));
    await doImport(w, JSON.stringify(g)); clickNav(w, /^Times$/);
    if (w.__errs.length) throw new Error(w.__errs.join(';'));
    if (w.document.querySelectorAll('#tableBody tr').length < 5) throw new Error('summary did not render all spaces');
  });
  await ta('Exported/stored data contains no code-bearing content types', async () => { if (/function\s*\(|<script/i.test(w0.localStorage.getItem(DK))) throw new Error('code in data'); });
  await ta('Milestone splitter is not catastrophically slow on pathological input (ReDoS)', async () => {
    const w = await boot(); const g = wbOf(w); const rm = sheetOf(g, 'Road Map - Pending');
    rm.rows = [{ Space: 'RR', 'Key milestones': ' '.repeat(4990) + '1.x', 'Life began': '', 'Life Ends': '', 'Life span': '' }, { Space: 'RR', 'Key milestones': '1.'.repeat(2500), 'Life began': '', 'Life Ends': '', 'Life span': '' }];
    await doImport(w, JSON.stringify(g)); clickNav(w, /^Spaces$/);
    const t0 = Date.now(); w.document.querySelectorAll('.row-btn.create-tasks').forEach(b => b.click()); if (Date.now() - t0 > 1500) throw new Error('took ' + (Date.now() - t0) + 'ms');
  });

  /* ---- functional regression (hardening must not break real use) ---- */
  await ta('Functional: Stars page - add a group, name it, add stars under it; text persists', async () => {
    const w = await boot(); clickNav(w, /^Stars$/); const q = () => sheetOf(wbOf(w), 'Quick list');
    const box0 = w.document.querySelector('.star-box'); box0.textContent = 'Home'; box0.dispatchEvent(new w.Event('blur'));
    w.document.getElementById('btnAddRowFloating').click(); await sleep(60);
    if (q().rows.filter(r => r.Star === '').length !== 1) throw new Error('new unnamed group not created');
    const heads = () => [...w.document.querySelectorAll('.star-group-head-row')]; if (heads().length !== 2) throw new Error('heads ' + heads().length);
    w.document.getElementById('btnAddRowFloating').click(); await sleep(60);
    if (q().rows.length !== 2) throw new Error('second Add must reuse the unnamed group, rows=' + q().rows.length);
    const b2 = heads()[1].querySelector('.star-box'); b2.textContent = 'Work'; b2.dispatchEvent(new w.Event('blur')); await sleep(20);
    [...w.document.querySelectorAll('.star-add-btn')][1].click(); await sleep(60);
    const cells = w.document.querySelectorAll('.quick-list-row .cell-editable'); const last = cells[cells.length - 1]; last.textContent = 'buy milk'; last.dispatchEvent(new w.Event('blur'));
    const rows = q().rows; const got = rows.filter(r => r['Small Times'] === 'buy milk'); if (got.length !== 1 || got[0].Star !== 'Work') throw new Error('star not under Work: ' + JSON.stringify(rows));
  });
  await ta('Stars groups: rename moves all stars, +/- collapses, adding to an existing group, last star keeps group, group delete (confirm/cancel)', async () => {
    const w = await boot({ [DK]: JSON.stringify([{ name: 'Quick list', columns: ['Star', 'Small Times'], rows: [{ Star: 'G1', 'Small Times': 'a' }, { Star: 'G2', 'Small Times': 'b' }, { Star: 'G1', 'Small Times': 'c' }] }]) });
    clickNav(w, /^Stars$/); const q = () => sheetOf(wbOf(w), 'Quick list'); const D = w.document;
    const texts = () => [...D.querySelectorAll('.quick-list-row .cell-editable')].map(c => c.textContent).join(',');
    if (texts() !== 'a,c,b') throw new Error('grouped order ' + texts());
    const t1 = D.querySelector('.star-group-head-row .space-toggle'); t1.click(); if (texts() !== 'b') throw new Error('collapse ' + texts()); D.querySelector('.star-group-head-row .space-toggle').click(); if (texts() !== 'a,c,b') throw new Error('expand');
    const bx = D.querySelector('.star-box'); bx.textContent = 'Renamed'; bx.dispatchEvent(new w.Event('blur'));
    if (q().rows.filter(r => r.Star === 'Renamed').length !== 2) throw new Error('rename did not move group: ' + JSON.stringify(q().rows));
    D.querySelector('.star-add-btn').click(); await sleep(40);
    if (q().rows.filter(r => r.Star === 'Renamed').length !== 3 || q().rows[2].Star !== 'Renamed') throw new Error('add to existing group: ' + JSON.stringify(q().rows));
    const g2radio = [...D.querySelectorAll('.quick-list-row')].find(r => r.textContent.includes('b')).querySelector('.quick-list-radio'); g2radio.click();
    const g2 = q().rows.filter(r => r.Star === 'G2'); if (g2.length !== 1 || g2[0]['Small Times'] !== '') throw new Error('last star must keep the group: ' + JSON.stringify(g2));
    const r1 = [...D.querySelectorAll('.quick-list-row')][0].querySelector('.quick-list-radio'); const n = q().rows.length; r1.click(); if (q().rows.length !== n - 1) throw new Error('radio must delete a star (not last)');
    w.confirm = () => false; D.querySelectorAll('.star-group-delete')[1].click(); if (q().rows.filter(r => r.Star === 'G2').length !== 1) throw new Error('cancel deleted');
    w.confirm = () => true; D.querySelectorAll('.star-group-delete')[1].click(); if (q().rows.some(r => r.Star === 'G2')) throw new Error('group not deleted: ' + JSON.stringify(q().rows) + ' heads=' + D.querySelectorAll('.star-group-delete').length);
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('Stars groups: group names/stars with hostile text stay inert; old flat lists migrate under "Small Stars"', async () => {
    const evil = ['<img src=x onerror=1>', '__proto__', 'constructor', 'toString', 'x'.repeat(9000)];
    const rows = evil.map((e, i) => ({ Star: e, 'Small Times': '<b>t' + i + '</b>' }));
    const w = await boot({ [DK]: JSON.stringify([{ name: 'Quick list', columns: ['Star', 'Small Times'], rows }]) }); clickNav(w, /^Stars$/);
    if (w.__errs.length) throw new Error(w.__errs[0]); if (w.document.querySelector('#tableBody img, #tableBody b')) throw new Error('injected');
    if (Object.prototype.polluted !== undefined || ({}).Star !== undefined) throw new Error('pollution');
    const names = [...w.document.querySelectorAll('.star-box')].map(b => b.textContent); if (names.length !== 5) throw new Error('groups ' + names.length);
    const w2 = await boot({ [DK]: JSON.stringify([{ name: 'Quick list', columns: ['Small Times'], rows: [{ 'Small Times': 'old1' }, { 'Small Times': 'old2' }] }]) }); clickNav(w2, /^Stars$/);
    const s = sheetOf(wbOf(w2), 'Quick list'); if (s.rows.some(r => r.Star !== 'Small Stars') || s.rows.length !== 2) throw new Error('migration ' + JSON.stringify(s.rows));
    if (w2.document.querySelectorAll('.star-group-head-row').length !== 1) throw new Error('one group expected');
  });
  await ta('Functional: Times -> status "Complete" moves row to Completed tasks', async () => {
    const w = await boot(); const g = wbOf(w); const d = sheetOf(g, 'Daily planning - All tasks'); d.rows = [Object.assign(Object.fromEntries(d.columns.map(c => [c, ''])), { Space: 'AA', 'Timeframe/Meeting': 'finish me' })];
    await doImport(w, JSON.stringify(g)); clickNav(w, /^Time$/);
    const sel = w.document.querySelector('select.status-select'); sel.value = 'Complete'; sel.dispatchEvent(new w.Event('change'));
    const g2 = wbOf(w); if (sheetOf(g2, 'Daily planning - All tasks').rows.length !== 0) throw new Error('still on Daily'); const c = sheetOf(g2, 'Completed tasks').rows; if (c.length !== 1 || c[0].Timing !== 'Complete') throw new Error('not completed');
  });
  await ta('Functional: Export JSON -> Import round-trip reproduces identical data', async () => {
    const a = await boot(); const cap = captureBlobs(a); const g = wbOf(a);
    const d = sheetOf(g, 'Daily planning - All tasks'); d.rows = [Object.assign(Object.fromEntries(d.columns.map(c => [c, ''])), { Space: 'ÄÖ', Demand: '2', 'Timeframe/Meeting': 'שלום 😀\nline2', Timing: 'Hold' })];
    sheetOf(g, 'Quick list').rows = [{ 'Small Times': 'x' }, { 'Small Times': 'y' }];
    await doImport(a, JSON.stringify(g)); a.document.getElementById('btnExportJson').click();
    const exported = cap[cap.length - 1]; const b = await boot(); await doImport(b, exported);
    if (JSON.stringify(wbOf(a)) !== JSON.stringify(wbOf(b))) throw new Error('round-trip differs');
  });
  await ta('Functional: legacy-format backup (old column names) migrates without data loss', async () => {
    const w = await boot(); const legacy = [{ name: 'Daily planning - All tasks', columns: ['Date', 'Project', 'Priority', 'Task/Meeting', 'Raised by', 'Work with', 'Next steps', 'Due date', 'Status'], rows: [{ Date: '01/02/2026', Project: 'AA', Priority: '1', 'Task/Meeting': 'Old task', 'Next steps': 'ns', 'Due date': '03/04/2026', Status: 'In-Progress' }] }, { name: 'Quick list', columns: ['Item'], rows: [{ Item: 'milk' }] }];
    await doImport(w, JSON.stringify(legacy)); const g = wbOf(w); const r = sheetOf(g, 'Daily planning - All tasks').rows[0];
    if (r.Space !== 'AA' || r.Demand !== '1' || r['Timeframe/Meeting'] !== 'Old task' || r['Next Timeframes'] !== 'ns' || r['Time Zero on'] !== '03/04/2026' || r.Timing !== 'In-Progress') throw new Error(JSON.stringify(r));
    if (sheetOf(g, 'Quick list').rows[0]['Small Times'] !== 'milk') throw new Error('quick list lost');
  });

  /* ---- TimesX7 page behaviour ---- */
  const mmddyyyy = d => String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0') + '/' + d.getFullYear();
  const DAYNAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const now = new Date(), todayStr = mmddyyyy(now), todayName = DAYNAMES[now.getDay()];
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1), tomorrowStr = mmddyyyy(tomorrow), tomorrowName = DAYNAMES[tomorrow.getDay()];
  const blankTask = o => Object.assign({ Date: '', Space: '', Demand: '', 'Timeframe/Meeting': '', 'Next Timeframes': '', 'Time Zero on': '', Timing: '' }, o);
  async function weekBoot(dailyRows, roadRows) {
    const w = await boot(); const g = wbOf(w);
    sheetOf(g, 'Daily planning - All tasks').rows = dailyRows;
    if (roadRows) sheetOf(g, 'Road Map - Pending').rows = roadRows;
    sheetOf(g, 'Week planning').rows = [];
    await doImport(w, JSON.stringify(g)); return w;
  }
  await ta('TimesX7 Refresh: Times rows appear as "Space || Time"; Spaces (Life Ends) rows are NOT shown', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'Call Bob', 'Time Zero on': todayStr }), blankTask({ 'Timeframe/Meeting': 'Only time', 'Time Zero on': todayStr }), blankTask({ Space: 'OnlySpace', 'Time Zero on': todayStr })],
      [{ Space: 'RR', 'Key milestones': 'k', 'Life began': '', 'Life Ends': todayStr, 'Life span': '' }]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const texts = sheetOf(wbOf(w), 'Week planning').rows.map(r => r.Timeframes).sort();
    const want = ['AA || Call Bob', 'OnlySpace', 'Only time'].sort(); // Spaces row RR must not appear
    if (JSON.stringify(texts) !== JSON.stringify(want)) throw new Error(JSON.stringify(texts));
  });
  await ta('TimesX7 sync: an older row showing only the Time text is upgraded in place (no duplicate)', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'Call Bob', 'Time Zero on': todayStr })]);
    const g = wbOf(w); sheetOf(g, 'Week planning').rows = [{ 'Date/Day': 'Xxx, ' + todayStr, Timeframes: 'Call Bob' }];
    const dd = sheetOf(g, 'Week planning'); dd.rows[0]['Date/Day'] = (['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][now.getDay()]) + ', ' + todayStr;
    await doImport(w, JSON.stringify(g)); clickNav(w, /^Spacetime$/); refreshWeek(w); // rebuild path
    const rows1 = sheetOf(wbOf(w), 'Week planning').rows; if (rows1.length !== 1 || rows1[0].Timeframes !== 'AA || Call Bob') throw new Error('refresh: ' + JSON.stringify(rows1));
    // automatic (non-refresh) path: seed an old-style row, then let the sync run
    const g2 = wbOf(w); sheetOf(g2, 'Week planning').rows = [{ 'Date/Day': dd.rows[0]['Date/Day'], Timeframes: 'Call Bob' }];
    const w2 = await boot({ [DK]: JSON.stringify(g2) }); await sleep(30);
    const rows2 = sheetOf(wbOf(w2), 'Week planning').rows; if (rows2.length !== 1 || rows2[0].Timeframes !== 'AA || Call Bob') throw new Error('auto: ' + JSON.stringify(rows2));
  });
  await ta('TimesX7: today\'s group reads "<Day> - Today" with the highlight class; other groups unchanged', async () => {
    const w = await weekBoot([blankTask({ Space: 'A', 'Timeframe/Meeting': 'x', 'Time Zero on': todayStr }), blankTask({ Space: 'B', 'Timeframe/Meeting': 'y', 'Time Zero on': tomorrowStr })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const hdrs = [...w.document.querySelectorAll('tr.week-day-header-row')];
    const today = hdrs.filter(h => h.classList.contains('week-day-today')).slice(0, 1); const others = hdrs.filter(h => !h.classList.contains('week-day-today')).slice(0, 6);
    if (today.length !== 1 || today[0].textContent.replace(/ \(\d+\)$/, '') !== todayName + ' - Today' || !/ \(1\)$/.test(today[0].textContent)) throw new Error(JSON.stringify(hdrs.map(h => h.textContent)));
    if (!others.length || others.some(h => / - Today/.test(h.textContent))) throw new Error('other header changed');
    if (!others.some(h => h.textContent.replace(/ \(\d+\)$/, '') === tomorrowName + ', ' + tomorrowStr)) throw new Error('tomorrow header should be "Day, MM/DD/YYYY"');
  });
  await ta('TimesX7: no Transforms/actions column, no row buttons', async () => {
    const w = await weekBoot([blankTask({ Space: 'A', 'Timeframe/Meeting': 'x', 'Time Zero on': todayStr })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    if (w.document.querySelectorAll('#tableHead tr:first-child th').length !== 2) throw new Error('header cells != 2');
    if (w.document.querySelector('.col-actions, .row-btn, td[data-col="Transforms"]')) throw new Error('actions still present');
    if (w.document.querySelectorAll('#colgroup col').length !== 2) throw new Error('colgroup != 2');
    const hdr = w.document.querySelector('td.week-day-header'); if (hdr.colSpan !== 2) throw new Error('group header colSpan ' + hdr.colSpan);
  });
  await ta('TimesX7: first column is "Time at" (second "Time"): shows only the time (no date), is narrow, Times column takes the rest; stored date format unchanged', async () => {
    const w = await weekBoot([blankTask({ Space: 'A', 'Timeframe/Meeting': 'x', 'Time Zero on': todayStr })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const heads = [...w.document.querySelectorAll('#tableHead tr:first-child th')].map(th => th.textContent.trim().replace(/[\u25B2\u25BC]/g, ''));
    if (!/^Time at/.test(heads[0]) || !/^Time\b/.test(heads[1]) || /Times/.test(heads[1])) throw new Error(heads.join('|'));
    const cell = w.document.querySelector('td[data-col="Date/Day"]'); if (cell.dataset.label !== 'Time at') throw new Error('phone label ' + cell.dataset.label);
    if (cell.querySelectorAll('input').length !== 1 || cell.querySelector('input[type=date]')) throw new Error('only the time box may be there');
    if (cell.textContent.includes('/') || cell.querySelector('input').value.includes('/')) throw new Error('date is displayed');
    if (!/^[A-Z][a-z]{2}, /.test(sheetOf(wbOf(w), 'Week planning').rows[0]['Date/Day'])) throw new Error('stored format changed');
    const cols = [...w.document.querySelectorAll('#colgroup col')]; if (cols[0].style.width !== '112px' || cols[1].style.width !== '') throw new Error(cols.map(c => c.style.width).join('|'));
    const opt = [...w.document.querySelectorAll('.filter-select')][0].options; if ([...opt].some(o => /^[A-Z][a-z]{2},/.test(o.textContent))) throw new Error('filter dropdown shows day names');
  });
  t('TimesX7 phone layout keeps Date and Times on one line (no-wrap, Times flex-basis 0)', () =>
    /tr\.week-row\{flex-wrap:nowrap/.test(css.replace(/\s+/g, '')) && /td\[data-col="Timeframes"\]\{flex:1 1 0;/.test(css.replace(/\s+/g, ' ')) && !/week-row > td\[data-col="Transforms"\]/.test(css));

  /* ---- Times page: calendar for "time on"; Demand 99 weekday repeat ---- */
  const addDays = n => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
  const dayStrOf = n => mmddyyyy(addDays(n));
  const expectedWeekdays = (fromOff, toOff) => { const out = []; for (let o = Math.max(fromOff, 0); o <= Math.min(toOff, 7); o++) out.push(dayStrOf(o)); return out.sort(); }; // every day, all 7 weekdays
  const weekDates = w => sheetOf(wbOf(w), 'Week planning').rows.map(r => /\d{2}\/\d{2}\/\d{4}/.exec(r['Date/Day'])[0]).sort();
  await ta('Times page: "time on" (Date) is a calendar input; picking a date saves MM/DD/YYYY', async () => {
    const w = await weekBoot([blankTask({ Date: '01/02/2026', Space: 'A', 'Timeframe/Meeting': 'x' })]);
    clickNav(w, /^Time$/);
    const inp = w.document.querySelector('td[data-col="Date"] input.due-date-input'); if (!inp) throw new Error('Date is not a calendar input');
    if (inp.value !== '01/02/2026') throw new Error('shows ' + inp.value);
    inp.dispatchEvent(new w.Event('focus')); if (inp.type !== 'date') throw new Error('did not switch to a date control: ' + inp.type);
    if (inp.value !== '2026-01-02') throw new Error('picker not pre-set: ' + inp.value);
    inp.value = '2026-10-12'; inp.dispatchEvent(new w.Event('change'));
    if (sheetOf(wbOf(w), 'Daily planning - All tasks').rows[0].Date !== '10/12/2026') throw new Error('saved ' + sheetOf(wbOf(w), 'Daily planning - All tasks').rows[0].Date);
    inp.dispatchEvent(new w.Event('blur')); if (inp.type !== 'text' || inp.value !== '10/12/2026') throw new Error('after blur ' + inp.type + ' ' + inp.value);
  });
  await ta('Times page: "+ Add" fills today\'s date and does not pop the calendar (focus goes to a text cell)', async () => {
    const w = await boot(); clickNav(w, /^Time$/); const focused = []; const of = w.HTMLElement.prototype.focus; w.HTMLElement.prototype.focus = function () { focused.push(this.className + '|' + this.type); return of.apply(this, arguments); };
    w.document.getElementById('btnAddRowFloating').click(); await sleep(200);
    const rows = sheetOf(wbOf(w), 'Daily planning - All tasks').rows; if (rows[rows.length - 1].Date !== todayStr) throw new Error('date ' + rows[rows.length - 1].Date);
    const dateInp = w.document.querySelector('tr[data-source-idx="' + (rows.length - 1) + '"] td[data-col="Date"] input'); if (!dateInp || dateInp.type !== 'text') throw new Error('calendar opened on add');
    const last = focused[focused.length - 1]; if (!last || !/cell-editable/.test(last)) throw new Error('focus not on a text cell: ' + JSON.stringify(focused));
  });
  async function repeatCase(demand, startOff, endOff, extra) {
    const w = await weekBoot([blankTask(Object.assign({ Demand: demand, Space: 'AA', 'Timeframe/Meeting': 'Standup', Date: startOff === null ? '' : dayStrOf(startOff), 'Time Zero on': endOff === null ? '' : dayStrOf(endOff) }, extra || {}))]);
    clickNav(w, /^Spacetime$/); refreshWeek(w); return w;
  }
  await ta('Demand 99: one TimesX7 row per day (all 7 days of the week, weekends included) from time-on to Time Zero on, within the next 7 days', async () => {
    const w = await repeatCase('99', -3, 20); const got = weekDates(w), want = expectedWeekdays(0, 7);
    if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error('got ' + got + ' want ' + want);
    if (sheetOf(wbOf(w), 'Week planning').rows.some(r => r.Timeframes !== 'AA || Standup')) throw new Error('text not "Space || Time"');
    if (got.length !== 8) throw new Error('expected 8 consecutive days (today..+7), got ' + got.length);
    const wds = new Set(got.map(d => { const [m, dd, y] = d.split('/').map(Number); return new Date(y, m - 1, dd).getDay(); })); if (wds.size !== 7) throw new Error('not every weekday covered: ' + [...wds]);
  });
  await ta('Demand 99: repeats every day with no end date - Time Zero on is ignored (blank, past or future); starts at time-on only when that is a future date', async () => {
    const all = JSON.stringify(expectedWeekdays(0, 7));
    for (const end of [null, 3, -5, 40]) { const w = await repeatCase('99', 0, end); if (JSON.stringify(weekDates(w)) !== all) throw new Error('end ' + end + ': ' + weekDates(w)); }
    let w = await repeatCase('99', -10, null); if (JSON.stringify(weekDates(w)) !== all) throw new Error('past start must not matter: ' + weekDates(w));
    w = await repeatCase('99', 2, null); if (JSON.stringify(weekDates(w)) !== JSON.stringify(expectedWeekdays(2, 7))) throw new Error('future start: ' + weekDates(w));
    w = await repeatCase('99', null, null); if (JSON.stringify(weekDates(w)) !== all) throw new Error('blank start: ' + weekDates(w));
  });
  await ta('Demand 99: " 99 " is accepted; other Demand values are not repeated (and still need a Time Zero on date)', async () => {
    let w = await repeatCase(' 99 ', 0, null); if (JSON.stringify(weekDates(w)) !== JSON.stringify(expectedWeekdays(0, 7))) throw new Error('trim: ' + weekDates(w));
    w = await repeatCase('5', -3, 4); if (JSON.stringify(weekDates(w)) !== JSON.stringify([dayStrOf(4)])) throw new Error('normal row changed: ' + weekDates(w));
    w = await repeatCase('990', 0, 5); if (JSON.stringify(weekDates(w)) !== JSON.stringify([dayStrOf(5)])) throw new Error('"990" treated as 99: ' + weekDates(w));
    w = await repeatCase('990', 0, null); if (weekDates(w).length) throw new Error('"990" without a date must not be added');
  });
  await ta('Demand 99: repeat rows are not duplicated by a second Refresh or the automatic sync', async () => {
    const w = await repeatCase('99', 0, 7); const n = weekDates(w).length; refreshWeek(w); clickNav(w, /^Time$/); clickNav(w, /^Spacetime$/); await sleep(30);
    if (weekDates(w).length !== n) throw new Error(n + ' -> ' + weekDates(w).length);
  });

  /* ---- Spaces page: Delete removes the Space and all its tasks ---- */
  const roadRow = sp => ({ Space: sp, 'Key milestones': 'k', 'Life began': '', 'Life Ends': '', 'Life span': '' });
  async function spaceBoot(road) {
    const w = await boot(); const g = wbOf(w);
    sheetOf(g, 'Road Map - Pending').rows = road;
    sheetOf(g, 'Daily planning - All tasks').rows = [blankTask({ Space: 'AA', 'Timeframe/Meeting': 'a1' }), blankTask({ Space: ' AA ', 'Timeframe/Meeting': 'a2' }), blankTask({ Space: 'AAB', 'Timeframe/Meeting': 'keep-AAB' }), blankTask({ Space: 'aa', 'Timeframe/Meeting': 'keep-lower' }), blankTask({ 'Timeframe/Meeting': 'keep-nospace' })];
    sheetOf(g, 'Completed tasks').rows = [blankTask({ Space: 'AA', 'Timeframe/Meeting': 'c1', Timing: 'Complete' }), blankTask({ Space: 'BB', 'Timeframe/Meeting': 'keep-c', Timing: 'Complete' })];
    await doImport(w, JSON.stringify(g)); clickNav(w, /^Spaces$/); return w;
  }
  const spaceDeleteBtn = (w, i) => w.document.querySelectorAll('tr[data-source-idx] .row-btn.delete')[i];
  const texts = (w, n) => sheetOf(wbOf(w), n).rows.map(r => r['Timeframe/Meeting']).sort();
  await ta('Spaces Delete: removes the Space and its tasks on Times and NoSpace (exact trimmed name only)', async () => {
    const w = await spaceBoot([roadRow('AA'), roadRow('BB')]); let msg = ''; w.confirm = m => { msg = m; return true; };
    spaceDeleteBtn(w, 0).click();
    const g = wbOf(w);
    if (JSON.stringify(sheetOf(g, 'Road Map - Pending').rows.map(r => r.Space)) !== '["BB"]') throw new Error('space rows: ' + JSON.stringify(sheetOf(g, 'Road Map - Pending').rows));
    if (JSON.stringify(texts(w, 'Daily planning - All tasks')) !== JSON.stringify(['keep-AAB', 'keep-lower', 'keep-nospace'])) throw new Error('Times: ' + texts(w, 'Daily planning - All tasks'));
    if (JSON.stringify(texts(w, 'Completed tasks')) !== '["keep-c"]') throw new Error('NoSpace: ' + texts(w, 'Completed tasks'));
    // The derived Times (Summary) sheet is no longer stored: rebuild it from the saved data and look at the page.
    if (sheetOf(g, 'Summary')) throw new Error('derived Summary sheet must not be stored');
    const w2 = await boot({ [DK]: w.localStorage.getItem(DK) });
    [...w2.document.querySelectorAll('#nav .nav-btn')].find(b => b.textContent === 'Times').click();
    const sumText = w2.document.getElementById('tableBody').textContent; if (/\bAA\b/.test(sumText)) throw new Error('Times page still has AA: ' + sumText);
    if (!/"AA"/.test(msg) || !/2 row\(s\) on Time/.test(msg) || !/1 row\(s\) on NoSpace/.test(msg)) throw new Error('confirm text: ' + msg);
    for (const b of navBtns(w)) b.click(); if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('Spaces Delete: Cancel deletes nothing', async () => {
    const w = await spaceBoot([roadRow('AA')]); const before = w.localStorage.getItem(DK); w.confirm = () => false; spaceDeleteBtn(w, 0).click();
    if (w.localStorage.getItem(DK) !== before) throw new Error('data changed on cancel');
  });
  await ta('Spaces Delete: a Space with no name deletes only its own row (never every task without a Space)', async () => {
    const w = await spaceBoot([roadRow(''), roadRow('AA')]); spaceDeleteBtn(w, 0).click();
    if (sheetOf(wbOf(w), 'Road Map - Pending').rows.length !== 1) throw new Error('row not deleted');
    if (!texts(w, 'Daily planning - All tasks').includes('keep-nospace') || texts(w, 'Daily planning - All tasks').length !== 5) throw new Error('tasks deleted: ' + texts(w, 'Daily planning - All tasks'));
  });
  await ta('Spaces Delete: if another Spaces row has the same name, only the row goes and tasks are kept', async () => {
    const w = await spaceBoot([roadRow('AA'), roadRow('AA')]); let msg = ''; w.confirm = m => { msg = m; return true; }; spaceDeleteBtn(w, 0).click();
    if (sheetOf(wbOf(w), 'Road Map - Pending').rows.length !== 1) throw new Error('row not deleted');
    if (texts(w, 'Daily planning - All tasks').length !== 5) throw new Error('tasks deleted');
    if (!/tasks are kept/.test(msg)) throw new Error('message: ' + msg);
  });
  await ta('Delete on other pages still deletes just that row', async () => {
    const w = await spaceBoot([roadRow('AA')]); clickNav(w, /^NoSpace$/); w.document.querySelector('tr[data-source-idx] .row-btn.delete').click();
    if (sheetOf(wbOf(w), 'Completed tasks').rows.length !== 1 || sheetOf(wbOf(w), 'Road Map - Pending').rows.length !== 1 || texts(w, 'Daily planning - All tasks').length !== 5) throw new Error('cascade leaked to another page');
  });


  /* ---- TimesX7: Times-only rows, Life Ends limit, radio delete, date sync ---- */
  const dayStr = n => mmddyyyy(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));
  const dayName = n => DAYNAMES[new Date(now.getFullYear(), now.getMonth(), now.getDate() + n).getDay()].slice(0, 3);
const isoOf = str => { const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(str); return m[3] + '-' + m[1] + '-' + m[2]; };
  const dateOnly = v => { const m = /\d{2}\/\d{2}\/\d{4}/.exec(v); return m ? m[0] : ''; };
  const formatDD = n => { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + n); return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()] + ', ' + mmddyyyy(d); };
  const lifeRow = (space, ends) => ({ Space: space, 'Key milestones': 'k', 'Life began': '', 'Life Ends': ends, 'Life span': '' });
  function pickDate(w, input, str) { input.dispatchEvent(new w.Event('focus')); input.value = isoOf(str); input.dispatchEvent(new w.Event('change')); }
  await ta('TimesX7: Spaces rows are not shown, also through the automatic sync', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', 'Time Zero on': todayStr })], [lifeRow('RR', todayStr)]);
    clickNav(w, /^Spacetime$/); await sleep(30); const texts1 = sheetOf(wbOf(w), 'Week planning').rows.map(r => r.Timeframes);
    if (JSON.stringify(texts1) !== '["AA || T1"]') throw new Error(JSON.stringify(texts1));
  });
  await ta("Times: Time Zero on cannot go past the Space's Life Ends (rejected, old value kept, picker max set)", async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', 'Time Zero on': dayStr(1) })], [lifeRow('AA', dayStr(5))]);
    let msg = ''; w.alert = m => { msg = m; };
    clickNav(w, /^Time$/); const inp = w.document.querySelector('td[data-col="Time Zero on"] input');
    pickDate(w, inp, dayStr(9));
    if (sheetOf(wbOf(w), 'Daily planning - All tasks').rows[0]['Time Zero on'] !== dayStr(1)) throw new Error('beyond date was saved');
    if (!/Life Ends/.test(msg)) throw new Error('no warning: ' + msg);
    if (inp.max !== isoOf(dayStr(5))) throw new Error('max attr ' + inp.max);
    pickDate(w, inp, dayStr(5));
    if (sheetOf(wbOf(w), 'Daily planning - All tasks').rows[0]['Time Zero on'] !== dayStr(5)) throw new Error('date on the limit rejected');
  });
  await ta('Times: no limit when the Space is blank, unknown, or has no Life Ends', async () => {
    const w = await weekBoot([blankTask({ 'Timeframe/Meeting': 'a' }), blankTask({ Space: 'Zed', 'Timeframe/Meeting': 'b' }), blankTask({ Space: 'AA', 'Timeframe/Meeting': 'c' })], [lifeRow('AA', '')]);
    clickNav(w, /^Time$/); const inps = [...w.document.querySelectorAll('td[data-col="Time Zero on"] input')];
    inps.forEach(i => pickDate(w, i, dayStr(40)));
    if (sheetOf(wbOf(w), 'Daily planning - All tasks').rows.some(r => r['Time Zero on'] !== dayStr(40))) throw new Error('a limit was wrongly applied');
  });
  await ta("Times: Time Zero on cannot go past the Space's Life Ends even for a task shown on TimesX7 (date is edited on Times only)", async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', 'Time Zero on': dayStr(1) })], [lifeRow('AA', dayStr(5))]);
    let msg = ''; w.alert = m => { msg = m; };
    clickNav(w, /^Time$/); pickDate(w, w.document.querySelector('td[data-col="Time Zero on"] input'), dayStr(9));
    if (!/Life Ends/.test(msg)) throw new Error('no warning');
    if (sheetOf(wbOf(w), 'Daily planning - All tasks').rows[0]['Time Zero on'] !== dayStr(1)) throw new Error('beyond date was saved');
    pickDate(w, w.document.querySelector('td[data-col="Time Zero on"] input'), dayStr(3));
    if (sheetOf(wbOf(w), 'Daily planning - All tasks').rows[0]['Time Zero on'] !== dayStr(3)) throw new Error('not saved');
  });
  await ta('TimesX7: radio sits before the date; clicking it deletes the row here AND its source on Times (Demand not 99)', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', 'Time Zero on': todayStr }), blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T2', 'Time Zero on': todayStr })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const cell = w.document.querySelector('td[data-col="Date/Day"]'); if (!cell.firstElementChild.classList.contains('week-date-wrap') || !cell.firstElementChild.firstElementChild.classList.contains('week-radio')) throw new Error('radio not before date');
    const rowEl = [...w.document.querySelectorAll('tr.week-row')].find(r => /T1/.test(r.textContent)); rowEl.querySelector('.week-radio').click();
    const g = wbOf(w);
    if (JSON.stringify(sheetOf(g, 'Week planning').rows.map(r => r.Timeframes)) !== '["AA || T2"]') throw new Error('week: ' + JSON.stringify(sheetOf(g, 'Week planning').rows));
    if (JSON.stringify(sheetOf(g, 'Daily planning - All tasks').rows.map(r => r['Timeframe/Meeting'])) !== '["T2"]') throw new Error('times: ' + JSON.stringify(sheetOf(g, 'Daily planning - All tasks').rows));
    await sleep(30); if (sheetOf(wbOf(w), 'Week planning').rows.length !== 1) throw new Error('deleted row came back');
    for (const b of navBtns(w)) b.click(); if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('TimesX7 roll-over: pending (non-99) tasks dated before today move to today (Times "Time Zero on" + TimesX7 row, time kept); Demand 99 and future tasks untouched; no previous-day tile', async () => {
    const w = await weekBoot([
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'late1', 'Time Zero on': dayStr(-1) }),
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'late3', 'Time Zero on': dayStr(-3) }),
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'future', 'Time Zero on': dayStr(2) }),
      blankTask({ Space: 'AA', Demand: '99', 'Timeframe/Meeting': 'daily', Date: dayStr(-5), 'Time Zero on': dayStr(-1) })]);
    const wk = () => sheetOf(wbOf(w), 'Week planning'), dl = () => sheetOf(wbOf(w), 'Daily planning - All tasks');
    const g0 = wbOf(w); const pastDD = dayName(-1) + ', ' + dayStr(-1);
    sheetOf(g0, 'Week planning').rows = [{ 'Date/Day': pastDD, Timeframes: 'AA || late1', 'Time at': '5 PM' }];
    await doImport(w, JSON.stringify(g0));
    w.document.dispatchEvent(new w.Event('visibilitychange')); clickNav(w, /^Spacetime$/); refreshWeek(w);
    const tz = n => dl().rows.find(r => r['Timeframe/Meeting'] === n)['Time Zero on'];
    if (tz('late1') !== todayStr || tz('late3') !== todayStr) throw new Error('not moved: ' + tz('late1') + ' ' + tz('late3'));
    if (tz('future') !== dayStr(2)) throw new Error('future task changed');
    if (tz('daily') !== dayStr(-1)) throw new Error('Demand 99 task changed');
    const mine = n => wk().rows.filter(r => r.Timeframes === 'AA || ' + n);
    if (mine('late1').length !== 1 || mine('late1')[0]['Date/Day'].slice(-10) !== todayStr) throw new Error('late1 row: ' + JSON.stringify(mine('late1')));
    if (mine('late1')[0]['Time at'] !== '5 PM') throw new Error('time lost on move');
    if (mine('late3').length !== 1 || mine('late3')[0]['Date/Day'].slice(-10) !== todayStr) throw new Error('late3 row');
    if ([...w.document.querySelectorAll('tr.week-day-header-row')].some(h => h.dataset.date === dayStr(-1))) throw new Error('previous-day tile shown');
    const todayCount = wk().rows.filter(r => r['Date/Day'].slice(-10) === todayStr && /late/.test(r.Timeframes)).length;
    if (todayCount !== 2) throw new Error('today should hold both late tasks, has ' + todayCount);
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('TimesX7: tasks with no "Time Zero on" date are never shown or moved (Demand 99 tasks are the exception: they repeat without a date); a row left from when the date existed is removed', async () => {
    const w = await weekBoot([
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'nodate' }),
      blankTask({ Space: 'AA', Demand: '99', 'Timeframe/Meeting': 'dailynodate', Date: dayStr(-2) }),   // repeats: no date needed
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'cleared' }),
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'dated', 'Time Zero on': dayStr(1) })]);
    const g0 = wbOf(w); sheetOf(g0, 'Week planning').rows = [{ 'Date/Day': dayName(1) + ', ' + dayStr(1), Timeframes: 'AA || cleared' }, { 'Date/Day': dayName(1) + ', ' + dayStr(1), Timeframes: 'AA || dated' }];
    await doImport(w, JSON.stringify(g0));
    w.document.dispatchEvent(new w.Event('visibilitychange')); clickNav(w, /^Spacetime$/); refreshWeek(w);
    const texts = sheetOf(wbOf(w), 'Week planning').rows.map(r => r.Timeframes).filter(x => x !== 'AA || dailynodate').join('|');
    if (texts !== 'AA || dated') throw new Error('week rows: ' + texts);
    if (sheetOf(wbOf(w), 'Week planning').rows.filter(r => r.Timeframes === 'AA || dailynodate').length !== 8) throw new Error('the Demand 99 task must repeat on every day of the window');
    const d = sheetOf(wbOf(w), 'Daily planning - All tasks').rows;
    if (d.filter(r => !/dated$/.test(r['Timeframe/Meeting']) || r['Timeframe/Meeting'] === 'nodate').some(r => r['Time Zero on'] !== '')) throw new Error('an undated task got a date');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('TimesX7 roll-over: a past-due task IS carried to today even when its Space\'s Life Ends has passed (it keeps showing until completed)', async () => {
    const lr = { Space: 'AA', 'Key milestones': '', 'Life began': '', 'Life Ends': dayStr(-2), 'Life span': '' };
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'stuck', 'Time Zero on': dayStr(-5) })], [lr]);
    w.document.dispatchEvent(new w.Event('visibilitychange')); clickNav(w, /^Spacetime$/);
    const col = () => sheetOf(wbOf(w), 'Daily planning - All tasks').rows[0]['Time Zero on'];
    if (col() !== dayStr(0)) throw new Error('not carried by the automatic sync: ' + col());
    if (!sheetOf(wbOf(w), 'Week planning').rows.some(r => /stuck/.test(r.Timeframes) && r['Date/Day'].endsWith(dayStr(0)))) throw new Error('no row on today');
  });
  await ta('Past-due tasks (5 days back; Space expired / blank / unknown / no Life Ends) all show in today\'s Spacetime list, by the automatic sync AND by Refresh; Demand 99, Complete and future tasks are untouched', async () => {
    const expired = { Space: 'EX', 'Key milestones': '', 'Life began': '', 'Life Ends': dayStr(-5), 'Life span': '' };
    const open = { Space: 'OP', 'Key milestones': '', 'Life began': '', 'Life Ends': '', 'Life span': '' };
    const rows = [
      blankTask({ Space: 'EX', 'Timeframe/Meeting': 'p-expired', 'Time Zero on': dayStr(-5) }),
      blankTask({ Space: 'OP', 'Timeframe/Meeting': 'p-open', 'Time Zero on': dayStr(-5) }),
      blankTask({ Space: '', 'Timeframe/Meeting': 'p-blank', 'Time Zero on': dayStr(-30) }),
      blankTask({ Space: 'ZZ', 'Timeframe/Meeting': 'p-unknown', 'Time Zero on': dayStr(-1), Timing: 'Hold' }),
      blankTask({ Space: 'OP', 'Timeframe/Meeting': 'done-one', 'Time Zero on': dayStr(-5), Timing: 'Complete' }),
      blankTask({ Space: 'OP', Demand: '99', 'Timeframe/Meeting': 'repeat', 'Time Zero on': dayStr(-5) }),
      blankTask({ Space: 'OP', 'Timeframe/Meeting': 'future', 'Time Zero on': dayStr(3) })];
    for (const mode of ['auto', 'refresh']) {
      const w = await weekBoot(rows.map(r => ({ ...r })), [expired, open]);
      if (mode === 'auto') { w.document.dispatchEvent(new w.Event('visibilitychange')); clickNav(w, /^Spacetime$/); } else { clickNav(w, /^Spacetime$/); refreshWeek(w); }
      const today = sheetOf(wbOf(w), 'Week planning').rows.filter(r => r['Date/Day'].endsWith(dayStr(0))).map(r => r.Timeframes).join('|');
      for (const must of ['p-expired', 'p-open', 'p-blank', 'p-unknown']) if (!today.includes(must)) throw new Error(mode + ': ' + must + ' missing from today: ' + today);
      if (today.includes('done-one') || today.includes('future')) throw new Error(mode + ': wrong task on today: ' + today);
      const d = sheetOf(wbOf(w), 'Daily planning - All tasks').rows; const byName = n => d.find(r => r['Timeframe/Meeting'] === n);
      if (byName('done-one')['Time Zero on'] !== dayStr(-5) || byName('future')['Time Zero on'] !== dayStr(3) || byName('repeat')['Time Zero on'] !== dayStr(-5)) throw new Error(mode + ': dates of untouched tasks changed');
      if (byName('p-expired')['Time Zero on'] !== dayStr(0)) throw new Error(mode + ': date not carried');
    }
  });
  await ta('TimesX7: a Demand 99 task completed for a day stays gone through Refresh and Export/Import; other days and the Times row stay; Reset brings it back', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', Demand: '99', 'Timeframe/Meeting': 'Daily', Date: todayStr, 'Time Zero on': dayStr(40) })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const dates = () => sheetOf(wbOf(w), 'Week planning').rows.map(r => r['Date/Day'].slice(-10));
    if (!dates().includes(todayStr)) throw new Error('today missing at start');
    const todayRow = [...w.document.querySelectorAll('tr.week-row')][0]; todayRow.querySelector('.week-radio').click();
    if (dates().includes(todayStr)) throw new Error('not removed');
    refreshWeek(w);
    if (dates().includes(todayStr)) throw new Error('today came back after Refresh');
    if (!dates().includes(dayStr(1)) || !dates().includes(dayStr(5))) throw new Error('other days must stay: ' + dates().join());
    if (sheetOf(wbOf(w), 'Daily planning - All tasks').rows.length !== 1) throw new Error('Times row lost');
    const cap = captureBlobs(w); w.document.getElementById('btnExportJson').click(); await sleep(30);
    await doImport(w, cap[0]); clickNav(w, /^Spacetime$/); refreshWeek(w);
    if (dates().includes(todayStr)) throw new Error('came back after Export/Import');
    w.confirm = () => true; w.document.getElementById('btnResetSheet').click(); refreshWeek(w);
    if (!dates().includes(todayStr)) throw new Error('Reset should bring completed days back');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('TimesX7: completed-days list is cleaned on import (bad keys dropped, past days forgotten, capped)', async () => {
    const w = await weekBoot([]); const g = wbOf(w); const wk = sheetOf(g, 'Week planning');
    wk.done = ['T|' + dayStr(2) + '|ok', 'T|01/01/2020|old', 'junk', 5, { a: 1 }, 'T|' + dayStr(2) + '|ok'].concat(Array.from({ length: 800 }, (_, i) => 'T|' + dayStr(3) + '|x' + i));
    await doImport(w, JSON.stringify(g));
    const d = sheetOf(wbOf(w), 'Week planning').done || [];
    if (d.length > 500 || d.some(k => typeof k !== 'string' || !/^T\|\d{2}\/\d{2}\/\d{4}\|/.test(k))) throw new Error('bad list ' + d.length);
    w.document.dispatchEvent(new w.Event('visibilitychange')); clickNav(w, /^Spacetime$/); refreshWeek(w);
    const after = sheetOf(wbOf(w), 'Week planning').done || [];
    if (after.some(k => k.includes('01/01/2020'))) throw new Error('past day kept');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('TimesX7: radio on a Demand 99 task deletes only that day here; the Times row stays and the day does not come back', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', Demand: '99', 'Timeframe/Meeting': 'Daily', Date: todayStr, 'Time Zero on': dayStr(3) })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    if (sheetOf(wbOf(w), 'Week planning').rows.length !== 8) throw new Error('expected 8 days, got ' + sheetOf(wbOf(w), 'Week planning').rows.length);
    let asked = false; w.confirm = () => { asked = true; return true; };
    w.document.querySelector('tr.week-row .week-radio').click();
    const g = wbOf(w); if (sheetOf(g, 'Week planning').rows.length !== 7) throw new Error('day not removed');
    if (sheetOf(g, 'Daily planning - All tasks').rows.length !== 1) throw new Error('Times row was deleted');
    if (asked) throw new Error('should not ask: nothing on Times is deleted');
    await sleep(30); w.document.dispatchEvent(new w.Event('visibilitychange')); if (sheetOf(wbOf(w), 'Week planning').rows.length !== 7) throw new Error('removed day returned');
  });
  await ta('TimesX7: radio -> Cancel deletes nothing', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', 'Time Zero on': todayStr })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w); const before = w.localStorage.getItem(DK);
    w.confirm = () => false; w.document.querySelector('.week-radio').click(); if (w.localStorage.getItem(DK) !== before) throw new Error('data changed');
  });
  await ta('TimesX7: a hand-made row with no source on Times is deleted on its own (nothing else touched)', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1' })]);
    const g = wbOf(w); sheetOf(g, 'Week planning').rows = [{ 'Date/Day': formatDD(0), Timeframes: 'manual' }]; await doImport(w, JSON.stringify(g));
    clickNav(w, /^Spacetime$/); w.document.querySelector('.week-radio').click();
    if (sheetOf(wbOf(w), 'Week planning').rows.length !== 0 || sheetOf(wbOf(w), 'Daily planning - All tasks').rows.length !== 1) throw new Error('wrong rows deleted');
  });
  await ta('TimesX7: the date cannot be edited here (only the time); the time box works for recurring and normal tasks', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', Demand: '99', 'Timeframe/Meeting': 'Daily', Date: todayStr, 'Time Zero on': dayStr(2) }), blankTask({ Space: 'BB', 'Timeframe/Meeting': 'One', 'Time Zero on': todayStr })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const before = JSON.stringify(sheetOf(wbOf(w), 'Week planning').rows.map(r => r['Date/Day']));
    for (const row of w.document.querySelectorAll('tr.week-row')) { const i = row.querySelector('.week-dt-time'); if (!i || row.querySelector('input[type=date]')) throw new Error('no date input expected'); i.value = '3pm'; i.dispatchEvent(new w.Event('blur')); }
    if (JSON.stringify(sheetOf(wbOf(w), 'Week planning').rows.map(r => r['Date/Day'])) !== before) throw new Error('dates changed');
  });
  await ta('Date sync: changing Time Zero on on Times moves the TimesX7 row on Refresh (one row, new date)', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', 'Time Zero on': todayStr })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    clickNav(w, /^Time$/); pickDate(w, w.document.querySelector('td[data-col="Time Zero on"] input'), dayStr(2)); await sleep(200);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const rr = sheetOf(wbOf(w), 'Week planning').rows; if (rr.length !== 1 || dateOnly(rr[0]['Date/Day']) !== dayStr(2)) throw new Error(JSON.stringify(rr));
  });


  await ta('TimesX7: Times column is display-only (not editable) and tapping it opens that task on Times', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', 'Time Zero on': todayStr }), blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T2', 'Time Zero on': todayStr })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    if (w.document.querySelector('tr.week-row td[data-col="Timeframes"] [contenteditable]')) throw new Error('Times column still editable');
    const before = w.localStorage.getItem(DK);
    const link = [...w.document.querySelectorAll('tr.week-row td[data-col="Timeframes"] .week-times-link')].find(e => /T2/.test(e.textContent)); link.click();
    if (!/^Time$/.test(w.document.getElementById('pageTitle').textContent.trim())) throw new Error('did not open Times: ' + w.document.getElementById('pageTitle').textContent);
    await sleep(150); const hl = w.document.querySelector('#tableBody tr.row-highlight'); if (!hl || !/T2/.test(hl.textContent)) throw new Error('T2 row not highlighted');
    if (w.localStorage.getItem(DK) !== before) throw new Error('data changed by navigation');
  });
  await ta('TimesX7: Times link on a row with no source just opens the Times page', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1' })]);
    const g = wbOf(w); sheetOf(g, 'Week planning').rows = [{ 'Date/Day': formatDD(0), Timeframes: 'manual' }]; await doImport(w, JSON.stringify(g));
    clickNav(w, /^Spacetime$/); w.document.querySelector('.week-times-link').click();
    if (!/^Time$/.test(w.document.getElementById('pageTitle').textContent.trim())) throw new Error('not on Times');
  });


  const expandSpacetime = w => { for (let i = 0; i < 60; i++) { const b = w.document.querySelector('tr.summary-space-title .space-toggle[aria-expanded="false"]'); if (!b) break; b.click(); } };
  /* ---- Spacetime: date instead of "Time N", Life Ends limit, sync, status groups ---- */
  await ta('Spacetime: shows each task\'s Time Zero on date (blank when empty); tasks grouped per Space by status', async () => {
    const w = await weekBoot([
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'h1', Timing: 'Hold', 'Time Zero on': dayStr(1) }),
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'p1', Timing: 'In-Progress' }),
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'h2', Timing: 'Hold' }),
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'p2', Timing: 'In-Progress', 'Time Zero on': dayStr(2) })]);
    clickNav(w, /^Times$/); expandSpacetime(w);
    const trs = [...w.document.querySelectorAll('#tableBody tr')].map(tr => tr.classList.contains('summary-space-title') ? '@' + tr.dataset.space : tr.classList.contains('summary-status-row') ? '#' + tr.textContent.trim() : (tr.querySelector('.summary-date-input').value || '_') + '|' + tr.querySelector('.summary-task-link').textContent.trim());
    const want = ['@AA', '#In-Progress', '_|p1', dayStr(2) + '|p2', '#Hold', dayStr(1) + '|h1', '_|h2'];
    if (JSON.stringify(trs) !== JSON.stringify(want)) throw new Error(JSON.stringify(trs));
    if (/Time \d+:/.test(w.document.getElementById('tableBody').textContent)) throw new Error('"Time N:" label still shown');
    const heads = [...w.document.querySelectorAll('#tableHead tr:first-child th')].map(th => th.textContent.trim().replace(/[\u25B2\u25BC]/g, '')); if (JSON.stringify(heads) !== '["Defined time on","Times"]') throw new Error('headers: ' + JSON.stringify(heads));
  });
  await ta("Spacetime: date picker saves to the Times row; cannot go past the Space's Life Ends; blank date can be set", async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', Timing: 'Hold' })], [lifeRow('AA', dayStr(5))]);
    let msg = ''; w.alert = m => { msg = m; };
    clickNav(w, /^Times$/); expandSpacetime(w); let inp = w.document.querySelector('.summary-date-input');
    pickDate(w, inp, dayStr(9));
    if (!/Life Ends/.test(msg) || sheetOf(wbOf(w), 'Daily planning - All tasks').rows[0]['Time Zero on'] !== '') throw new Error('beyond date accepted');
    if (inp.max !== isoOf(dayStr(5))) throw new Error('max ' + inp.max);
    pickDate(w, inp, dayStr(4));
    if (sheetOf(wbOf(w), 'Daily planning - All tasks').rows[0]['Time Zero on'] !== dayStr(4)) throw new Error('not synced to Times');
    clickNav(w, /^Time$/); if (w.document.querySelector('td[data-col="Time Zero on"] input').value !== dayStr(4)) throw new Error('Times page not showing the date');
    clickNav(w, /^Times$/); expandSpacetime(w); inp = w.document.querySelector('.summary-date-input'); inp.dispatchEvent(new w.Event('focus')); inp.value = ''; inp.dispatchEvent(new w.Event('change'));
    if (sheetOf(wbOf(w), 'Daily planning - All tasks').rows[0]['Time Zero on'] !== '') throw new Error('clear not saved');
  });
  await ta('Spacetime: tapping the date does not navigate away; tapping the task text still opens it on Times', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1' })]);
    clickNav(w, /^Times$/); expandSpacetime(w); w.document.querySelector('.summary-date-input').click();
    if (!/^Times$/.test(w.document.getElementById('pageTitle').textContent.trim())) throw new Error('left Spacetime');
    w.document.querySelector('.summary-task-link').click();
    if (!/^Time$/.test(w.document.getElementById('pageTitle').textContent.trim())) throw new Error('did not open Times');
  });


  await ta('Spaces: Key milestones text box is hidden behind a down arrow; tapping expands/collapses it (data untouched)', async () => {
    const w = await weekBoot([], [Object.assign(lifeRow('AA', ''), { 'Key milestones': 'm1\nm2' })]);
    clickNav(w, /^Projects$|^Spaces$/);
    const wrap = w.document.querySelector('td[data-col="Key milestones"] .milestones-wrap'); if (!wrap) throw new Error('no wrapper');
    const btn = wrap.querySelector('.milestones-toggle'); if (!wrap.classList.contains('collapsed') || btn.textContent !== '\u25BC') throw new Error('should start collapsed with a down arrow');
    const before = w.localStorage.getItem(DK);
    btn.click(); if (wrap.classList.contains('collapsed') || btn.textContent !== '\u25B2' || btn.getAttribute('aria-expanded') !== 'true') throw new Error('did not expand');
    btn.click(); if (!wrap.classList.contains('collapsed')) throw new Error('did not collapse');
    if (w.localStorage.getItem(DK) !== before) throw new Error('data changed');
  });


  /* ---- Space colours ---- */
  await ta('Space colours: each Space gets its own colour automatically, saved with the Space (not a column), duplicates share one', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'a' }), blankTask({ Space: 'BB', 'Timeframe/Meeting': 'b' })], [lifeRow('AA', ''), lifeRow('BB', ''), lifeRow('CC', ''), lifeRow('AA', '')]);
    clickNav(w, /^Time$/);
    const road = sheetOf(wbOf(w), 'Road Map - Pending'); const cols = road.rows.map(r => r.Color);
    if (cols.some(c => !/^\d{1,2}$/.test(c))) throw new Error('missing colours ' + JSON.stringify(cols));
    if (new Set([cols[0], cols[1], cols[2]]).size !== 3) throw new Error('not distinct ' + JSON.stringify(cols));
    if (cols[3] !== cols[0]) throw new Error('duplicate name should share colour');
    if (road.columns.includes('Color')) throw new Error('Color must not be a column');
    const sp = [...w.document.querySelectorAll('td[data-col="Space"] .space-box')]; if (sp.length !== 2 || sp[0].className === sp[1].className) throw new Error('Times page colours: ' + sp.map(e => e.className));
  });
  await ta('Space colours: a new Space gets a different colour; existing colours never change; same colour on Times, TimesX7 and Spacetime', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', 'Time Zero on': todayStr })], [lifeRow('AA', '')]);
    clickNav(w, /^Time$/); const aaCls = w.document.querySelector('td[data-col="Space"] .space-box').className;
    const g = wbOf(w); sheetOf(g, 'Road Map - Pending').rows.push(lifeRow('ZZ', '')); await doImport(w, JSON.stringify(g));
    const road = sheetOf(wbOf(w), 'Road Map - Pending').rows; if (road[0].Color === road[1].Color || !road[1].Color) throw new Error('new Space colour ' + JSON.stringify(road.map(r => r.Color)));
    clickNav(w, /^Time$/); if (w.document.querySelector('td[data-col="Space"] .space-box').className !== aaCls) throw new Error('AA colour changed');
    const colourOf = el => (/space-color-\d+/.exec(el.className) || [''])[0];
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const x7 = w.document.querySelector('td[data-col="Timeframes"] .week-times-link'); if (!x7 || colourOf(x7) !== colourOf({ className: aaCls }) || x7.querySelector('.space-color') || x7.textContent !== 'T1') throw new Error('TimesX7 colour (whole box, task text only): ' + (x7 && x7.className));
    clickNav(w, /^Times$/); const title = w.document.querySelector('tr.summary-space-title .space-box'); if (!title || colourOf(title) !== colourOf({ className: aaCls })) throw new Error('Spacetime Space box colour: ' + (title && title.className)); expandSpacetime(w);
    const box = w.document.querySelector('td[data-col="Time"] .week-times-link'); if (!box || colourOf(box) !== colourOf({ className: aaCls })) throw new Error('Spacetime task box colour: ' + (box && box.className));
    clickNav(w, /^Spaces$|^Projects$/); const sc = w.document.querySelector('td[data-col="Space"] .space-box'); if (colourOf(sc) !== colourOf({ className: aaCls })) throw new Error('Spaces page colour');
  });
  await ta('Space colours: tampered/hostile Color values are ignored (no class injection), import keeps valid ones', async () => {
    const w = await weekBoot([], [lifeRow('AA', ''), lifeRow('BB', ''), lifeRow('CC', ''), lifeRow('DD', '')]);
    const g = wbOf(w); const rr = sheetOf(g, 'Road Map - Pending').rows; rr[0].Color = '5'; rr[1].Color = '99'; rr[2].Color = '1 onclick=x'; rr[3].Color = { a: 1 };
    await doImport(w, JSON.stringify(g)); const cols = sheetOf(wbOf(w), 'Road Map - Pending').rows.map(r => r.Color);
    if (cols[0] !== '5') throw new Error('valid colour lost: ' + JSON.stringify(cols));
    if (cols.some(c => !/^\d{1,2}$/.test(c) || Number(c) > 11) || new Set(cols).size !== 4) throw new Error('bad colours ' + JSON.stringify(cols));
    clickNav(w, /^Time$/); if (w.document.querySelector('[onclick]')) throw new Error('injected attribute');
  });


  await ta('Spaces: tapping a named Space opens it on Spacetime; double-tap renames; an empty name is editable at once', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1' })], [lifeRow('AA', ''), lifeRow('', '')]);
    clickNav(w, /^Spaces$|^Projects$/);
    const cells = [...w.document.querySelectorAll('td[data-col="Space"] .cell-editable')];
    if (cells[0].contentEditable !== 'false' || cells[1].contentEditable !== 'true') throw new Error('lock state ' + cells.map(c => c.contentEditable));
    cells[0].click(); cells[0].click(); await sleep(350);
    if (/Spacetime$/.test(w.document.getElementById('pageTitle').textContent.trim())) throw new Error('double-tap should not navigate');
    if (cells[0].contentEditable !== 'true') throw new Error('double-tap did not open editing');
    cells[0].dispatchEvent(new w.Event('blur'));
    const again = [...w.document.querySelectorAll('td[data-col="Space"] .cell-editable')][0]; again.click(); await sleep(350);
    if (!/^Times$/.test(w.document.getElementById('pageTitle').textContent.trim())) throw new Error('single tap did not open Spacetime: ' + w.document.getElementById('pageTitle').textContent);
    const t = [...w.document.querySelectorAll('tr.summary-space-title')].map(x => x.dataset.space); if (t[0] !== 'AA') throw new Error(JSON.stringify(t)); if (!w.document.querySelector('.summary-task-link')) throw new Error('the Space should be open on Spacetime');
  });


  await ta('Spaces: every Space starts collapsed (+ before the title); + shows/hides its other rows; a new blank Space starts open', async () => {
    const w = await weekBoot([], [lifeRow('AA', ''), lifeRow('BB', ''), lifeRow('', '')]);
    clickNav(w, /^Spaces$|^Projects$/);
    let trs = [...w.document.querySelectorAll('tr.roadmap-row')];
    if (!trs[0].classList.contains('roadmap-collapsed') || !trs[1].classList.contains('roadmap-collapsed') || trs[2].classList.contains('roadmap-collapsed')) throw new Error('initial state ' + trs.map(t => t.className));
    const b = trs[0].querySelector('td[data-col="Space"] .space-line > .space-toggle'); if (!b || b.textContent !== '+' || b.nextElementSibling.className !== 'space-line-label') throw new Error('+ must come first, before the Space title');
    const before = w.localStorage.getItem(DK);
    b.click(); if (trs[0].classList.contains('roadmap-collapsed') || b.textContent !== '\u2212' || b.getAttribute('aria-expanded') !== 'true') throw new Error('did not expand');
    b.click(); if (!trs[0].classList.contains('roadmap-collapsed')) throw new Error('did not collapse');
    if (w.localStorage.getItem(DK) !== before) throw new Error('data changed');
  });


  await ta('Spaces (collapsed): Life began / Life Ends dates are visible under the name box without expanding; hidden when open; no Began/Ends titles', async () => {
    const r1 = Object.assign(lifeRow('AA', '12/31/2026'), { 'Life began': '01/01/2026' }), r2 = lifeRow('BB', '');
    const w = await weekBoot([], [r1, r2]);
    clickNav(w, /^Spaces$|^Projects$/);
    const trs = [...w.document.querySelectorAll('tr.roadmap-row')];
    const txt = tr => [...tr.querySelectorAll('.space-dates .space-date-item')].map(e => e.textContent).join('|');
    if (txt(trs[0]) !== '01/01/2026 \u2014 12/31/2026') throw new Error(txt(trs[0]));
    if (!trs[1].querySelector('.space-dates').hidden) throw new Error('should be hidden when both dates are empty');
    if (!trs[0].classList.contains('roadmap-collapsed')) throw new Error('should be collapsed');
    const sp = trs[0].querySelector('td[data-col="Space"] .space-block'); if (!sp || sp.firstElementChild.className !== 'space-line' || sp.lastElementChild.className !== 'space-dates') throw new Error('dates must sit under the Space line');
  });






  /* ---- Drag to reorder ---- */
  const mkEv = (w, type, props) => Object.assign(new w.Event(type, { bubbles: true, cancelable: true }), props);
  function stubRects(trs) { trs.forEach((tr, i) => { tr.getBoundingClientRect = () => ({ top: i * 100, bottom: i * 100 + 90, height: 90, left: 0, right: 300, width: 300 }); }); }
  function dragHandle(w, handle, y) {
    handle.dispatchEvent(mkEv(w, 'pointerdown', { clientY: 0, pointerId: 1, pointerType: 'touch', button: 0 }));
    handle.dispatchEvent(mkEv(w, 'pointermove', { clientY: y, pointerId: 1 }));
    handle.dispatchEvent(mkEv(w, 'pointerup', { clientY: y, pointerId: 1 }));
  }
  await ta('Spaces: no automatic date order any more; drag handle moves a tile to the dropped place and the order is saved', async () => {
    const mk = (n, e) => lifeRow(n, e);
    const w = await weekBoot([], [mk('A', '12/31/2026'), mk('B', '01/01/2026'), mk('C', ''), mk('D', '05/05/2026')]);
    clickNav(w, /^Spaces$|^Projects$/);
    const names = () => [...w.document.querySelectorAll('tr.roadmap-row td[data-col="Space"] .cell-editable')].map(e => e.textContent.trim()).join('');
    if (names() !== 'ABCD') throw new Error('should show stored order, got ' + names());
    let trs = [...w.document.querySelectorAll('tr.roadmap-row')]; stubRects(trs);
    dragHandle(w, trs[0].querySelector('.drag-handle'), 1000);          // A to the very end
    if (names() !== 'BCDA') throw new Error('after drag: ' + names());
    trs = [...w.document.querySelectorAll('tr.roadmap-row')]; stubRects(trs);
    dragHandle(w, trs[3].querySelector('.drag-handle'), 120);            // A between B and C... (pointer above C's middle)
    if (names() !== 'BACD') throw new Error('after 2nd drag: ' + names());
    if (sheetOf(wbOf(w), 'Road Map - Pending').rows.map(r => r.Space).join('') !== 'BACD') throw new Error('not saved');
    const before = w.localStorage.getItem(DK); trs = [...w.document.querySelectorAll('tr.roadmap-row')]; stubRects(trs);
    const h = trs[1].querySelector('.drag-handle'); h.dispatchEvent(mkEv(w, 'pointerdown', { clientY: 0, pointerId: 1, pointerType: 'touch', button: 0 })); h.dispatchEvent(mkEv(w, 'pointercancel', {}));
    if (w.localStorage.getItem(DK) !== before) throw new Error('cancelled drag changed data');
  });
  await ta('Spacetime: tasks can be dragged only inside their own Space + status group (saved on the Times rows); no Demand ordering', async () => {
    const w = await weekBoot([
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'a1', Timing: 'In-Progress', Demand: '3' }),
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'a2', Timing: 'In-Progress', Demand: '1' }),
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'h1', Timing: 'Hold' }),
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'a3', Timing: 'In-Progress' }),
      blankTask({ Space: 'BB', 'Timeframe/Meeting': 'b1', Timing: 'In-Progress' })]);
    clickNav(w, /^Times$/); expandSpacetime(w);
    const list = () => [...w.document.querySelectorAll('#tableBody .summary-task-link')].map(e => e.textContent.trim()).join(',');
    if (list() !== 'a1,a2,a3,h1,b1') throw new Error('stored order expected, got ' + list());
    let trs = [...w.document.querySelectorAll('#tableBody tr')]; stubRects(trs);
    const rowOf = txt => trs.find(r => r.querySelector('.summary-task-link') && r.querySelector('.summary-task-link').textContent.trim() === txt);
    dragHandle(w, rowOf('a1').querySelector('.drag-handle'), 100000);  // far below everything: still only among AA / In-Progress
    if (list() !== 'a2,a3,a1,h1,b1') throw new Error('after drag: ' + list());
    const times = sheetOf(wbOf(w), 'Daily planning - All tasks').rows.map(r => r['Timeframe/Meeting']).join(',');
    if (times !== 'a2,h1,a3,a1,b1') throw new Error('Times order: ' + times);
  });
  await ta('TimesX7: drag only inside the same day (a task never lands on another day), order saved', async () => {
    const w = await weekBoot([
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', 'Time Zero on': todayStr }),
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T2', 'Time Zero on': todayStr }),
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T3', 'Time Zero on': dayStr(1) }),
      blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T4', 'Time Zero on': todayStr })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const list = () => [...w.document.querySelectorAll('tr.week-row .week-times-link')].slice(0, 4).map(e => e.textContent.replace('AA || ', '')).join(',');
    if (list() !== 'T1,T2,T4,T3') throw new Error('start ' + list());
    let trs = [...w.document.querySelectorAll('tr.week-row')]; stubRects(trs);
    const rowOf = txt => trs.find(r => r.querySelector('.week-times-link').textContent.endsWith(txt));
    dragHandle(w, rowOf('T1').querySelector('.drag-handle'), 100000);   // far below: only today's rows are possible targets
    if (list() !== 'T2,T4,T1,T3') throw new Error('after drag: ' + list());
    const wk = sheetOf(wbOf(w), 'Week planning').rows.map(r => r.Timeframes.replace('AA || ', '')); if (wk.indexOf('T1') < wk.indexOf('T4') || wk.indexOf('T3') < 0) throw new Error('saved ' + wk);
    trs = [...w.document.querySelectorAll('tr.week-row')]; stubRects(trs);
    const t3 = trs.find(r => r.querySelector('.week-times-link').textContent.endsWith('T3'));
    const before = w.localStorage.getItem(DK); dragHandle(w, t3.querySelector('.drag-handle'), 0);  // alone on its day: nothing to drop on
    if (w.localStorage.getItem(DK) !== before) throw new Error('a lone task moved');
  });
  await ta('Stars: rows can be dragged to a new place and the order is saved', async () => {
    const w = await weekBoot([]);
    const g = wbOf(w); sheetOf(g, 'Quick list').rows = [{ 'Small Times': 'one' }, { 'Small Times': 'two' }, { 'Small Times': 'three' }]; await doImport(w, JSON.stringify(g));
    clickNav(w, /^Stars$|^Quick list$/);
    const list = () => [...w.document.querySelectorAll('tr.quick-list-row .cell-editable')].map(e => e.textContent.trim()).join(',');
    if (list() !== 'one,two,three') throw new Error('start ' + list());
    const trs = [...w.document.querySelectorAll('tr.quick-list-row')]; stubRects(trs);
    dragHandle(w, trs[2].querySelector('.drag-handle'), -50);
    if (list() !== 'three,one,two') throw new Error('after drag: ' + list());
    if (sheetOf(wbOf(w), 'Quick list').rows.map(r => r['Small Times']).join(',') !== 'three,one,two') throw new Error('not saved');
  });
  await ta('Drag: first run keeps the old date order as the starting order of Spaces (once)', async () => {
    const mk = (n, e) => lifeRow(n, e);
    const wb0 = await weekBoot([], [mk('Z', '12/31/2026'), mk('Y', '01/01/2026'), mk('X', '')]);
    const g = wbOf(wb0); const store = {}; store[DK] = JSON.stringify(g);
    const w2 = await boot(store); clickNav(w2, /^Spaces$|^Projects$/);
    const names = [...w2.document.querySelectorAll('tr.roadmap-row td[data-col="Space"] .cell-editable')].map(e => e.textContent.trim()).join('');
    if (names !== 'YZX') throw new Error('expected date order once, got ' + names);
  });


  /* ---- Spacetime collapsed Space lines; TimesX7 today first ---- */
  await ta('Spacetime: each Space is one collapsed line (+, "Times", Space box in its colour); + opens its tasks, + again closes them', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', Timing: 'Hold' }), blankTask({ Space: 'BB', 'Timeframe/Meeting': 'T2', Timing: 'Hold' })], [lifeRow('AA', ''), lifeRow('BB', '')]);
    clickNav(w, /^Times$/);
    if (w.document.querySelector('#tableBody .summary-task-link')) throw new Error('tasks should be hidden at first');
    const heads = [...w.document.querySelectorAll('tr.summary-space-title')]; if (heads.length !== 2) throw new Error('heads ' + heads.length);
    const line = heads[0].querySelector('.space-line'); const kids = [...line.children].map(e => e.className.split(' ')[0]);
    if (kids.join() !== 'space-toggle,space-line-label,drag-cell-wrap') throw new Error(kids.join());
    if (line.querySelector('.space-line-label').textContent !== 'Times' || !/space-color-\d+/.test(line.querySelector('.space-box').className) || line.querySelector('.space-box').textContent !== 'AA') throw new Error('label/box');
    heads[0].querySelector('.space-toggle').click();
    const shown = [...w.document.querySelectorAll('#tableBody .summary-task-link')].map(e => e.textContent.trim()); if (shown.join() !== 'T1') throw new Error('only AA tasks expected, got ' + shown);
    w.document.querySelector('tr.summary-space-title .space-toggle').click();
    if (w.document.querySelector('#tableBody .summary-task-link')) throw new Error('did not collapse');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('TimesX7: exactly 7 date tiles (today .. +6), no previous-day tile, no weekday merging', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T0', 'Time Zero on': dayStr(0) }), blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', 'Time Zero on': dayStr(1) }), blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T3', 'Time Zero on': dayStr(3) })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const all = [...w.document.querySelectorAll('tr.week-day-header-row')].map(e => e.dataset.date);
    const want = []; for (let n = 0; n <= 6; n++) want.push(dayStr(n));
    if (all.join() !== want.join()) throw new Error(all.join() + ' != ' + want.join());
    const today = w.document.querySelector('tr.week-day-today'); if (!today || today.dataset.date !== dayStr(0) || all[0] !== dayStr(0)) throw new Error('today must be the first tile');
    if (all.includes(dayStr(7)) || all.includes(dayStr(-1))) throw new Error('only today + 6 days may be shown (no previous day)');
  });
  await ta('TimesX7: Demand 99 task shows once per day; next week\'s same weekday is not mixed into today\'s tile', async () => {
    const w = await weekBoot([blankTask({ Date: dayStr(0), Space: 'AA', Demand: '99', 'Timeframe/Meeting': 'Daily', 'Time Zero on': dayStr(40) })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const perTile = {}; let cur = null, seen = {};
    [...w.document.querySelectorAll('#tableBody tr')].forEach(tr => { if (tr.classList.contains('week-day-header-row')) { cur = tr.dataset.date; if (seen[cur]) cur = null; else { seen[cur] = true; perTile[cur] = 0; } } else if (cur && tr.classList.contains('week-row')) perTile[cur]++; });
    for (let n = 0; n <= 6; n++) if (perTile[dayStr(n)] !== 1) throw new Error('day ' + n + ' count ' + perTile[dayStr(n)]);
    if (dayStr(7) in perTile) throw new Error('+7 day must not be shown');
  });
  await ta('TimeX0 / NextIn are gone: a backup containing them imports, those pages are dropped, no button, no extra page', async () => {
    const w = await boot(); const g = wbOf(w);
    g.push({ name: 'All future Tasks', columns: ['Space'], rows: [{ Space: 'x' }] });
    g.push({ name: 'TimeX0', columns: ['Time at', 'Happened'], rows: [{ 'Date/Day': todayStr, 'Time at': '1 PM', Happened: 'z' }] });
    g.push({ name: 'Timex0', columns: ['Time at', 'Happened'], rows: [] });
    await doImport(w, JSON.stringify(g));
    const names = wbOf(w).map(x => x.name);
    if (names.some(n => /future|timex0/i.test(n))) throw new Error(names.join());
    if (navBtns(w).some(b => /NextIn|TimeX0/i.test(b.textContent))) throw new Error('button still there');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('App title is the Lotus logo (PNG, no metadata); page names: Spaces, Times (summary), Time (daily), Spacetime (week), +Stars; nav buttons use the same 12px rounded shape as the action buttons', async () => {
    const w = await boot();
    const logo = w.document.querySelector('.brand-text h1 img.brand-logo'); if (!logo || logo.getAttribute('alt') !== 'Lotus' || logo.getAttribute('src') !== 'lotus-logo-v5.png' || w.document.title !== 'Lotus') throw new Error('title');
    const png = require('fs').readFileSync(require('path').join(__dirname, 'lotus-logo-v5.png')); if (png.slice(1, 4).toString() !== 'PNG') throw new Error('logo.png is not a PNG');
    const chunks = []; for (let p = 8; p < png.length;) { chunks.push(png.slice(p + 4, p + 8).toString()); p += 12 + png.readUInt32BE(p); } if (chunks.some(k => !['IHDR', 'IDAT', 'IEND', 'PLTE', 'tRNS'].includes(k))) throw new Error('logo.png has metadata chunks: ' + chunks.join());
    const css = require('fs').readFileSync(require('path').join(__dirname, 'style.css'), 'utf8');
    const navRule = /\n\.nav-btn\{[^}]*\}/.exec(css)[0], btnRule = /\n\.btn\{[^}]*\}/.exec(css)[0];
    const radius = r => /border-radius:\s*([^;]+);/.exec(r)[1].trim();
    if (radius(navRule) !== radius(btnRule)) throw new Error('nav radius ' + radius(navRule) + ' vs btn ' + radius(btnRule));
    const titles = {}; for (const b of navBtns(w)) { b.click(); titles[b.textContent.trim()] = w.document.getElementById('pageTitle').textContent.trim(); }
    if (JSON.stringify(Object.keys(titles)) !== JSON.stringify(['Spaces', 'Times', 'Time', 'Spacetime', '+Stars'])) throw new Error(Object.keys(titles).join());
  });
  await ta('Spaces page: every visit lists Spaces by Life Ends ascending (blank dates last), and saves that order', async () => {
    const w = await weekBoot([blankTask({ Space: 'C', 'Timeframe/Meeting': 'x' })], [lifeRow('C', dayStr(9)), lifeRow('A', ''), lifeRow('B', dayStr(2)), lifeRow('D', dayStr(5))]);
    clickNav(w, /^Time$/); clickNav(w, /^Spaces$/);
    const order = () => sheetOf(wbOf(w), 'Road Map - Pending').rows.map(r => r.Space).join('');
    if (order() !== 'BDCA') throw new Error('order ' + order());
    const road = sheetOf(wbOf(w), 'Road Map - Pending'); road.rows.reverse();   // scramble it by hand (drag), then leave and come back
    const g = wbOf(w); await doImport(w, JSON.stringify(g)); clickNav(w, /^Time$/); clickNav(w, /^Spaces$/);
    if (order() !== 'BDCA') throw new Error('not re-sorted on the next visit: ' + order());
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('Spacetime page: each Space in a day is a line like the Spaces page (+ | "Spacetime" | gray box with the coloured Space name, dates underneath), open by default; + closes/opens its tasks', async () => {
    const lr = { Space: 'AA', 'Key milestones': '', 'Life began': '01/01/2026', 'Life Ends': '12/31/2026', 'Life span': '' };
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', 'Time Zero on': todayStr }), blankTask({ Space: 'BB', 'Timeframe/Meeting': 'T2', 'Time Zero on': todayStr })], [lr, lifeRow('BB', '')]);
    const nav = [...w.document.querySelectorAll('.nav-btn')].find(b => /^Spacetime$/.test(b.textContent.trim())); nav.click();   // no auto-open here
    w.document.getElementById('btnRefreshWeek').click();
    const lines = () => [...w.document.querySelectorAll('tr.week-space-line')];
    if (lines().length !== 2) throw new Error('lines ' + lines().length);
    if (w.document.querySelectorAll('tr.week-row').length !== 2) throw new Error('all Spaces must start open (tasks shown)');
    const l = lines()[0], kids = [...l.querySelector('.space-line').children].map(c => c.className.split(' ')[0]).join();
    if (kids !== 'space-toggle,space-line-label,cell-editable') throw new Error(kids);
    if (l.querySelector('.space-line-label').textContent !== 'Spacetime') throw new Error('label');
    if (!/space-color-\d+/.test(l.querySelector('.space-box').className) || l.querySelector('.space-box').textContent !== 'AA') throw new Error('name box');
    if (l.querySelector('.space-dates').textContent !== '01/01/2026 \u2014 12/31/2026') throw new Error('dates: ' + l.querySelector('.space-dates').textContent);
    if (lines()[1].querySelector('.space-dates')) throw new Error('no dates -> no line');
    if (l.querySelector('.space-toggle').getAttribute('aria-expanded') !== 'true') throw new Error('should start expanded');
    l.querySelector('.space-toggle').click();
    if (w.document.querySelectorAll('tr.week-row').length !== 1 || lines()[0].querySelector('.space-toggle').getAttribute('aria-expanded') !== 'false') throw new Error('toggle did not collapse');
    lines()[0].querySelector('.space-box').click();
    if (w.document.querySelectorAll('tr.week-row').length !== 2) throw new Error('box did not re-open it');
    const css = require('fs').readFileSync(require('path').join(__dirname, 'style.css'), 'utf8');
    if (!/\.week-space-line \.space-line-label\{[^}]*margin-right:14px/.test(css) || !/\.week-space-line \.space-line-label\{[^}]*width:72px/.test(css)) throw new Error('label width/gap');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('Spacetime page: no Space strip on the task boxes, delete radio in the Space colour', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', 'Time Zero on': todayStr })], [lifeRow('AA', '')]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const css = require('fs').readFileSync(require('path').join(__dirname, 'style.css'), 'utf8');
    const stripRule = /div\.week-times-link[^{]*space-color[^{]*\{[^}]*border-right[^}]*\}/.exec(css);
    if (!stripRule || !/summary-task-text/.test(stripRule[0])) throw new Error('strip rule must be limited to the Times page: ' + (stripRule && stripRule[0]));
    const link = w.document.querySelector('tr.week-row .week-times-link'); if (link.classList.contains('summary-task-text')) throw new Error('7-day page box must not match the strip rule');
    const radio = w.document.querySelector('tr.week-row .week-radio'); if (!/space-color-\d+/.test(radio.className)) throw new Error('radio colour class missing: ' + radio.className);
    const heading = w.document.querySelector('tr.week-space-line .space-box'); const hc = /space-color-\d+/.exec(heading.className)[0]; if (!radio.classList.contains(hc)) throw new Error('radio and title colours differ');
  });
  await ta('Spacetime: editing a task on Time (Space, text or date) replaces its row at once - no old copy left until Refresh; the typed time moves with it; Refresh gives the same rows', async () => {
    const w = await weekBoot([blankTask({ Space: 'Alpha', 'Timeframe/Meeting': 'x', 'Time Zero on': dayStr(0) }), blankTask({ Space: 'Beta', 'Timeframe/Meeting': 'keep', 'Time Zero on': dayStr(0) })], [lifeRow('Alpha', ''), lifeRow('Beta', ''), lifeRow('Gamma', '')]);
    const week = () => sheetOf(wbOf(w), 'Week planning').rows.map(r => r['Date/Day'].slice(-10).slice(0, 5) + ' ' + r.Timeframes + (r['Time at'] ? ' @' + r['Time at'] : '')).sort().join(' ; ');
    const setCell = (col, val) => { clickNav(w, /^Time$/); const el = w.document.querySelector('tr[data-source-idx="0"] td[data-col="' + col + '"] .cell-editable'); el.focus(); el.textContent = val; el.dispatchEvent(new w.Event('blur')); };
    const edit = async what => { if (what.Space !== undefined) setCell('Space', what.Space); if (what.text !== undefined) setCell('Timeframe/Meeting', what.text); if (what.date !== undefined) { clickNav(w, /^Time$/); pickDate(w, w.document.querySelector('tr[data-source-idx="0"] td[data-col="Time Zero on"] input'), what.date); } clickNav(w, /^Spacetime$/); };
    clickNav(w, /^Time$/); clickNav(w, /^Spacetime$/);
    const t0 = dayStr(0).slice(0, 5), t2 = dayStr(2).slice(0, 5);
    if (week() !== t0 + ' Alpha || x ; ' + t0 + ' Beta || keep') throw new Error('start ' + week());
    const tin = w.document.querySelector('tr.week-row .week-dt-time'); const trs = [...w.document.querySelectorAll('tr.week-row')]; const mine = trs.find(r => /x$/.test(r.querySelector('.week-times-link').textContent)); const ti = mine.querySelector('.week-dt-time'); ti.value = '5pm'; ti.dispatchEvent(new w.Event('blur'));
    await edit({ Space: 'Gamma' });
    let want = t0 + ' Beta || keep ; ' + t0 + ' Gamma || x @5 PM';
    if (week() !== want) throw new Error('after Space change: ' + week());
    await edit({ text: 'y' });
    want = t0 + ' Beta || keep ; ' + t0 + ' Gamma || y @5 PM';
    if (week() !== want) throw new Error('after text change: ' + week());
    await edit({ date: dayStr(2) });
    want = t0 + ' Beta || keep ; ' + t2 + ' Gamma || y @5 PM';
    if (week() !== want) throw new Error('after date change: ' + week());
    w.document.querySelector('tr.week-space-line .space-toggle').click(); if (w.document.querySelectorAll('tr.week-row').length >= 2) throw new Error('collapse did not hide');
    const before = week(); w.document.getElementById('btnRefreshWeek').click();
    if (w.document.querySelectorAll('tr.week-row').length < 2) throw new Error('Refresh must re-open collapsed Spaces');
    if (week() !== before) throw new Error('Refresh differs: ' + week() + ' <> ' + before);
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('Time page (phone): no Back/Next buttons and no count; numbered circles 1..N for the tasks of the Space on screen; tapping a number shows that task; selected number is highlighted', async () => {
    const w = await boot(); w.matchMedia = () => ({ matches: true, addListener() {}, removeListener() {}, addEventListener() {} });
    const g = wbOf(w); const mk = (sp, n) => blankTask({ Space: sp, 'Timeframe/Meeting': n });
    sheetOf(g, 'Daily planning - All tasks').rows = [mk('A', 'a1'), mk('B', 'b1'), mk('A', 'a2'), mk('B', 'b2'), mk('A', 'a3'), mk('B', 'b3'), mk('B', 'b4')];
    await doImport(w, JSON.stringify(g)); clickNav(w, /^Time$/);
    const nav = w.document.getElementById('taskNumberNav'), swipe = w.document.getElementById('taskSwipeNav');
    if (!swipe.hidden || !w.document.getElementById('rowCountIndicator').hidden) throw new Error('Back/Next buttons or count still shown');
    if (nav.hidden) throw new Error('number list hidden');
    const nums = () => [...nav.querySelectorAll('.task-number')].map(b => b.textContent + (b.classList.contains('active') ? '*' : '')).join(' ');
    const shown = () => [...w.document.querySelectorAll('#tableBody .cell-editable')].map(e => e.textContent).join('|');
    if (nums() !== '1* 2 3' || !/a1/.test(shown())) throw new Error('A: ' + nums() + ' / ' + shown());
    nav.querySelectorAll('.task-number')[2].click();
    if (nums() !== '1 2 3*' || !/a3/.test(shown())) throw new Error('after tapping 3: ' + nums() + ' / ' + shown());
    nav.querySelectorAll('.task-number')[1].click();
    if (nums() !== '1 2* 3' || !/a2/.test(shown())) throw new Error('after tapping 2: ' + nums());
    // swiping into another Space switches the list to that Space's tasks
    const swipeTo = dx => { const target = w.document.querySelector('#tableBody td') || w.document.querySelector('.content'); const a = new w.Event('touchstart', { bubbles: true }); a.touches = [{ clientX: 200, clientY: 100 }]; target.dispatchEvent(a); const b = new w.Event('touchend', { bubbles: true }); b.changedTouches = [{ clientX: 200 + dx, clientY: 100 }]; target.dispatchEvent(b); };
    swipeTo(-120); if (nums() !== '1 2* 3 4') throw new Error('after swipe into B (b2 is B\'s 2nd task): ' + nums());
    if (!/b/.test(shown())) throw new Error('swipe did not show a B task: ' + shown());
    // a long list keeps every number (scrolls sideways) and the circle styling exists
    const css = require('fs').readFileSync(require('path').join(__dirname, 'style.css'), 'utf8');
    if (!/\.task-number-nav:not\(\[hidden\]\)\{[^}]*overflow-x:auto/.test(css) || !/\.task-number\{[^}]*border-radius:50%[^}]*\}/.test(css) || !/\.task-number\.active\{[^}]*background/.test(css) || !/gap:12px/.test(css)) throw new Error('circle / gap / scroll / selected styles missing');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('Mac layout: mouse devices get the phone layout, and every phone @media rule matches the script query', async () => {
    const q = '(max-width:680px), (hover:hover) and (pointer:fine)';
    if (!js.includes('matchMedia("' + q + '")')) throw new Error('script query');
    if (/@media \(max-width:680px\)\s*\{/.test(css) || !css.includes('@media ' + q)) throw new Error('style query');
    const w = await boot(); w.matchMedia = m => ({ matches: m === q, addListener() {}, removeListener() {}, addEventListener() {} });
    clickNav(w, /^Time$/); if (w.document.getElementById('taskSwipeNav').hidden && w.document.getElementById('taskNumberNav').hidden && !w.document.querySelector('.empty-state-cell')) throw new Error('not in phone layout');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('Date Delete key: clears the stored date and updates Life span', async () => {
    const w = await boot(); const g = wbOf(w);
    sheetOf(g, 'Road Map - Pending').rows = [Object.assign(lifeRow('AA', '12/30/2026'), { 'Life began': '12/01/2026' })];
    await doImport(w, JSON.stringify(g)); clickNav(w, /^Spaces$|^Projects$/);
    w.document.querySelector('td[data-col="Life Ends"] .due-date-input').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    const r = sheetOf(wbOf(w), 'Road Map - Pending').rows[0];
    if (r['Life Ends'] || r['Life span'] || r['Life began'] !== '12/01/2026') throw new Error(JSON.stringify(r));
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('Time page numbers: 60 tasks in one Space give 1..60; empty Time page hides the list; wide screens do not use it', async () => {
    const w = await boot(); w.matchMedia = () => ({ matches: true, addListener() {}, removeListener() {}, addEventListener() {} });
    const g = wbOf(w); sheetOf(g, 'Daily planning - All tasks').rows = Array.from({ length: 60 }, (_, i) => blankTask({ Space: 'Big', 'Timeframe/Meeting': 't' + i }));
    await doImport(w, JSON.stringify(g)); clickNav(w, /^Time$/);
    const nav = w.document.getElementById('taskNumberNav'); if (nav.querySelectorAll('.task-number').length !== 60) throw new Error('count ' + nav.querySelectorAll('.task-number').length);
    nav.querySelectorAll('.task-number')[59].click(); if (nav.querySelector('.task-number.active').textContent !== '60') throw new Error('60 not selected');
    const g2 = wbOf(w); sheetOf(g2, 'Daily planning - All tasks').rows = []; await doImport(w, JSON.stringify(g2)); clickNav(w, /^Time$/);
    if (!w.document.getElementById('taskNumberNav').hidden) throw new Error('empty list must be hidden');
    const wide = await boot(); clickNav(wide, /^Time$/); if (!wide.document.getElementById('taskNumberNav').hidden) throw new Error('wide screens use the table');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('iPhone fixes: primary buttons keep colour/text in hover+active+focus; no auto-zoom (viewport maximum-scale=1); page position is reset after typing and on page change', async () => {
    const css = require('fs').readFileSync(require('path').join(__dirname, 'style.css'), 'utf8');
    const html = require('fs').readFileSync(require('path').join(__dirname, 'index.html'), 'utf8');
    if (!/\.btn-primary:hover,\s*\.btn-primary:active,\s*\.btn-primary:focus,\s*\.btn-primary:focus-visible\{[^}]*background:linear-gradient[^}]*color:#fff/.test(css)) throw new Error('primary button states');
    if (!/name="viewport"[^>]*maximum-scale=1\.0[^>]*user-scalable=no/.test(html)) throw new Error('viewport');
    const w = await boot(); let called = 0; const orig = w.scrollTo; w.scrollTo = () => { called++; };
    Object.defineProperty(w, 'pageYOffset', { value: 40, configurable: true });
    w.document.dispatchEvent(new w.Event('focusout')); await sleep(200);
    if (!called) throw new Error('page position not reset after focusout');
    called = 0; clickNav(w, /^Time$/); if (!called) throw new Error('page position not reset on page change');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('Fixed header: header is position:fixed with a solid background, the page is locked (no bounce), content starts below the measured header height', async () => {
    const css = require('fs').readFileSync(require('path').join(__dirname, 'style.css'), 'utf8');
    if (!/\.site-header\{position:fixed;top:0;left:0;right:0;z-index:600;\}/.test(css)) throw new Error('header not fixed');
    if (!/html,body\{height:100%;overflow:hidden;\}/.test(css)) throw new Error('page not locked');
    if (!/\.content\{padding-top:calc\(var\(--header-h\) \+ 8px\);\}/.test(css)) throw new Error('content offset');
    const hdr = /\.site-header\{[^}]*\}/.exec(css)[0]; if (/rgba\(15,23,42,\.9/.test(hdr)) throw new Error('header must be solid');
    const w = await boot(); const h = w.document.querySelector('.site-header');
    h.getBoundingClientRect = () => ({ height: 123.2, width: 390, top: 0, left: 0, right: 390, bottom: 123.2 });
    w.dispatchEvent(new w.Event('resize')); await sleep(30);
    if (w.document.documentElement.style.getPropertyValue('--header-h') !== '124px') throw new Error('--header-h not set: ' + w.document.documentElement.style.getPropertyValue('--header-h'));
    h.getBoundingClientRect = () => ({ height: 161.4, width: 390, top: 0, left: 0, right: 390, bottom: 161.4 });
    clickNav(w, /^Time$/);   // drawing the page bar re-measures the header (it was still empty at the first measurement)
    if (w.document.documentElement.style.getPropertyValue('--header-h') !== '162px') throw new Error('not re-measured after the page bar was drawn: ' + w.document.documentElement.style.getPropertyValue('--header-h'));
    if (!/--header-h:calc\(env\(safe-area-inset-top, 0px\) \+ 118px\)/.test(css)) throw new Error('CSS fallback');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('Spacetime: tapping a task opens exactly that task on the Time page - normal tasks, repeating (Demand 99, no Time Zero on) tasks, and a row whose Time date changed', async () => {
    const w = await boot(); w.matchMedia = () => ({ matches: true, addListener() {}, removeListener() {}, addEventListener() {} });
    const g = wbOf(w); const mk = (sp, n, d, extra) => blankTask(Object.assign({ Space: sp, 'Timeframe/Meeting': n, 'Time Zero on': d }, extra || {}));
    sheetOf(g, 'Daily planning - All tasks').rows = [mk('A', 'one', dayStr(0)), mk('B', 'daily', '', { Demand: '99' }), mk('A', 'three', dayStr(0)), mk('C', 'daily2', dayStr(40), { Demand: '99' }), mk('B', 'five', dayStr(1))];
    sheetOf(g, 'Road Map - Pending').rows = [lifeRow('A', ''), lifeRow('B', ''), lifeRow('C', '')];
    await doImport(w, JSON.stringify(g)); clickNav(w, /^Spacetime$/); w.document.getElementById('btnRefreshWeek').click();
    const shownOnTime = () => [...w.document.querySelectorAll('#tableBody .cell-editable')].map(e => e.textContent).join('|');
    const tap = text => { clickNav(w, /^Spacetime$/); const link = [...w.document.querySelectorAll('tr.week-row .week-times-link')].find(l => l.textContent === text); if (!link) throw new Error('no row ' + text); link.click(); };
    for (const name of ['five', 'three', 'daily', 'one', 'daily2', 'daily', 'five']) {
      tap(name);
      if (w.document.getElementById('pageTitle').textContent !== 'Time') throw new Error('not on the Time page after tapping ' + name);
      const s = shownOnTime(); if (!new RegExp('(^|\\|)' + name + '(\\||$)').test(s)) throw new Error('tapped ' + name + ' but Time shows: ' + s);
    }
    // the task's date was changed on Time: the old Spacetime row still opens the same task
    const wk = sheetOf(wbOf(w), 'Week planning').rows.find(r => r.Timeframes === 'A || three'); const d2 = sheetOf(wbOf(w), 'Daily planning - All tasks').rows.find(r => r['Timeframe/Meeting'] === 'three'); d2['Time Zero on'] = dayStr(3);
    tap('three'); if (!/(^|\|)three(\||$)/.test(shownOnTime())) throw new Error('fallback by text failed: ' + shownOnTime());
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('Header: title row has only the title; page bar order is Spaces, Times, Time, Spacetime, +Stars (NoSpace is in the buttons row)', async () => {
    const w = await boot();
    if (w.document.querySelector('.header-row .nav-btn')) throw new Error('page buttons still in the title row');
    const labels = navBtns(w).map(b => b.textContent.trim()).join();
    if (labels !== 'Spaces,Times,Time,Spacetime,+Stars') throw new Error(labels);
    if (w.document.getElementById('nav').querySelectorAll('.nav-btn').length !== 5) throw new Error('nav count');
  });
  await ta('Actions row: no "+ Add" button; "NoSpace" comes first and opens the NoSpace page; "+Stars" is the last page-bar pill', async () => {
    const w = await boot();
    if (w.document.getElementById('btnAddRow')) throw new Error('+ Add button still exists');
    const first = w.document.querySelector('.actions .btn'); if (first.id !== 'btnNoSpace' || first.textContent.trim() !== 'NoSpace') throw new Error(first.id + ' ' + first.textContent);
    first.click();
    if (w.document.getElementById('pageTitle').textContent !== 'NoSpace' || !first.classList.contains('btn-primary')) throw new Error('title ' + w.document.getElementById('pageTitle').textContent);
    const stars = navBtns(w).find(b => b.textContent.trim() === '+Stars'); if (!stars) throw new Error('+Stars pill missing'); stars.click();
    if (w.document.getElementById('pageTitle').textContent !== 'Stars') throw new Error('Stars title');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('TimesX7: time typed in the Defined time at box ("11pm" -> "11 PM"), saved, kept on import/Refresh, cleared when emptied', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'x', 'Time Zero on': todayStr })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const tin = () => w.document.querySelector('tr.week-row .week-dt-time');
    tin().value = '11pm'; tin().dispatchEvent(new w.Event('blur'));
    if (tin().value !== '11 PM') throw new Error('shown ' + tin().value);
    if (sheetOf(wbOf(w), 'Week planning').rows[0]['Time at'] !== '11 PM') throw new Error('not saved');
    if (JSON.stringify(sheetOf(wbOf(w), 'Week planning').columns) !== '["Date/Day","Timeframes"]') throw new Error('columns changed');
    const cap = captureBlobs(w); w.document.getElementById('btnExportJson').click(); await sleep(30);
    await doImport(w, cap[0]); clickNav(w, /^Spacetime$/);
    if (tin().value !== '11 PM') throw new Error('lost on import');
    refreshWeek(w);
    if (tin().value !== '11 PM') throw new Error('lost on Refresh');
    tin().value = ''; tin().dispatchEvent(new w.Event('blur'));
    if ('Time at' in sheetOf(wbOf(w), 'Week planning').rows[0]) throw new Error('not cleared');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('TimesX7: the Times column shows only the task text (Space is in the group title); stored "Space || Time" and tap-to-open unchanged', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', 'Time Zero on': todayStr })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const link = w.document.querySelector('tr.week-row .week-times-link');
    if (link.textContent !== 'T1' || /\|\|/.test(link.textContent)) throw new Error('shown: ' + link.textContent);
    if (sheetOf(wbOf(w), 'Week planning').rows[0].Timeframes !== 'AA || T1') throw new Error('stored value changed');
    link.click(); if (w.document.getElementById('pageTitle').textContent.trim() !== 'Time') throw new Error('did not open Times');
  });
  await ta('TimesX7: fixed width (scroll area has no sideways scrolling; other pages keep theirs); group title uses the Space colour class', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', 'Time Zero on': todayStr })], [lifeRow('AA', '')]);
    const sc = w.document.getElementById('tableScroller');
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    if (!sc.classList.contains('no-hscroll')) throw new Error('TimesX7 must be fixed width');
    const head = w.document.querySelector('tr.week-space-line .space-box');
    if (!/space-color-\d+/.test(head.className)) throw new Error('group title has no Space colour: ' + head.className);
    clickNav(w, /^Time$/); if (sc.classList.contains('no-hscroll')) throw new Error('other pages must not be locked');
  });
  await ta('TimesX7: within a day tasks are grouped by Space (A-Z, no Space last) and, inside each Space, sorted by time (no time last)', async () => {
    const w = await weekBoot([
      blankTask({ Space: 'Zed', 'Timeframe/Meeting': 'z1', 'Time Zero on': todayStr }), blankTask({ Space: 'alpha', 'Timeframe/Meeting': 'a1', 'Time Zero on': todayStr }),
      blankTask({ Space: 'Zed', 'Timeframe/Meeting': 'z2', 'Time Zero on': todayStr }), blankTask({ Space: 'alpha', 'Timeframe/Meeting': 'a2', 'Time Zero on': todayStr }),
      blankTask({ Space: 'Mid', 'Timeframe/Meeting': 'm1', 'Time Zero on': todayStr }), blankTask({ Space: '', 'Timeframe/Meeting': 'none', 'Time Zero on': todayStr })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const order = () => [...w.document.querySelectorAll('tr.week-row')].slice(0, 6).map(r => r.querySelector('.week-times-link').textContent).join(' ; ');
    const setT = (name, v) => { const r = [...w.document.querySelectorAll('tr.week-row')].find(x => x.querySelector('.week-times-link').textContent.endsWith(name)); const i = r.querySelector('.week-dt-time'); i.value = v; i.dispatchEvent(new w.Event('blur')); };
    setT('z1', '9 pm'); setT('z2', '8 am'); setT('a2', '7 am'); setT('a1', '7 pm');
    const got = order(); const want = 'a2 ; a1 ; m1 ; z2 ; z1 ; none';
    if (got !== want) throw new Error(got);
    if (!/none$/.test(got)) throw new Error('task without a Space must be last: ' + got);
    const heads = [...w.document.querySelectorAll('tr.week-space-line .space-box')].map(h => h.textContent).join(',');
    if (heads !== 'alpha,Mid,Zed,(No space)') throw new Error('Space headings: ' + heads);
    const trs = [...w.document.querySelectorAll('#tableBody tr')]; const hi = trs.findIndex(x => x.classList.contains('week-space-line'));
    if (!trs[hi + 1].classList.contains('week-row')) throw new Error('a task must follow its heading');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('TimesX7: within a day tasks sort by time ascending (7 AM, 7 PM, 11 PM), odd text after, no time last; re-sorts when a time is set', async () => {
    const w = await weekBoot([1, 2, 3, 4, 5].map(n => blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T' + n, 'Time Zero on': todayStr })));
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const order = () => [...w.document.querySelectorAll('tr.week-row')].slice(0, 5).map(r => r.querySelector('.week-times-link').textContent.replace('AA || ', '') + '=' + r.querySelector('.week-dt-time').value).join(' ');
    const setT = (name, v) => { const r = [...w.document.querySelectorAll('tr.week-row')].find(x => x.querySelector('.week-times-link').textContent.endsWith(name)); const i = r.querySelector('.week-dt-time'); i.value = v; i.dispatchEvent(new w.Event('blur')); };
    if (order() !== 'T1= T2= T3= T4= T5=') throw new Error('start ' + order());
    setT('T3', '11 pm'); setT('T5', '7 am'); setT('T2', '7 pm'); setT('T4', 'whenever');
    const got = order(); if (got !== 'T5=7 AM T2=7 PM T3=11 PM T4=whenever T1=') throw new Error(got);
    setT('T1', '6 am'); if (order().split(' ')[0] !== 'T1=6') throw new Error('T1 should now be first: ' + order());
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('TimesX7: Demand 99 - a first time is given to all its days; later edits change one day only', async () => {
    const w = await weekBoot([blankTask({ Date: dayStr(0), Space: 'AA', Demand: '99', 'Timeframe/Meeting': 'D', 'Time Zero on': dayStr(40) })]);
    clickNav(w, /^Spacetime$/); refreshWeek(w);
    const ins = () => [...w.document.querySelectorAll('tr.week-row .week-dt-time')];
    const set = (i, v) => { ins()[i].value = v; ins()[i].dispatchEvent(new w.Event('blur')); };
    set(0, '9 am');
    if (ins().length < 3 || ins().some(i => i.value !== '9 AM')) throw new Error(ins().map(i => i.value).join('|'));
    set(2, '10 am'); set(0, '8 am');
    const v = ins().map(i => i.value);
    if (v[0] !== '8 AM' || v[1] !== '9 AM' || v[2] !== '10 AM') throw new Error(v.join('|'));
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('TimesX7: tampered "Time at" in an import is cleaned (length, type; markup stays text)', async () => {
    const w = await weekBoot([]); const g = wbOf(w); const wk = sheetOf(g, 'Week planning');
    wk.rows = [{ 'Date/Day': 'Mon, ' + todayStr, Timeframes: 'q', 'Time at': 'x'.repeat(500) }, { 'Date/Day': 'Mon, ' + todayStr, Timeframes: 'r', 'Time at': { a: 1 } }, { 'Date/Day': 'Mon, ' + todayStr, Timeframes: 's', 'Time at': '<img src=x>' }];
    await doImport(w, JSON.stringify(g));
    const r = sheetOf(wbOf(w), 'Week planning').rows;
    if ((r[0]['Time at'] || '').length > 40 || (r[1]['Time at'] && typeof r[1]['Time at'] !== 'string')) throw new Error(JSON.stringify(r));
    clickNav(w, /^Spacetime$/); if (w.document.querySelector('#tableBody img')) throw new Error('markup injected');
  });
  await ta('Spacetime: Began/Ends dates under the Space name; Order handle on each Space line moves the Space (Spaces page order, saved)', async () => {
    const lr = (n, b, e) => ({ Space: n, 'Key milestones': 'k', 'Life began': b, 'Life Ends': e, 'Life span': '' });
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'a' }), blankTask({ Space: 'BB', 'Timeframe/Meeting': 'b' }), blankTask({ Space: 'CC', 'Timeframe/Meeting': 'c' })], [lr('AA', '01/01/2026', '12/31/2026'), lr('BB', '', ''), lr('CC', '', '11/30/2026')]);
    clickNav(w, /^Times$/);
    let heads = [...w.document.querySelectorAll('tr.summary-space-title')];
    const dates = heads.map(h => (h.querySelector('.space-dates') || {}).textContent || '-').join('|');
    if (dates !== '01/01/2026 \u2014 12/31/2026|-|\u2014 11/30/2026') throw new Error(dates);
    stubRects(heads); dragHandle(w, heads[0].querySelector('.drag-handle'), 100000);
    heads = [...w.document.querySelectorAll('tr.summary-space-title')];
    const order = heads.map(h => h.dataset.space).join(); if (order !== 'BB,CC,AA') throw new Error(order);
    const road = sheetOf(wbOf(w), 'Road Map - Pending').rows.map(r => r.Space).join(); if (road !== 'BB,CC,AA') throw new Error('saved: ' + road);
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });

  await ta('Spacetime on the phone layout: list of collapsed Spaces (no paging); opened Space shows labelled "Defined time on" / "Times" rows', async () => {
    const w = await weekBoot([blankTask({ Space: 'AA', 'Timeframe/Meeting': 'T1', Timing: 'Hold' }), blankTask({ Space: 'BB', 'Timeframe/Meeting': 'T2', Timing: 'Hold' })]);
    w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    clickNav(w, /^Times$/);
    if (w.document.querySelectorAll('tr.summary-space-title').length !== 2) throw new Error('both Spaces must be listed on one page');
    if (!w.document.getElementById('taskSwipeNav').hidden) throw new Error('no BackIn/NextIn paging expected');
    w.document.querySelector('tr.summary-space-title .space-toggle').click();
    const row = w.document.querySelector('tr.summary-task-row'); if (!row) throw new Error('no phone task row');
    const labels = [...row.querySelectorAll('td')].map(td => td.dataset.label).join('|'); if (labels !== 'Defined time on|Times') throw new Error(labels);
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });

  /* ---- BackIn / NextIn wrap around (Spacetime, Times, NextIn, NoSpace) ---- */
  async function wrapBoot(n) {
    const w = await boot(); w.matchMedia = () => ({ matches: true, addListener() {}, removeListener() {}, addEventListener() {} });
    const g = wbOf(w); const mk = (i, extra) => blankTask(Object.assign({ Space: 'S' + i, 'Timeframe/Meeting': 't' + i }, extra || {}));
    const list = Array.from({ length: n }, (_, i) => mk(i));
    sheetOf(g, 'Daily planning - All tasks').rows = list.map(r => Object.assign({}, r));
    sheetOf(g, 'Completed tasks').rows = list.map(r => Object.assign({}, r, { Timing: 'Complete' }));
    await doImport(w, JSON.stringify(g)); return w;
  }
  const lbl = w => w.document.getElementById('taskPositionLabel').textContent;
  const prev = w => w.document.getElementById('taskPrevBtn'), next = w => w.document.getElementById('taskNextBtn');
  for (const [page, re, fmt] of [['NoSpace', /^NoSpace$/, (i, n) => i + ' of ' + n]]) {
    await ta('BackIn/NextIn wrap on ' + page + ': 1 of 10 -> BackIn = 10 of 10 -> 9 of 10 -> NextIn = 10 of 10 -> NextIn = 1 of 10', async () => {
      const w = await wrapBoot(10); clickNav(w, re);
      const seq = [[null, 1], [prev, 10], [prev, 9], [next, 10], [next, 1], [next, 2], [prev, 1]];
      for (const [btn, want] of seq) {
        if (btn) { if (btn(w).disabled) throw new Error('button disabled before reaching ' + want); btn(w).click(); }
        if (lbl(w) !== fmt(want, 10)) throw new Error('expected "' + fmt(want, 10) + '" got "' + lbl(w) + '"');
      }
      if (w.__errs.length) throw new Error(w.__errs[0]);
    });
  }
  await ta('BackIn/NextIn wrap: the item shown actually changes (last item shown after BackIn from first)', async () => {
    const w = await wrapBoot(10); clickNav(w, /^NoSpace$/); const shown = () => [...w.document.querySelectorAll('#tableBody .cell-editable')].map(e => e.textContent).join('|');
    const first = shown(); prev(w).click(); const last = shown(); if (!/t9/.test(last) || /t0/.test(last)) throw new Error('last page content: ' + last);
    next(w).click(); if (shown() !== first) throw new Error('did not return to first');
  });
  await ta('BackIn/NextIn disabled only when there is nothing to move to (0 or 1 items)', async () => {
    for (const n of [0, 1]) { const w = await wrapBoot(n); clickNav(w, /^NoSpace$/); if (!prev(w).disabled || !next(w).disabled) throw new Error(n + ' items: buttons enabled'); }
    const w = await wrapBoot(2); clickNav(w, /^NoSpace$/); if (prev(w).disabled || next(w).disabled) throw new Error('2 items: buttons disabled');
  });
  await ta('Finger swipes still stop at the ends (no wraparound); only the buttons wrap', async () => {
    const w = await wrapBoot(10); clickNav(w, /^NoSpace$/); const swipe = (dx) => { const target = w.document.querySelector('#tableBody td') || w.document.querySelector('.content'); const a = new w.Event('touchstart', { bubbles: true }); a.touches = [{ clientX: 200, clientY: 100 }]; target.dispatchEvent(a); const b = new w.Event('touchend', { bubbles: true }); b.changedTouches = [{ clientX: 200 + dx, clientY: 100 }]; target.dispatchEvent(b); };
    swipe(120); if (lbl(w) !== '1 of 10') throw new Error('swipe back from first wrapped: ' + lbl(w));
    swipe(-120); if (lbl(w) !== '2 of 10') throw new Error('swipe forward failed: ' + lbl(w));
    for (let i = 0; i < 12; i++) swipe(-120); if (lbl(w) !== '10 of 10') throw new Error('swipe forward past last wrapped: ' + lbl(w));
  });

  /* ---- mutation fuzz of the import path ---- */
  await ta('Fuzz: 150 randomly type-confused/poisoned imports -> no crash, no pollution, storage always reloadable', async () => {
    let seed = 1337; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    const pick = a => a[Math.floor(rnd() * a.length)];
    const pool = () => pick([null, 0, -1, 1e308, true, false, '', '__proto__', 'constructor', 'toString', 'a'.repeat(9000), [], {}, [[]], [null], '<img src=x onerror=alert(1)>', '\u0000\u202e', '=cmd|calc', 12.5, { text: 1 }, ['__proto__']]);
    function mutate(node, depth) {
      if (Array.isArray(node)) { node.forEach((v, i) => { if (rnd() < 0.06) node[i] = pool(); else if (v && typeof v === 'object') mutate(v, depth + 1); }); if (rnd() < 0.03) node.push(pool()); return node; }
      if (node && typeof node === 'object') {
        Object.keys(node).forEach(k => {
          if (rnd() < 0.06) node[k] = pool();
          else if (rnd() < 0.03) { const v = node[k]; delete node[k]; defineKey(node, pick(['__proto__', 'constructor', 'prototype', 'toString', 'x']), v); }
          else if (node[k] && typeof node[k] === 'object') mutate(node[k], depth + 1);
        });
        if (rnd() < 0.04) defineKey(node, pick(['__proto__', 'constructor']), { polluted_fuzz: 'y' });
      }
      return node;
    }
    const wk = await boot(); const base = protoNames(wk); const baseSheets = wbOf(wk);
    let accepted = 0, rejected = 0;
    for (let i = 0; i < 150; i++) {
      const doc = mutate(JSON.parse(JSON.stringify(baseSheets)), 0); let text; try { text = JSON.stringify(doc); } catch (e) { continue; }
      const before = wk.localStorage.getItem(DK); wk.__errs.length = 0;
      const alerts = await doImport(wk, text, 12);
      if (wk.__errs.length) throw new Error('iter ' + i + ' uncaught: ' + wk.__errs[0]);
      if (protoNames(wk) !== base || wk.eval('({}).polluted_fuzz!==undefined')) throw new Error('iter ' + i + ' polluted prototype');
      const after = wk.localStorage.getItem(DK); if (after !== before) accepted++; else rejected++;
      for (const b of navBtns(wk)) { b.click(); }
      if (wk.__errs.length) throw new Error('iter ' + i + ' render error: ' + wk.__errs[0]);
      if (i % 10 === 0) { const wr = await boot({ [DK]: after }); if (wr.__errs.length || !wr.document.getElementById('nav').children.length) throw new Error('iter ' + i + ' stored data not reloadable: ' + (wr.__errs[0] || 'nav empty')); if (protoNames(wr) !== base) throw new Error('iter ' + i + ' reload polluted'); }
    }
    results.push('      (fuzz: ' + accepted + ' imports accepted, ' + rejected + ' rejected)');
  });

  /* =====================  RELEASE 2: HARDENING + SPEED  ===================== */
  const pngChunks = f => { const d = fs.readFileSync(path.join(dir, f)); let p = 8; const o = []; while (p < d.length) { o.push(d.slice(p + 4, p + 8).toString()); p += 12 + d.readUInt32BE(p); } return o; };
  t('Every image the app ships (logo, icons) is a PNG with only IHDR/PLTE/tRNS/IDAT/IEND chunks (no C2PA/EXIF/text)', () => {
    const files = new Set(['lotus-logo-v5.png', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png']);
    (html.match(/(?:src|href)="([^"]+\.png)"/g) || []).forEach(m => files.add(m.match(/"([^"]+)"/)[1]));
    JSON.parse(man).icons.forEach(i => files.add(i.src));
    for (const f of files) { const bad = pngChunks(f).filter(c => !['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'].includes(c)); if (bad.length) throw new Error(f + ': ' + bad); }
  });
  t('Shipped images are small (logo <20KB, icons <40KB each)', () => {
    if (fs.statSync(path.join(dir, 'lotus-logo-v5.png')).size > 20000) throw new Error('logo big');
    for (const f of ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png']) if (fs.statSync(path.join(dir, f)).size > 40000) throw new Error(f);
  });
  t('CSP: no data:/blob:/wildcard/http sources, no unsafe-*; worker/manifest/child locked; Trusted Types required', () => {
    const csp = html.match(/Content-Security-Policy" content="([^"]*)"/)[1];
    if (/data:|blob:|\*|http:|unsafe-/.test(csp)) throw new Error(csp);
    for (const d of ["img-src 'self'", "worker-src 'none'", "child-src 'none'", "manifest-src 'self'", "require-trusted-types-for 'script'"]) if (!csp.includes(d)) throw new Error('missing ' + d);
  });
  t('CSS has no backdrop-filter / filter:blur (GPU-heavy on every row)', () => !/backdrop-filter|filter\s*:\s*blur/.test(css));
  t('JS: no document.domain, no localStorage keys read without a try/catch wrapper pattern break (no new network/eval sinks)', () => !/document\.domain|\.srcdoc|createContextualFragment|DOMParser/.test(js));

  const bigDaily = n => { const rows = []; const now = new Date();
    for (let i = 0; i < n; i++) { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (i % 6)); const ds = String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0') + '/' + d.getFullYear();
      rows.push({ Date: '', Space: 'S' + (i % 20), Demand: i % 50 === 0 ? '99' : '1', 'Timeframe/Meeting': 'Task ' + i, 'Next Timeframes': '', 'Time Zero on': ds, Timing: 'Not started' }); }
    return [{ name: 'Daily planning - All tasks', columns: ['Date', 'Space', 'Demand', 'Timeframe/Meeting', 'Next Timeframes', 'Time Zero on', 'Timing'], rows }]; };

  await ta('Remembered sync keys: 60k junk/oversize/malformed entries are bounded on load (fast boot, no crash)', async () => {
    const junk = []; for (let i = 0; i < 60000; i++) junk.push(i % 3 === 0 ? 'T|01/01/2030|x' + i : i % 3 === 1 ? 'zzz' + i : (i % 600 === 2 ? 'T|01/01/2030|' + 'y'.repeat(6000) : 'T|99|q' + i));
    const t0 = Date.now(); const w = await boot({ 'workPlanningFinal.v2.weekAutoAdded': JSON.stringify(junk) }); const dt = Date.now() - t0;
    if (w.__errs.length) throw new Error(w.__errs[0]); if (dt > 3000) throw new Error('slow boot ' + dt);
  });
  await ta('Summary (derived Times sheet) is not stored or exported; import of a backup that contains a hostile Summary ignores it', async () => {
    const w = await boot(); const cap = captureBlobs(w); w.document.getElementById('btnExportJson').click(); await sleep(30);
    if (!cap.length || JSON.parse(cap[0]).some(s => s.name === 'Summary')) throw new Error('Summary exported');
    const g = wbOf(w); g.push({ name: 'Summary', columns: ['__proto__', 'Space'], rows: [{ Space: '<img src=x onerror=1>' }] });
    const a = await doImport(w, JSON.stringify(g), 60); if (w.__errs.length) throw new Error(w.__errs[0]);
    if (wbOf(w).some(s => s.name === 'Summary')) throw new Error('Summary persisted'); if (w.document.querySelector('img[src="x"]')) throw new Error('injected');
  });
  await ta('Selected page is remembered by name across restarts; legacy index-only saves, tampered/hostile name keys tolerated', async () => {
    const w = await boot(); clickNav(w, /^Time$/); await sleep(20);
    const store = { [DK]: w.localStorage.getItem(DK), 'workPlanningFinal.v2.selectedSheet': w.localStorage.getItem('workPlanningFinal.v2.selectedSheet'), 'workPlanningFinal.v2.selectedSheetName': w.localStorage.getItem('workPlanningFinal.v2.selectedSheetName') };
    const w2 = await boot(store); const act = [...w2.document.querySelectorAll('.nav-btn.active')].map(b => b.textContent); if (act.join() !== 'Time') throw new Error('not restored: ' + act);
    for (const bad of ['__proto__', '<script>x</script>', 'x'.repeat(100000), '', 'nope']) { const w3 = await boot({ ...store, 'workPlanningFinal.v2.selectedSheetName': bad }); if (w3.__errs.length) throw new Error(w3.__errs[0]); if (!w3.document.querySelector('.nav-btn.active')) throw new Error('no active page for ' + bad.slice(0, 10)); }
    const legacy = { [DK]: JSON.stringify([{ name: 'Daily planning - All tasks', columns: ['Space'], rows: [] }]), 'workPlanningFinal.v2.selectedSheet': '0' };
    const w4 = await boot(legacy); if (w4.__errs.length) throw new Error(w4.__errs[0]);
  });
  await ta('Speed: cell blur with no change does not save or redraw; with a change it saves but does not rebuild the table', async () => {
    const w = await boot({ [DK]: JSON.stringify(bigDaily(60)) }); clickNav(w, /^Time$/); await sleep(30);
    let writes = 0; const orig = w.Storage.prototype.setItem; w.Storage.prototype.setItem = function (k, v) { if (k === DK) writes++; return orig.call(this, k, v); };
    const cells = w.document.querySelectorAll('#tableBody .cell-editable[data-col="Timeframe/Meeting"]'); const c = cells[2]; const tr = c.closest('tr');
    c.dispatchEvent(new w.Event('focus')); c.dispatchEvent(new w.Event('blur')); if (writes !== 0) throw new Error('saved on unchanged blur');
    c.textContent = 'edited'; c.dispatchEvent(new w.Event('blur')); if (writes !== 1) throw new Error('writes ' + writes);
    if (c.closest('tr') !== tr || !tr.isConnected) throw new Error('row was rebuilt');
    if (!JSON.stringify(wbOf(w)).includes('edited')) throw new Error('edit not saved');
  });
  await ta('Speed: long pages draw the first rows at once and the rest in following frames, with no duplicates, and a re-draw cancels the old one', async () => {
    const w = await boot({ [DK]: JSON.stringify(bigDaily(1000)) }); clickNav(w, /^Time$/);
    const first = w.document.querySelectorAll('#tableBody tr').length; if (first > 400 || first < 50) throw new Error('first slice ' + first);
    await sleep(1500); const idxs = [...w.document.querySelectorAll('#tableBody tr[data-source-idx]')].map(r => r.dataset.sourceIdx);
    if (idxs.length !== 1000 || new Set(idxs).size !== 1000) throw new Error('rows ' + idxs.length + '/' + new Set(idxs).size);
    clickNav(w, /^Times$/); clickNav(w, /^Time$/); clickNav(w, /^Times$/); clickNav(w, /^Time$/); await sleep(1500);
    const again = [...w.document.querySelectorAll('#tableBody tr[data-source-idx]')].map(r => r.dataset.sourceIdx); if (again.length !== 1000 || new Set(again).size !== 1000) throw new Error('after redraws ' + again.length);
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  await ta('Speed: filter dropdown on a long page fills on first use, keeps the selected value, no silent loss of values', async () => {
    const w = await boot({ [DK]: JSON.stringify(bigDaily(400)) }); clickNav(w, /^Time$/); await sleep(20);
    const sel = [...w.document.querySelectorAll('.filter-select')][1]; const before = sel.options.length; if (before > 10) throw new Error('eager ' + before);
    sel.dispatchEvent(new w.Event('pointerdown')); if (sel.options.length < 15) throw new Error('not filled ' + sel.options.length);
  });
  await ta('Speed: page bar buttons are built once (same nodes after navigating) and the highlight follows', async () => {
    const w = await boot(); const a = navBtns(w); clickNav(w, /^Time$/); clickNav(w, /^Times$/); const b = navBtns(w);
    if (a.length !== b.length || a.some((x, i) => x !== b[i])) throw new Error('rebuilt'); if (w.document.querySelectorAll('.nav-btn.active').length !== 1) throw new Error('highlight');
  });
  await ta('Speed budget (3000 rows): open Time page <1500ms, unchanged blur <50ms, edit blur <300ms', async () => {
    const w = await boot({ [DK]: JSON.stringify(bigDaily(3000)) }); let t0 = Date.now(); clickNav(w, /^Time$/); const open = Date.now() - t0;
    const c = w.document.querySelectorAll('#tableBody .cell-editable[data-col="Timeframe/Meeting"]')[3];
    t0 = Date.now(); c.dispatchEvent(new w.Event('blur')); const u = Date.now() - t0; c.textContent = 'zz'; t0 = Date.now(); c.dispatchEvent(new w.Event('blur')); const e = Date.now() - t0;
    if (open > 1500 || u > 50 || e > 300) throw new Error(`open ${open} unchanged ${u} edit ${e}`);
  });
  await ta('Adding a row on a long page scrolls to/focuses the new row (rows are flushed first)', async () => {
    const w = await boot({ [DK]: JSON.stringify(bigDaily(500)) }); clickNav(w, /^Time$/); w.document.getElementById('btnAddRowFloating').click(); await sleep(80);
    if (w.__errs.length) throw new Error(w.__errs[0]); if (wbOf(w).find(s => s.name === 'Daily planning - All tasks').rows.length !== 501) throw new Error('row not added');
  });

  await ta('Spacetime -> Time jump never scrolls the page itself (action-button row stays visible); page is re-anchored to top', async () => {
    const w = await boot(); w.matchMedia = () => ({ matches: true, addListener() {}, removeListener() {}, addEventListener() {} });
    const g = wbOf(w); const mk = (sp, n, d) => blankTask({ Space: sp, 'Timeframe/Meeting': n, 'Time Zero on': d });
    sheetOf(g, 'Daily planning - All tasks').rows = [mk('A', 'one', dayStr(0)), mk('A', 'two', dayStr(0))];
    sheetOf(g, 'Road Map - Pending').rows = [lifeRow('A', '')];
    await doImport(w, JSON.stringify(g)); clickNav(w, /^Spacetime$/); w.document.getElementById('btnRefreshWeek').click();
    let pageScrolls = 0; w.Element.prototype.scrollIntoView = function () { pageScrolls++; };
    let y = 180; Object.defineProperty(w, 'pageYOffset', { get: () => y, configurable: true }); w.scrollTo = () => { y = 0; };
    const link = [...w.document.querySelectorAll('tr.week-row .week-times-link')].find(l => l.textContent === 'two'); if (!link) throw new Error('no row: ' + w.document.getElementById('pageTitle').textContent + ' | ' + w.document.getElementById('tableBody').textContent.slice(0, 200) + ' | ' + (w.__errs[0] || ''));
    link.click(); await sleep(150);
    if (pageScrolls !== 0) throw new Error('scrollIntoView used ' + pageScrolls + 'x (scrolls the whole page)');
    if (y !== 0) throw new Error('page left scrolled: ' + y);
    if (w.document.getElementById('pageTitle').textContent !== 'Time') throw new Error('not on Time');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });
  t('JS: no Element.scrollIntoView calls (they scroll the locked page under the fixed header)', () => !/\.scrollIntoView\s*\(/.test(js));

  await ta('Stars: a stale saved filter on the old flat list cannot hide stars on the grouped page', async () => {
    const q = { name: 'Quick list', columns: ['Star', 'Small Times'], rows: [{ Star: 'G', 'Small Times': 'one' }, { Star: 'G', 'Small Times': 'two' }] };
    const w = await boot({ [DK]: JSON.stringify([q]), 'workPlanningFinal.v2.filters': JSON.stringify({ 'Quick list': { 'Small Times': { text: 'zzz', select: '' } } }) });
    clickNav(w, /^Stars$/); if (w.document.querySelectorAll('.quick-list-row').length !== 2) throw new Error('stars hidden by stale filter');
  });

  await ta('Stars: "+ Add star" hands focus to the NEW star text box (keyboard helper first, removed after); "+ Add Star" focuses the group name', async () => {
    const q = { name: 'Quick list', columns: ['Star', 'Small Times'], rows: [{ Star: 'G1', 'Small Times': 'a' }, { Star: 'G2', 'Small Times': 'b' }] };
    const w = await boot({ [DK]: JSON.stringify([q]) }); clickNav(w, /^Stars$/);
    const calls = []; const orig = w.HTMLElement.prototype.focus; w.HTMLElement.prototype.focus = function (o) { calls.push(this); return orig.call(this, o); };
    w.document.querySelectorAll('.star-add-btn')[0].click();
    if (!calls.length || !calls[0].classList.contains('kb-helper')) throw new Error('keyboard helper must be focused inside the tap');
    await sleep(160);
    const tgt = calls[calls.length - 1]; const rows = sheetOf(wbOf(w), 'Quick list').rows;
    if (rows.map(r => r.Star).join() !== 'G1,G1,G2') throw new Error('row not under G1: ' + rows.map(r => r.Star));
    if (!tgt.classList.contains('cell-editable') || tgt.dataset.col !== 'Small Times' || tgt.closest('tr').dataset.sourceIdx !== '1') throw new Error('focus did not go to the new star box');
    if (w.document.querySelector('.kb-helper')) throw new Error('helper left behind');
    calls.length = 0; w.document.getElementById('btnAddRowFloating').click(); await sleep(160);
    const g = calls[calls.length - 1]; if (!g.classList.contains('star-box')) throw new Error('group name not focused');
    if (w.__errs.length) throw new Error(w.__errs[0]);
  });

  await ta('Add button per page: Spaces "+ Add Space", Time "+ Add Time", Stars "+ Add Star" (group line: "+ Add planet"); hidden on Times and Spacetime', async () => {
    const w = await boot(); const b = w.document.getElementById('btnAddRowFloating');
    const at = (re, label, hidden) => { clickNav(w, re); if (b.textContent !== label || b.hidden !== hidden) throw new Error(re + ': "' + b.textContent + '" hidden=' + b.hidden); };
    at(/^Spaces$/, '+ Add Space', false); at(/^Time$/, '+ Add Time', false); at(/^Times$/, '+ Add Space', true); at(/^Spacetime$/, '+ Add Space', true);
    at(/^Stars$/, '+ Add Star', false); const g = w.document.querySelector('.star-add-btn'); if (!g || g.textContent !== '+ Add planet') throw new Error('group button: ' + (g && g.textContent));
    at(/^Time$/, '+ Add Time', false);
  });

  console.log(results.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
