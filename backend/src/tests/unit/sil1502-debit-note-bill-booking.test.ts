// SIL-1502 (EXP-04) — Giấy báo nợ portal mất Bill khách: PDF chèn mã lô nội
// bộ ("— lô SHP-… (chốt từ snapshot khóa lô)") vào mô tả phí, Excel cột SO
// BILL trống trên dòng charge. Fix: lô Bill/Booking KHÁCH từ cùng một nguồn
// (kênh live-lot claims — SO BILL đọc renderData.billNumber) cho mọi format.
// Pure resolvers (db-free) + source-scan chốt wiring (backend unit không
// import db).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyLiveLotIdentityToFrozenLine,
  restateFrozenDescriptionWithBillRef,
  type DebitNoteLotBillingIdentity,
  type DebitNoteLotClaims,
} from '../../services/billing-export-live-identity';
import type { BillingDocumentLine } from '@tingting/shared';

const here = dirname(fileURLToPath(import.meta.url));
const sharedSource = readFileSync(join(here, '../../services/billing-export-shared.service.ts'), 'utf8');
const routeSource = readFileSync(join(here, '../../routes/portal/index.ts'), 'utf8');

function frozenLine(documentId: number, description: string): BillingDocumentLine {
  return {
    sourceType: 'ADHOC', sourceId: null, documentId,
    lineType: 'FREIGHT', typeLabel: 'Cước vận tải (auto)', unit: 'lần',
    description,
    renderData: { truckPlate: '88Q-99999', vehicleType: 'Xe tải 5 tấn' },
    baseAmount: 1500000, netAmount: 1500000, taxAmount: 0, grossAmount: 1500000,
    sortOrder: 0,
  } as BillingDocumentLine;
}

const LOT = (overrides: Partial<DebitNoteLotBillingIdentity> = {}): DebitNoteLotBillingIdentity => ({
  shipmentId: 193,
  lotCode: 'SHP-2611-01011',
  billingTruckNo: null,
  actualTruckNo: null,
  cargoMode: 'LCL',
  vehicleType: 'Xe tải 5 tấn',
  ...overrides,
});

function claimsOf(identities: DebitNoteLotBillingIdentity[]): DebitNoteLotClaims {
  const lots = new Map<string, DebitNoteLotBillingIdentity>();
  for (const identity of identities) {
    lots.set(identity.lotCode, identity);
    lots.set(String(identity.shipmentId), identity);
  }
  return new Map([[77, lots]]);
}

const FROZEN_DESCRIPTION = 'Cước vận tải (auto) — lô SHP-2611-01011 (chốt từ snapshot khóa lô)';

// ─── Mô tả phí: Bill/Booking khách thay mã lô nội bộ ────────────────────────

test('mô tả phí in Bill/Booking khách thay mã lô nội bộ; cột SO BILL lấy cùng nguồn', () => {
  const out = applyLiveLotIdentityToFrozenLine(
    frozenLine(77, FROZEN_DESCRIPTION),
    claimsOf([LOT({ billNumber: 'LM-BL-777' })]),
  );
  assert.equal(out.description, 'Cước vận tải (auto) — Bill/Booking LM-BL-777 (chốt từ snapshot khóa lô)');
  assert.ok(!out.description.includes('SHP-2611-01011'), 'mã lô nội bộ không còn trên tài liệu khách');
  assert.equal(out.renderData?.billNumber, 'LM-BL-777', 'SO BILL đọc renderData.billNumber — cùng nguồn với mô tả');
});

test('lô không có Bill/Booking: mô tả giữ nguyên văn bản đóng băng, SO BILL để trống — không bịa ref', () => {
  const out = applyLiveLotIdentityToFrozenLine(
    frozenLine(77, FROZEN_DESCRIPTION),
    claimsOf([LOT()]),
  );
  assert.equal(out.description, FROZEN_DESCRIPTION);
  assert.equal(out.renderData?.billNumber ?? null, null);
});

