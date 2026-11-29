#!/usr/bin/env node
/**
 * SIL-1264 / SIL-1359 / SIL-1360 — repro/verify drive (local dev stack).
 *
 * Measures the three handover (29/11) confirmed-fail symptoms on build 9ebba0a5:
 *
 *   SIL-1264  /shipments/document-debt @390 (Kế toán): every card shows all
 *             three layer cells (Lớp 1 e-POD / Lớp 2 bộ hồ sơ / Lớp 3 phiếu
 *             phơi) inside the viewport, and the intro paragraph wraps inside
 *             390px (was 545px, cut mid-word).
 *   SIL-1359  lot review @1440 (Vận hành): GET /api/shipments/operational-sites
 *             answers 200 for role OPS (was 403 → 'Không thể tải danh sách nhà
 *             máy của khách hàng' banner + empty NHÀ MÁY cell).
 *   SIL-1360  /finance @390 + @360 (Kế toán): the chart value labels never sit
 *             on the y-axis captions, and the whole chart card (title + legend)
 *             stays inside the viewport at 360px.
 *
 * Usage: node qa/scripts/2026-11-29-sil1264-1359-1360-repro.mjs
 * Env:   BASE_URL (default http://localhost:7175), USER_PASS (default Abc123)
 * Out:   qa/2026-11-29_sil1264-1359-1360/
 */
import puppeteer from 'puppeteer';
import { mkdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.BASE_URL || 'http://localhost:7175';
const PASS = process.env.USER_PASS || 'Abc123';
const OUT = join(process.cwd(), 'qa', '2026-11-29_sil1264-1359-1360');
mkdirSync(OUT, { recursive: true });
const LOG = join(OUT, 'drive.log');

const log = (...a) => {
  const line = a.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' ');
  process.stdout.write(line + '\n');
  appendFileSync(LOG, line + '\n');
};

