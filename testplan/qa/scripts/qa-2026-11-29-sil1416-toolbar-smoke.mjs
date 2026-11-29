// SIL-1416 (id 1857) — BUG-06 toolbar smoke (§9): CUS /shipments-debit phải
// thấy đủ 3 hành động (Khóa lô · Chọn Debit · Xuất Debit Note) + tooltip lý
// do khi vô hiệu; Export theo quy định role (POST /shipments/debit-notes =
// CUS | ACCOUNTANT | ADMIN) — CUS chọn lô đã khóa thì action mở chuỗi
// preview thật (hộp thoại 'Xem trước Debit Note').
// Case: testplan/cases/case-SIL-1416-bug06-toolbar-export.md
// Usage: node testplan/qa/scripts/qa-2026-11-29-sil1416-toolbar-smoke.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require2 = createRequire(import.meta.dirname + '/../../../package.json');
const puppeteer = require2('puppeteer-core');

const BASE = process.env.QA_BASE || 'http://localhost:7175';
const API = process.env.QA_API || 'http://localhost:3002/api';
const OUT = path.resolve(import.meta.dirname, '../../../qa');
fs.mkdirSync(OUT, { recursive: true });
const LOG_PATH = path.join(OUT, '2026-11-29_sil1416_toolbar_smoke-driver.log');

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

/** Toolbar cluster state: the 3 actions + their disabled-reason tooltips. */
const toolbarState = () => {
  const bar = document.querySelector('.debit-merge__toolbar-actions');
  const read = (name) => {
    const btn = [...(bar?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === name);
    return btn
      ? { present: true, disabled: btn.getAttribute('aria-disabled') === 'true' }
      : { present: false };
  };
  const reason = (id) => document.getElementById(id)?.textContent?.trim().slice(0, 90) ?? null;
  return {
    lock: read('Khóa lô'),
    choose: read('Chọn Debit'),
    export: read('Xuất Debit Note'),
    lockReason: reason('debit-merge-lock-disabled-reason'),
    chooseReason: reason('debit-merge-choose-disabled-reason'),
    exportReason: reason('debit-merge-export-disabled-reason'),
  };
};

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
    page.on('dialog', async (d) => { log('dialog', { type: d.type() }); await d.accept(); });
    await page.evaluateOnNewDocument((t) => { localStorage.setItem('token', t); }, token);

    await page.goto(`${BASE}/shipments-debit`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(3500);
    ok('page-loaded');

    // 1. Không chọn lô: đủ 3 hành động + tooltip lý do.
    const empty = await page.evaluate(toolbarState);
    log('state.empty', empty);
    if (empty.lock.present && empty.choose.present && empty.export.present && empty.exportReason) {
      ok('three-actions-visible', empty);
    } else {
      fail('three-actions-visible', empty);
    }
    await page.screenshot({ path: path.join(OUT, '2026-11-29_sil1416_toolbar-empty.png') });

    // 2. Chọn lô đầu tiên → quan sát enabled/disabled theo trạng thái lô.
    const picked = await page.evaluate(() => {
      const box = document.querySelector('input[type="checkbox"][aria-label^="Chọn lô"]');
      if (!box) return { ok: false };
      box.click();
      return { ok: true, label: box.getAttribute('aria-label') };
    });
    await sleep(600);
    const pickedState = await page.evaluate(toolbarState);
    log('state.picked', { picked, ...pickedState });
    await page.screenshot({ path: path.join(OUT, '2026-11-29_sil1416_toolbar-picked.png') });

    // 3. Export armed (lô đã khóa) → click mở chuỗi preview thật.
    if (!pickedState.export.disabled && pickedState.export.present) {
      await page.evaluate(() => {
        const bar = document.querySelector('.debit-merge__toolbar-actions');
        [...(bar?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === 'Xuất Debit Note')?.click();
      });
      await sleep(1500);
      const dialog = await page.evaluate(() => ({
        preview: Boolean([...document.querySelectorAll('[role="dialog"], .confirm-box')].find((d) => (d.textContent || '').includes('Xem trước Debit Note'))),
        lockConsent: Boolean([...document.querySelectorAll('[role="dialog"], .confirm-box')].find((d) => (d.textContent || '').includes('Khóa chi phí để xuất Debit Note'))),
        diagnostics: {
          overlays: [...document.querySelectorAll('[class*="modal"], [class*="confirm"], [role="dialog"]')].map((el) => el.className.toString().slice(0, 60)).slice(0, 8),
          skeleton: Boolean(document.querySelector('.skeleton, [class*="skeleton"]')),
          toolbar: Boolean(document.querySelector('.debit-merge__toolbar-actions')),
          bodyTail: document.body.textContent?.trim().slice(-120),
        },
      }));
      log('export.open', dialog);
      await page.screenshot({ path: path.join(OUT, '2026-11-29_sil1416_export-open.png') });
      if (dialog.preview || dialog.lockConsent) {
        // FB-094: đồng ý khóa → chuỗi preview phải mở (KHÔNG bấm Lưu).
        if (dialog.lockConsent) {
          await page.evaluate(() => {
            const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Khóa & xem trước');
            if (btn) btn.click();
          });
          await sleep(2500);
        }
        const preview = await page.evaluate(() => Boolean([...document.querySelectorAll('[class*="modal"], [role="dialog"]')].find((d) => (d.textContent || '').includes('Xem trước Debit Note'))));
        log('export.preview', { preview });
        await page.screenshot({ path: path.join(OUT, '2026-11-29_sil1416_export-preview.png') });
        if (preview) ok('export-chain-opens', { ...dialog, preview });
        else fail('export-preview-after-consent', { preview });
      } else {
        fail('export-chain-opens', dialog);
      }
    } else {
      // Lô đang mở khóa → FB-094 consent trước; chấp nhận rồi xem preview.
      if (pickedState.export.present && !pickedState.export.disabled) {
        await page.evaluate(() => {
          const bar = document.querySelector('.debit-merge__toolbar-actions');
          [...(bar?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === 'Xuất Debit Note')?.click();
        });
        await sleep(1200);
        const consent = await page.evaluate(() => Boolean([...document.querySelectorAll('[role="dialog"], .confirm-box')].find((d) => (d.textContent || '').includes('Khóa chi phí để xuất Debit Note'))));
        log('export.consent', { consent });
        await page.screenshot({ path: path.join(OUT, '2026-11-29_sil1416_export-consent.png') });
        if (consent) ok('export-consent-opens', { consent });
        else fail('export-consent-opens', { consent });
      } else {
        fail('export-armed', pickedState);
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
