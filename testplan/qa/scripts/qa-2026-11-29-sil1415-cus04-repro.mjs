// SIL-1415 (id 1856) — CUS-04: "gõ loại cont không hiện gợi ý" — repro probe (§9).
// Case: testplan/cases/case-SIL-1415-cus04-goai-y-loai-cont.md
//
// QA-R13-FIVE repro: focus ô Số cont → Tab → gõ '20' → danh sách loại khớp phải
// mở ra (20DC…), chọn bằng Arrow Down + Enter. Probe 3 ngữ cảnh CUS:
//   A. /shipments/new — row 5 (và row 1) bảng Thông tin hàng.
//   B. Drawer "Sửa lô hàng" (mở từ /shipments) — row 5 — ngữ cảnh QA-R13-FIVE.
//   C. Drawer → "Mở bảng chi tiết container" → form "Thêm container"
//      (ContainerAddForm — Loại cont = UuiSelectField searchable=false).
//
// House ports (card 20260928_192): fe 7175 / be 3002; QA_BASE/QA_API override.
// Usage: node testplan/qa/scripts/qa-2026-11-29-sil1415-cus04-repro.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require2 = createRequire(import.meta.dirname + '/../../../package.json');
const puppeteer = require2('puppeteer-core');

const BASE = process.env.QA_BASE || 'http://localhost:7175';
const API = process.env.QA_API || 'http://localhost:3002/api';
const OUT = path.resolve(import.meta.dirname, '../../../qa');
fs.mkdirSync(OUT, { recursive: true });
const LOG_PATH = path.join(OUT, '2026-11-29_sil1415_cus04_repro-driver.log');

const LOG = [];
let exitCode = 0;
const log = (step, obj = {}) => {
  const e = { at: new Date().toISOString().slice(11, 23), step, ...obj };
  LOG.push(e);
  console.log(JSON.stringify(e));
};
const fail = (step, obj = {}) => { exitCode = 1; log(step, { verdict: 'FAIL', ...obj }); };
const ok = (step, obj = {}) => log(step, { verdict: 'PASS', ...obj });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const menuState = () => {
  const listbox = document.querySelector('[role="listbox"]');
  const pop = listbox?.parentElement;
  const rect = pop?.getBoundingClientRect();
  const active = document.activeElement;
  return {
    menuOpen: Boolean(listbox),
    options: listbox ? listbox.querySelectorAll('[role="option"]').length : 0,
    labels: listbox ? [...listbox.querySelectorAll('[role="option"]')].slice(0, 6).map((o) => o.textContent.trim()) : [],
    popoverRect: rect ? { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) } : null,
    inViewport: rect ? rect.top >= 0 && rect.left >= 0 && rect.bottom <= window.innerHeight && rect.right <= window.innerWidth : false,
    activeTag: active ? active.tagName : null,
    activeRole: active ? active.getAttribute('role') : null,
    activeLabel: active ? (active.getAttribute('aria-label') || active.getAttribute('placeholder') || '').slice(0, 60) : null,
  };
};

async function typeSlow(page, text) {
  await page.keyboard.type(text, { delay: 80 });
  await sleep(500);
}

/** Focus ô Số cont của dòng n (input đầu tiên trong row) rồi Tab + gõ '20'. */
async function probeRow(page, tag, n) {
  const focused = await page.evaluate((nth) => {
    const rows = [...document.querySelectorAll('tr.csc-container-row')];
    const row = rows[nth - 1];
    if (!row) return { ok: false, rows: rows.length };
    const input = row.querySelector('input');
    if (!input) return { ok: false, rows: rows.length, inputs: 0 };
    input.focus();
    return { ok: document.activeElement === input, rows: rows.length, id: input.id.slice(0, 40) };
  }, n);
  if (!focused.ok) { fail(`${tag}.row${n}.focus`, focused); return; }
  await sleep(250);
  await page.keyboard.press('Tab');
  await sleep(550);
  const afterTab = await page.evaluate(menuState);
  log(`${tag}.row${n}.after-tab`, afterTab);
  await typeSlow(page, '20');
  const state = await page.evaluate(menuState);
  await page.screenshot({ path: path.join(OUT, `2026-11-29_sil1415_cus04_${tag}-row${n}.png`) });
  const pass = state.menuOpen && state.options > 0 && state.labels.some((l) => l.includes('20'));
  if (pass) {
    // Chọn bằng Arrow Down + Enter.
    await page.keyboard.press('ArrowDown');
    await sleep(200);
    await page.keyboard.press('Enter');
    await sleep(500);
    const afterPick = await page.evaluate((nth) => {
      const rows = [...document.querySelectorAll('tr.csc-container-row')];
      const trigger = rows[nth - 1]?.querySelector('button[aria-label^="Chỉnh sửa loại container"]');
      return { picked: trigger ? trigger.textContent.trim() : null };
    }, n);
    log(`${tag}.row${n}.pick`, afterPick);
    if (afterPick.picked && afterPick.picked.includes('20')) ok(`${tag}.row${n}.tab-type-pick`, { ...state, ...afterPick });
    else fail(`${tag}.row${n}.arrow-enter-pick`, { ...state, ...afterPick });
  } else {
    fail(`${tag}.row${n}.tab-type-opens-suggestions`, state);
  }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await sleep(300);
}

