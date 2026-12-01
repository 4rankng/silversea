// SIL-1503 (EXP-05) — PDF Giấy báo nợ mất tên khách ('Khách hàng: Chưa xác
// định') và in raw status enum ('Trạng thái: SENT'). Fix: header PDF dùng tên
// khách từ record portal (cùng live resolver với đường XLSX — entityName đóng
// băng thường để trống) + trạng thái localize qua nguồn nhãn DÙNG CHUNG với
// portal card (DEBIT_NOTE_STATUS_LABELS trong @tingting/shared). Pure seam +
// source-scan (backend unit không import db).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEBIT_NOTE_STATUS_LABELS } from '@tingting/shared';
import { customerDebitNotePdfHeaderLines } from '../../services/pdf-export.service';

const here = dirname(fileURLToPath(import.meta.url));
const routeSource = readFileSync(join(here, '../../routes/portal/index.ts'), 'utf8');
const feSource = readFileSync(
  join(here, '../../../../frontend/src/pages/portal/PortalDebitNotesPage.tsx'), 'utf8');

// ─── Header identity lines ──────────────────────────────────────────────────

test('header PDF in tên khách từ record portal — hết "Chưa xác định" khi có tên', () => {
  const [customerLine] = customerDebitNotePdfHeaderLines('Long Minh', 'SENT');
  assert.equal(customerLine, 'Khách hàng: Long Minh');
});

test('khách chưa có tên → fallback "Chưa xác định" (không để trống)', () => {
  assert.equal(customerDebitNotePdfHeaderLines(null, 'SENT')[0], 'Khách hàng: Chưa xác định');
  assert.equal(customerDebitNotePdfHeaderLines('   ', 'SENT')[0], 'Khách hàng: Chưa xác định');
});

test('trạng thái localize theo portal card — SENT = "Đã gửi", không raw enum', () => {
  assert.equal(customerDebitNotePdfHeaderLines('Long Minh', 'SENT')[1], 'Trạng thái: Đã gửi');
  assert.ok(!customerDebitNotePdfHeaderLines('Long Minh', 'SENT')[1].includes('SENT'));
});

test('mọi trạng thái đều có nhãn — không bao giờ lọt raw enum ra tài liệu khách', () => {
  for (const status of Object.keys(DEBIT_NOTE_STATUS_LABELS)) {
    const line = customerDebitNotePdfHeaderLines('Long Minh', status as never)[1];
    assert.ok(!line.includes(status), `${status} rò raw enum`);
  }
});

// ─── Nguồn nhãn dùng chung — portal card parity (không map cục bộ) ──────────

test('DEBIT_NOTE_STATUS_LABELS = nguồn nhãn portal record (8 trạng thái, đúng chữ)', () => {
  assert.deepEqual(DEBIT_NOTE_STATUS_LABELS, {
    DRAFT: 'Bản nháp',
    SENT: 'Đã gửi',
    PENDING_CONFIRM: 'Chờ xác nhận',
    CONFIRMED: 'Đã xác nhận',
    PARTIAL_PAID: 'Thanh toán một phần',
    PAID: 'Đã thanh toán',
    REJECTED: 'Đang tranh chấp',
    CANCELED: 'Đã hủy',
  });
});

test('portal card FE dùng CHUNG map — không còn bản sao cục bộ', () => {
  assert.ok(feSource.includes('DEBIT_NOTE_STATUS_LABELS'), 'FE import nguồn chung');
  assert.ok(!feSource.includes('const STATUS_LABELS'), 'map cục bộ đã gỡ');
});

// ─── Wiring: route cấp tên cho PDF từ identity resolver ──────────────────────

test('portal export route resolve identity TRƯỚC exportDebitNotePdf và truyền tên khách', () => {
  const handler = routeSource.slice(
    routeSource.indexOf("'/debit-notes/:id/export'"),
    routeSource.indexOf("router.get('/statement'"),
  );
  const identityAt = handler.indexOf('resolveBillingDocumentIdentity(doc,');
  const pdfAt = handler.indexOf('exportDebitNotePdf(doc,');
  assert.ok(identityAt > 0, 'identity resolver có mặt');
  assert.ok(pdfAt > identityAt, 'resolve trước render');
  assert.ok(handler.slice(pdfAt).startsWith('exportDebitNotePdf(doc, identity'), 'tên khách đi vào PDF');
});