test('bookingRef (lô nhập) cũng là ref khách hợp lệ', () => {
  const out = applyLiveLotIdentityToFrozenLine(
    frozenLine(77, FROZEN_DESCRIPTION),
    claimsOf([LOT({ billNumber: 'LM-BKG-2611' })]),
  );
  assert.ok(out.description.includes('Bill/Booking LM-BKG-2611'));
});

test('ref chỉ có khoảng trắng = không có ref (fallback nguyên văn)', () => {
  assert.equal(restateFrozenDescriptionWithBillRef(FROZEN_DESCRIPTION, '   '), FROZEN_DESCRIPTION);
});

// ─── Idempotent: enrich chạy 2 lần (route + renderer) không đổi kết quả ─────

test('re-statement idempotent — lần 2 không đụng lần 1 (regex claim key đã biến mất)', () => {
  const once = restateFrozenDescriptionWithBillRef(FROZEN_DESCRIPTION, 'LM-BL-777');
  const twice = restateFrozenDescriptionWithBillRef(once, 'LM-BL-777');
  assert.equal(twice, once);
});

// ─── Gộp kỳ nhiều lô: mỗi dòng theo ref của lô nó ───────────────────────────

test('GBN gộp 2 lô: mỗi dòng mang Bill/Booking của ĐÚNG lô mình', () => {
  const claims = claimsOf([
    LOT({ lotCode: 'SHP-A', shipmentId: 1, billNumber: 'BILL-A' }),
    LOT({ lotCode: 'SHP-B', shipmentId: 2, billNumber: 'BILL-B' }),
  ]);
  const outA = applyLiveLotIdentityToFrozenLine(
    frozenLine(77, 'Cước vận tải (auto) — lô SHP-A (chốt từ snapshot khóa lô)'), claims);
  const outB = applyLiveLotIdentityToFrozenLine(
    frozenLine(77, 'Phí và phát sinh thu khách (đã khóa) — lô SHP-B (chốt từ snapshot khóa lô)'), claims);
  assert.ok(outA.description.includes('Bill/Booking BILL-A'));
  assert.ok(outB.description.includes('Bill/Booking BILL-B'));
});

// ─── Tiền không đổi — chỉ danh tính lô được re-resolve ──────────────────────

test('Bill/Booking re-stamp KHÔNG đụng tiền (net/tax/gross/override giữ nguyên)', () => {
  const line = frozenLine(77, FROZEN_DESCRIPTION);
  const out = applyLiveLotIdentityToFrozenLine(
    line,
    claimsOf([LOT({ billNumber: 'LM-BL-777' })]),
  );
  assert.equal(out.baseAmount, line.baseAmount);
  assert.equal(out.netAmount, line.netAmount);
  assert.equal(out.taxAmount, line.taxAmount);
  assert.equal(out.grossAmount, line.grossAmount);
});

// ─── Source-scan wiring: loader lấy Bill/Booking + portal export enrich ─────

test('claims loader lấy blNumber/bookingRef từ shipments (cùng nguồn SO BILL)', () => {
  assert.ok(sharedSource.includes('blNumber: s.shipments.blNumber'));
  assert.ok(sharedSource.includes('bookingRef: s.shipments.bookingRef'));
  assert.ok(/billNumber:\s*row\.blNumber\?\.trim\(\)\s*\|\|\s*row\.bookingRef\?\.trim\(\)/.test(sharedSource));
});

test('portal /debit-notes/:id/export enrich dòng TRƯỚC khi render mọi format', () => {
  const handler = routeSource.slice(
    routeSource.indexOf("'/debit-notes/:id/export'"),
    routeSource.indexOf("router.get('/statement'"),
  );
  const enrichAt = handler.indexOf('doc.lines = await enrichLinesForDebitNoteRender(doc.lines)');
  const pdfAt = handler.indexOf('exportDebitNotePdf(doc,');
  assert.ok(enrichAt > 0, 'export enrich có mặt');
  assert.ok(pdfAt > enrichAt, 'enrich chạy trước exportDebitNotePdf');
  assert.ok(handler.indexOf('renderTemplatedXlsx(doc, snapshot)') > enrichAt, 'XLSX cũng sau enrich');
});
