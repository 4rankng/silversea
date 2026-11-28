// SIL-1355 (id 1693, K8.19, KB Ch.9 §9.6 / Ch.6 §6.3) — gộp hàng lẻ mới phải
// giữ ĐẦY ĐỦ tiền của Lô 1: CƯỚC (re-priced theo bảng giá nhóm) **và** PHỤ
// PHÍ NHIÊN LIỆU chính lô đó. Trước fix, writer của ghép viết snapshot Lô 1
// với surcharge 0 + fuel trace ids = 0 ⇒ kênh Phụ ps của bảng debit đọc
// UNSET (gate SIL-1081: một 0₫ chỉ là "0 tính được" khi còn fuel trace ids)
// ⇒ 320.000₫ biến mất khỏi Tổng phải thu sau gộp (P2-R89-D/E, nhóm
// cbebcbc5 — QA đo 3 lần trên 2 build).
//
// Luật sau fix (source-scan, unit-only tree — không db, không boot app):
//   1. insertRevMergeSnapshot nhận carry {surcharge, fuelNormId,
//      fuelPricePeriodId} — tổng row = amount + surcharge; trace ids
//      rateTerms/pricingTable vẫn 0 nguyên trạng (QA finding 09: hàng ghép
//      giải giá class-lane, KHÔNG qua engine id-based).
//   2. Lô 1 trip-less đọc mặt tiền snapshot mới nhất của chính lô (freight +
//      phụ phí + fuel ids) và mang nguyên khối carry qua CẢ BA nhánh ghi:
//      lane hit, nhập tay, lane miss (re-cite giữ nguyên SPLIT — nhánh cũ
//      đè totalAmount vào cước và xóa phụ phí).
//   3. Phụ phí 0₫ ĐÃ tính được (ids ≠ 0) vẫn hiện 0₫ sau gộp — carry map
//      verbatim cả ids, không phải "trống".
//   4. Nhiều kênh phụ phí (nhiên liệu + Lạch Huyện + phát sinh CUS): ghép
//      chỉ viết freight snapshot — bảng zone/ops/other-sell của Lô 1 không
//      bị đụng tới, giữ nguyên từng đồng.
//   5. Lô 2..N giữ nguyên luật 0₫ cited (SIL-1235 không regression): gọi
//      bare 0₫, KHÔNG carry.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const svc = readFileSync(join(here, '../../services/lcl-grouping.service.ts'), 'utf8');

const mergeSlice = () => svc.slice(
  svc.indexOf('export async function mergeLclRevGroup'),
  svc.indexOf('export async function setLclLotRevClass'),
);

const writerSlice = svc.slice(
  svc.indexOf('async function insertRevMergeSnapshot'),
  svc.indexOf('/** Latest shipment-level (trip-less) snapshot total for the lot'),
);

const carryHelperSlice = svc.slice(
  svc.indexOf('async function latestShipmentLevelSnapshotCarry'),
  svc.indexOf('// ─── Spec 23/10 (261023110000) — REV "Tách nhóm"'),
);

test('SIL-1355: snapshot writer nhận carry phụ phí + fuel trace ids, tổng = cước + phụ phí', () => {
  const m = writerSlice;
  // The carry parameter rides the writer signature.
  assert.match(m, /carrySurcharge\?: \{ surcharge: number; fuelNormId: number; fuelPricePeriodId: number \}/);
  // The synthesized row keeps the engine invariant totalAmount = cước + phụ phí.
  assert.match(m, /const surcharge = carrySurcharge\?\.surcharge \?\? 0;/);
  assert.match(m, /surcharge,/);
  assert.match(m, /total: amount \+ surcharge,/);
  // Fuel trace ids carry; the class-lane merge keeps rateTerms/pricingTable
  // at their BY-DESIGN zeros (QA finding 09 — id-based engine never ran).
  assert.match(m, /fuelPricePeriodId: carrySurcharge\?\.fuelPricePeriodId \?\? 0,/);
  assert.match(m, /fuelNormId: carrySurcharge\?\.fuelNormId \?\? 0,/);
  assert.match(m, /rateTermsId: 0,/);
  assert.match(m, /pricingTableId: 0,/);
});

test('SIL-1355: mặt tiền pre-merge chỉ đọc ở lô KHÔNG chuyến (nhánh trip giữ kênh phụ phí riêng)', () => {
  const m = mergeSlice();
  assert.match(m, /const principalFace = trip == null \? await latestShipmentLevelSnapshotCarry\(tx, row\.id\) : null;/);
});

test('SIL-1355: Lô 1 trip-less lane hit / nhập tay mang carry qua snapshot nhóm', () => {
  const m = mergeSlice();
  assert.match(m, /insertRevMergeSnapshot\(tx, row\.id, amount, note, sharePct, principalFace\?\.carry\)/);
});

test('SIL-1355: lane miss re-cite giữ SPLIT cước/phụ phí — không còn đè totalAmount thành cước trần', () => {
  const m = mergeSlice();
  assert.match(m, /insertRevMergeSnapshot\(tx, row\.id, principalFace\.freight, `Ghép cước thu khách — Lô 1 giữ 100% cước thu nhóm \(\$\{vehicleClass\.code\}\)`, 0, principalFace\.carry\)/);
  // The old collapse (totalAmount read inside the merge loop) is gone.
  assert.ok(!m.includes('latestShipmentLevelSnapshotAmount(tx, row.id)'),
    'lane-miss path must not collapse totalAmount into the freight face');
});

test('SIL-1355: face carry đọc ĐỦ cột của row mới nhất — phụ phí 0₫ tính được vẫn là 0₫ (ids ≠ 0)', () => {
  const m = carryHelperSlice;
  assert.match(m, /freightAmount: s\.freightRateSnapshots\.freightAmount,/);
  assert.match(m, /surchargeAmount: s\.freightRateSnapshots\.surchargeAmount,/);
  assert.match(m, /fuelNormId: s\.freightRateSnapshots\.fuelNormId,/);
  assert.match(m, /fuelPricePeriodId: s\.freightRateSnapshots\.fuelPricePeriodId,/);
  assert.match(m, /isNull\(s\.freightRateSnapshots\.tripId\)/);
  // Latest row wins (the same row the intake channel reads pre-merge).
  assert.match(m, /const latest = rows\.at\(-1\);/);
  // The carry maps the columns VERBATIM: a computed 0₫ surcharge (amount 0,
  // ids set) re-materializes as a computed 0₫, never as "unset".
  assert.match(m, /surcharge: Number\(latest\.surchargeAmount\),/);
  assert.match(m, /fuelNormId: latest\.fuelNormId,/);
  assert.match(m, /fuelPricePeriodId: latest\.fuelPricePeriodId,/);
});

test('SIL-1355: lô 2..N giữ nguyên cited 0₫ — không carry, không đụng tiền Lô 1', () => {
  const m = mergeSlice();
  assert.match(m, /insertRevMergeSnapshot\(tx, row\.id, 0, `\$\{LCL_REV_MERGE_TAG\}/);
  assert.match(m, /Lô 1 giữ 100% cước thu nhóm/);
});

test('SIL-1355: nhiều kênh phụ phí — ghép chỉ viết freight snapshot, không đụng zone/ops của Lô 1', () => {
  const m = mergeSlice();
  assert.ok(!m.includes('opsExpenseEntries'), 'merge writes no ops rows');
  assert.ok(!m.includes('portZone'), 'merge writes no port-zone rows');
  assert.ok(!m.includes('otherSell'), 'merge writes no other-sell rows');
});
