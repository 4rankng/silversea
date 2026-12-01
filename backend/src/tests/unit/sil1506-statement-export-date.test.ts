// SIL-1506 (EXP-08) — Sao kê lọc 1 ngày 29/11 nhưng PDF + Excel vẫn chứa phiếu
// thu P2-R101-1247 ngày 28/11 (portal row + Accounting ledger ghi 29/11 cho
// cùng ref; export riêng 28/11 KHÔNG chứa phiếu này). QA-2: chỉ 1 dòng sai
// ngày trong sample, lặp lại cả browser Asia/Ho_Chi_Minh → lỗi server-side.
// Root cause: các bề mặt export cắt NGÀY UTC của instant
// (`toISOString().slice(0,10)` / host-tz toLocaleDateString) trong khi UI +
// bộ lọc dùng ngày Asia/Ho_Chi_Minh — instant 17:00Z in 28/11, UI 29/11.
// Fix: MỘT định nghĩa ngày nghiệp vụ (isoDateVn — Asia/Ho_Chi_Minh) cho bộ
// lọc + UI + PDF + XLSX.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isoDateVn } from '../../lib/vn-date';

const here = dirname(fileURLToPath(import.meta.url));
const renderSource = readFileSync(join(here, '../../services/statement-export-render.service.ts'), 'utf8');
const customerSource = readFileSync(join(here, '../../services/statement-customer.service.ts'), 'utf8');
const pdfSource = readFileSync(join(here, '../../services/pdf-export.service.ts'), 'utf8');

// ─── Ngày nghiệp vụ: Asia/Ho_Chi_Minh, không phụ thuộc host TZ ──────────────

test('P2-R101-1247: instant 28/11 17:00Z = 29/11 giờ VN — ngày nghiệp vụ đúng kỳ lọc', () => {
  assert.equal(isoDateVn('2026-11-28T17:00:00.000Z'), '2026-11-29');
});

test('giữa trưa UTC vẫn cùng ngày VN (không lật ngày bừa)', () => {
  assert.equal(isoDateVn('2026-11-29T04:00:00.000Z'), '2026-11-29');
});

test('ranh giới ngày VN theo +07:00 — 16:59Z còn hôm nay, 17:00Z sang hôm sau', () => {
  assert.equal(isoDateVn('2026-11-29T16:59:59.000Z'), '2026-11-29');
  assert.equal(isoDateVn('2026-11-29T17:00:00.000Z'), '2026-11-30');
});

test('chuỗi date-only giữ nguyên ngày (không lệch qua đêm UTC)', () => {
  assert.equal(isoDateVn('2026-11-29'), '2026-11-29');
});

// ─── Wiring: mọi bề mặt export dùng cùng định nghĩa ngày ────────────────────

test('XLSX + HTML statement: ô ngày dùng isoDateVn — hết toISOString().slice UTC', () => {
  assert.ok(renderSource.includes("isoDateVn(row.timestamp)"));
  assert.ok(!renderSource.includes('toISOString().slice(0, 10)'), 'không còn cắt ngày UTC');
  const isoUses = renderSource.split('isoDateVn(row.timestamp)').length - 1;
  assert.equal(isoUses, 2, 'cả ô ngày XLSX lẫn HTML');
});

test('unpaidTrips "Ngày phát sinh" + due-sort keys dùng isoDateVn (1 định nghĩa)', () => {
  assert.ok(customerSource.includes('date: isoDateVn(obligation.issueTimestamp)'));
  assert.ok(customerSource.includes('isoDateVn(a.issueTimestamp)'));
  assert.ok(customerSource.includes('isoDateVn(b.issueTimestamp)'));
  assert.ok(!customerSource.includes('issueTimestamp.slice(0, 10)'), 'hết slice UTC trong statement-customer');
});

test('PDF viDate pin Asia/Ho_Chi_Minh — không phụ thuộc timezone máy chủ', () => {
  const viDateBody = pdfSource.slice(pdfSource.indexOf('function viDate'), pdfSource.indexOf('function collectPdf'));
  assert.ok(viDateBody.includes("timeZone: 'Asia/Ho_Chi_Minh'"));
});