const failures = [];
function check(id, ok, detail) {
  log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
  if (!ok) failures.push(`${id}: ${JSON.stringify(detail)}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(page, username) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="text"], input[name="username"], input[autocomplete="username"]').fill(username);
  await page.locator('input[type="password"]').fill(PASS);
  await page.locator('button[type="submit"]').click();
  await page.waitForFunction(() => !/\/login/.test(location.pathname), { timeout: 20000 });
  log(`login ok ${username} →`, page.url());
}

const browser = await puppeteer.launch({ headless: 'new' });

try {
  /* ── SIL-1264 — document-debt @390 (hoapt) ──────────────────────────── */
  {
    // A fresh incognito context per section: pages share the default cookie
    // jar, and a second /login with a live session redirects away from the
    // form (Locator.fill then times out).
    const page = await (await browser.createBrowserContext()).newPage();
    await page.setViewport({ width: 390, height: 844 });
    await login(page, 'hoapt');
    await page.goto(`${BASE}/shipments/document-debt`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.doc-debt__table, .doc-debt__empty, .doc-debt__error', { timeout: 20000 });
    await sleep(1200);

    const m = await page.evaluate(() => {
      const vw = window.innerWidth;
      const hint = document.querySelector('.doc-debt__hint');
      const rows = Array.from(document.querySelectorAll('.doc-debt__table tbody tr')).slice(0, 8);
      const cells = rows.map((row) => Array.from(row.querySelectorAll('td')).map((td) => {
        const r = td.getBoundingClientRect();
        const overflowKids = Array.from(td.querySelectorAll('*'))
          .filter((k) => k.getBoundingClientRect().right > r.right + 1)
          .map((k) => `${k.tagName}.${(typeof k.className === 'string' ? k.className : '').split(' ')[0]}:"${(k.textContent || '').trim().slice(0, 24)}"`);
        return {
          label: td.getAttribute('data-label') || '',
          left: Math.round(r.left), right: Math.round(r.right), height: Math.round(r.height),
          inView: r.left >= -0.5 && r.right <= vw + 0.5 && r.height > 0,
          clipped: td.scrollWidth > td.clientWidth + 1,
          overflowKids,
          text: (td.textContent || '').trim().slice(0, 40),
        };
      }));
      const hr = hint ? hint.getBoundingClientRect() : null;
      return {
        vw,
        scrollWidth: document.documentElement.scrollWidth,
        hint: hr ? { width: Math.round(hr.width), right: Math.round(hr.right) } : null,
        rowCount: rows.length,
        cells,
      };
    });
    await page.screenshot({ path: join(OUT, '1264_390.png'), fullPage: true });
    log('SIL-1264 measure', JSON.stringify(m).slice(0, 2000));

    check('1264 no horizontal page overflow @390', m.scrollWidth <= 390, { scrollWidth: m.scrollWidth });
    check('1264 intro wraps ≤390px', !!m.hint && m.hint.width <= 390 && m.hint.right <= 390, m.hint);
    if (m.rowCount === 0) {
      check('1264 rows present', false, 'document-debt list EMPTY locally — card checks skipped');
    }
    for (const [ri, cells] of m.cells.entries()) {
      const layers = cells.filter((c) => c.label.startsWith('Lớp'));
      const layerInView = layers.filter((c) => c.inView).length;
      check(`1264 row${ri} all 3 layers in viewport`, layerInView === 3, layers.map((c) => ({ label: c.label, inView: c.inView, left: c.left, right: c.right })));
      check(`1264 row${ri} no cell mid-word clipped`, cells.every((c) => !c.clipped), cells.filter((c) => c.clipped).map((c) => ({ label: c.label, overflowKids: c.overflowKids })));
    }
    await page.close();
  }

  /* ── SIL-1359 — lot review as OPS (hoangnh) ─────────────────────────── */
  {
    const page = await (await browser.createBrowserContext()).newPage();
    await page.setViewport({ width: 1440, height: 900 });
    const siteCalls = [];
    page.on('response', (res) => {
      const u = res.url();
      if (u.includes('/api/shipments/operational-sites')) siteCalls.push({ url: u.replace(BASE, ''), status: res.status() });
    });
    await login(page, 'hoangnh');
    await page.goto(`${BASE}/shipments`, { waitUntil: 'domcontentloaded' });
    await sleep(1500);
    const lotHref = await page.evaluate(() => {
      const a = document.querySelector('a[href^="/shipments/"]');
      return a ? a.getAttribute('href') : null;
    });
    const lotPath = lotHref || '/shipments/2';
    await page.goto(`${BASE}${lotPath}`, { waitUntil: 'domcontentloaded' });
    await sleep(2500);

    const bodyText = await page.evaluate(() => document.body.innerText);
    const factory = await page.evaluate(() => {
      const comboboxes = Array.from(document.querySelectorAll('input[placeholder="Chọn nhà máy"], [role="combobox"]'));
      const pick = comboboxes.find((el) => (el.getAttribute('placeholder') || '').includes('nhà máy')) || null;
      return {
        comboboxCount: comboboxes.length,
        value: pick ? pick.value : null,
        bodyHasFactoryName: /ASKEY|XƯỞNG|xưởng|Nhà máy [A-ZĂÂĐÊÔƠƯ]/i.test(document.body.innerText),
      };
    });
    await page.screenshot({ path: join(OUT, '1359_ops_lot.png'), fullPage: true });
    log('SIL-1359 measure', JSON.stringify({ lotPath, siteCalls, factory }));

    check('1359 no factory-list error banner', !bodyText.includes('Không thể tải danh sách nhà máy'), { lot: lotPath });
    check('1359 operational-sites answered 200 for OPS', siteCalls.length > 0 && siteCalls.every((c) => c.status === 200), siteCalls);
    check('1359 NHÀ MÁY resolved on the lot', factory.comboboxCount === 0 || (factory.value && factory.value.length > 0) || factory.bodyHasFactoryName, factory);
    await page.close();
  }

  /* ── SIL-1360 — /finance @390 + @360 (hoapt) ────────────────────────── */
  for (const width of [390, 360]) {
    const page = await (await browser.createBrowserContext()).newPage();
    await page.setViewport({ width, height: 844 });
    await login(page, 'hoapt');
    await page.goto(`${BASE}/finance`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => Array.from(document.querySelectorAll('.wf-card.wf-chart')).some((el) => el.textContent.includes('Doanh thu và lợi nhuận gộp') && el.querySelector('svg text')),
      { timeout: 20000 },
    );
    await page.evaluate(() => {
      const card = Array.from(document.querySelectorAll('.wf-card.wf-chart')).find((el) => el.textContent.includes('Doanh thu và lợi nhuận gộp theo tháng'));
      card?.scrollIntoView({ block: 'center' });
    });
    await sleep(400);

    const m = await page.evaluate((vw) => {
      const card = Array.from(document.querySelectorAll('.wf-card.wf-chart')).find((el) => el.textContent.includes('Doanh thu và lợi nhuận gộp theo tháng'));
      if (!card) return { found: false };
      const texts = Array.from(card.querySelectorAll('svg text'));
      const classify = (t) => {
        const s = (t.textContent || '').trim();
        if (/tr₫$/.test(s)) return 'caption';
        if (/^T\d+$/.test(s)) return 'month';
        if (/(Tr|₫)$/.test(s)) return 'value';
        return 'other';
      };
      const box = (t) => {
        const r = t.getBoundingClientRect();
        return { text: (t.textContent || '').trim(), kind: classify(t), left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      const captions = texts.map(box).filter((b) => b.kind === 'caption');
      const values = texts.map(box).filter((b) => b.kind === 'value');
      const overlaps = [];
      for (const v of values) {
        for (const c of captions) {
          const hit = v.left < c.right + 4 && v.right > c.left - 4 && v.top < c.bottom + 2 && v.bottom > c.top - 2;
          if (hit) overlaps.push({ value: v.text, caption: c.text, valueBox: [v.left, v.right], captionBox: [c.left, c.right] });
        }
      }
      const r = card.getBoundingClientRect();
      const ttl = card.querySelector('.ttl')?.getBoundingClientRect();
      const legend = card.querySelector('.wf-legend')?.getBoundingClientRect();
      const offenders = Array.from(document.querySelectorAll('body *'))
        .map((el) => {
          const b = el.getBoundingClientRect();
          return { tag: el.tagName + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''), right: Math.round(b.right), left: Math.round(b.left), width: Math.round(b.width) };
        })
        .filter((b) => b.width > 0 && (b.right > vw + 1 || b.left < -1))
        .sort((a, b) => b.right - a.right)
        .slice(0, 10);
      return {
        found: true,
        vw,
        desc: card.querySelector('svg desc')?.textContent || null,
        allTexts: texts.map(box).map((b) => `${b.kind}:${b.text}`),
        scrollWidth: document.documentElement.scrollWidth,
        card: { left: Math.round(r.left), right: Math.round(r.right) },
        ttl: ttl ? { left: Math.round(ttl.left), right: Math.round(ttl.right) } : null,
        legend: legend ? { left: Math.round(legend.left), right: Math.round(legend.right) } : null,
        captions: captions.map((c) => [c.text, Math.round(c.left), Math.round(c.right)]),
        values: values.map((v) => [v.text, Math.round(v.left), Math.round(v.right)]),
        overlaps,
        offenders,
      };
    }, width);
    await page.screenshot({ path: join(OUT, `1360_${width}.png`), fullPage: true });
    log(`SIL-1360 measure @${width}`, JSON.stringify(m).slice(0, 2400));

    if (!m.found) {
      check(`1360 chart card present @${width}`, false, 'chart card not found (no data?)');
    } else {
      check(`1360 value labels clear of axis captions @${width}`, m.overlaps.length === 0, m.overlaps);
      check(`1360 value labels inside viewport @${width}`, m.values.every(([, l, r]) => l >= 0 && r <= width), m.values);
      check(`1360 card inside viewport @${width}`, m.card.left >= -1 && m.card.right <= width + 1, m.card);
      check(`1360 card title inside viewport @${width}`, !!m.ttl && m.ttl.right <= width + 1, m.ttl);
      check(`1360 legend row inside viewport @${width}`, !!m.legend && m.legend.right <= width + 1, m.legend);
      check(`1360 no page overflow @${width}`, m.scrollWidth <= width, { scrollWidth: m.scrollWidth, offenders: m.offenders.slice(0, 5) });
    }
    await page.close();
  }
} finally {
  await browser.close();
}

log(failures.length === 0 ? 'ALL GREEN' : `${failures.length} FAILURES`);
if (failures.length > 0) {
  log(JSON.stringify(failures, null, 1));
  process.exitCode = 1;
}