async function ensureRows(page, target) {
  for (let i = 0; i < 8; i += 1) {
    const count = await page.evaluate(() => document.querySelectorAll('tr.csc-container-row').length);
    if (count >= target) return count;
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Thêm container');
      if (btn) btn.click();
    });
    await sleep(400);
  }
  return page.evaluate(() => document.querySelectorAll('tr.csc-container-row').length);
}

(async () => {
  log('start', { base: BASE, api: API });
  let browser;
  try {
    const loginRes = await fetch(`${API}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: process.env.QA_USER || 'thanhdc', password: process.env.QA_PASS || 'Abc123' }),
    });
    const loginBody = await loginRes.json().catch(() => ({}));
    const token = loginBody.token ?? loginBody.data?.token ?? loginBody.accessToken;
    if (!token) { fail('login', { status: loginRes.status }); throw new Error('no token'); }
    ok('login');

    browser = await puppeteer.launch({
      headless: true,
      executablePath: process.env.QA_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      args: ['--no-sandbox', '--window-size=1440,900'],
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    page.on('pageerror', (err) => log('pageerror', { message: String(err) }));
    // The create form guards unsaved input with beforeunload — accept so
    // navigation never stalls on the dialog (puppeteer does not auto-dismiss).
    page.on('dialog', async (d) => { log('dialog', { type: d.type(), message: d.message().slice(0, 80) }); await d.accept(); });
    await page.evaluateOnNewDocument((t) => { localStorage.setItem('token', t); }, token);

    // ───────────────────────── A. /shipments/new — rows 1 + 5 ─────────────────
    if (!process.env.ONLY_D) {
    await page.goto(`${BASE}/shipments/new`, { waitUntil: 'networkidle2', timeout: 60000 });
    await sleep(1500);
    if (page.url().includes('/login')) { fail('auth-redirect', { url: page.url() }); throw new Error('redirected'); }
    await page.waitForSelector('tr.csc-container-row', { timeout: 30000 });
    const rowsA = await ensureRows(page, 5);
    log('A.rows', { rowsA });
    await probeRow(page, 'A', 1);
    await probeRow(page, 'A', 5);

    // ───────────────── B. drawer "Sửa lô hàng" — row 5 (QA-R13-FIVE) ─────────
    await page.goto(`${BASE}/shipments`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(3500);
    // Bấm dòng lô đầu tiên (không bấm nút trong dòng) → ngăn trượt Sửa lô hàng.
    const opened = await page.evaluate(() => {
      const row = document.querySelector('table tbody tr');
      if (!row) return false;
      row.querySelector('td')?.click();
      return true;
    });
    await sleep(2000);
    const drawerState = await page.evaluate(() => ({
      form: Boolean(document.querySelector('.csc-form')),
      rows: document.querySelectorAll('tr.csc-container-row').length,
    }));
    log('B.drawer', { opened, ...drawerState });
    if (drawerState.form) {
      const rowsB = await ensureRows(page, 5);
      log('B.rows', { rowsB });
      await probeRow(page, 'B', 5);
    } else {
      fail('B.drawer-form', drawerState);
    }

    // ───────────────── C. drawer → bảng chi tiết container → Thêm container ──
    // Escape ở probe B có thể đã đóng drawer — mở lại trước khi tìm sheet.
    await page.evaluate(() => {
      if (document.querySelector('.csc-form')) return;
      const row = document.querySelector('table tbody tr');
      row?.querySelector('td')?.click();
    });
    await sleep(1800);
    const addFormState = await page.evaluate(() => {
      const openSheet = [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Mở bảng chi tiết'));
      if (openSheet) openSheet.click();
      return { openSheet: Boolean(openSheet) };
    });
    await sleep(1200);
    const trigger = await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Thêm container' && b.closest('.cus-lot-add'));
      if (!btn) return { found: false };
      btn.click();
      return { found: true };
    });
    await sleep(700);
    if (!trigger.found) {
      // fallback: mọi nút Thêm container ngoài create-form
      const alt = await page.evaluate(() => {
        const btns = [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Thêm container');
        if (btns.length > 1) { btns[btns.length - 1].click(); return { found: true, total: btns.length }; }
        return { found: false, total: btns.length };
      });
      await sleep(700);
      log('C.trigger-alt', alt);
      if (!alt.found) fail('C.add-form-open', { ...addFormState, ...alt });
    }
    const formInfo = await page.evaluate(() => {
      const form = document.querySelector('form[aria-label="Thêm container mới"]');
      if (!form) return { form: false };
      const active = document.activeElement;
      return {
        form: true,
        activeTag: active ? active.tagName : null,
        activeLabel: active ? (active.getAttribute('aria-label') || active.getAttribute('placeholder') || active.id || '').slice(0, 60) : null,
        hasCombobox: Boolean(form.querySelector('[role="combobox"]')),
        selectTriggers: form.querySelectorAll('button[aria-haspopup]').length,
      };
    });
    log('C.add-form', formInfo);
    if (formInfo.form) {
      await page.keyboard.press('Tab');
      await sleep(450);
      const afterTab = await page.evaluate(menuState);
      log('C.after-tab', afterTab);
      await typeSlow(page, '20');
      const state = await page.evaluate(menuState);
      await page.screenshot({ path: path.join(OUT, '2026-11-29_sil1415_cus04_C-add-form.png') });
      if (state.menuOpen && state.options > 0 && state.labels.some((l) => l.includes('20'))) ok('C.tab-type-opens-suggestions', state);
      else fail('C.tab-type-opens-suggestions', state);
    } else {
      fail('C.add-form-mount', formInfo);
    }
    }

    // ─────────── D. Chi tiết lô ledger editor (QA-R13-FIVE surface) ──────────
    await page.goto(`${BASE}/shipments-detail`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(3500);
    // 0 dòng dưới bộ lọc mặc định → xóa bộ lọc để thấy mọi lô có container.
    const preRows = await page.evaluate(() => document.querySelectorAll('tbody tr').length);
    if (preRows === 0) {
      await page.evaluate(() => {
        const clear = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Xóa bộ lọc');
        if (clear) clear.click();
      });
      await sleep(2500);
    }
    const openedD = await page.evaluate(() => {
      const triggers = [...document.querySelectorAll('button')].filter((b) => (b.textContent || '').includes('Chỉnh sửa ô thông số container'));
      if (triggers.length === 0) return { ok: false, buttons: [...document.querySelectorAll('button')].slice(0, 25).map((b) => (b.getAttribute('aria-label') || b.textContent.trim()).slice(0, 48)), rows: document.querySelectorAll('tbody tr').length };
      // Dòng thứ 5 nếu có (QA-R13-FIVE), không thì dòng cuối.
      const trigger = triggers[Math.min(4, triggers.length - 1)];
      trigger.click();
      return { ok: true, total: triggers.length };
    });
    log('D.editor-open', openedD);
    await sleep(900);
    if (!openedD.ok) fail('D.editor-mount', openedD);
    else {
      const fields = await page.evaluate(() => {
        const grid = document.querySelector('.shipment-container-ledger__editor-grid');
        if (!grid) return { grid: false };
        const labels = [...grid.querySelectorAll('label')].map((l) => l.querySelector('span')?.textContent?.trim());
        const number = [...grid.querySelectorAll('label')].find((l) => l.querySelector('span')?.textContent?.trim() === 'Số container')?.querySelector('input');
        if (number) number.focus();
        return { grid: true, labels, focused: document.activeElement === number };
      });
      log('D.fields', fields);
      await page.keyboard.press('Tab');
      await sleep(550);
      const afterTab = await page.evaluate(menuState);
      log('D.after-tab', afterTab);
      await typeSlow(page, '20');
      const state = await page.evaluate(menuState);
      await page.screenshot({ path: path.join(OUT, '2026-11-29_sil1415_cus04_D-ledger-editor.png') });
      if (state.menuOpen && state.options > 0 && state.labels.some((l) => l.includes('20'))) {
        // Arrow Down + Enter — pick phải lọt vào ô.
        await page.keyboard.press('ArrowDown');
        await sleep(200);
        await page.keyboard.press('Enter');
        await sleep(400);
        const picked = await page.evaluate(() => {
          const combo = document.querySelector('[role="combobox"]');
          return { value: combo ? (combo).value : null };
        });
        log('D.pick', picked);
        if (picked.value && picked.value.includes('20')) ok('D.tab-type-pick', { ...state, ...picked });
        else fail('D.arrow-enter-pick', { ...state, ...picked });
      } else {
        fail('D.tab-type-opens-suggestions', state);
      }
    }
  } catch (err) {
    fail('driver', { message: String(err) });
  } finally {
    fs.writeFileSync(LOG_PATH, LOG.map((e) => JSON.stringify(e)).join('\n'));
    if (browser) await browser.close();
    console.log(`\nexit=${exitCode} log=${LOG_PATH}`);
    process.exit(exitCode);
  }
})();
