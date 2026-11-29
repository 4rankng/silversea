// Phiếu hoàn ứng — dấu vết §6.2: sự kiện hoàn tác/điều chỉnh (ai, lý do, lúc
// nào) và bút toán sổ tạm ứng đối ứng phải qua được lớp ánh xạ nguyên vẹn.
// Pure pins only (no db).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSettlementTrace } from '../../services/advance-settlement.service';

const at = (iso: string) => new Date(iso);

test('sự kiện ADVANCE_SETTLEMENT_* giữ nguyên lý do, người thực hiện và số đảo', () => {
  const trace = buildSettlementTrace(
    [],
    [
      {
        id: 1,
        userId: 9,
        actorName: 'Phạm Thị Hòa',
        payload: {
          event: 'FINANCIAL_ACTION_APPLIED',
          actionKind: 'ADVANCE_SETTLEMENT_REVERSAL',
          subjectId: 43,
          reason: 'Sai chiều tiền',
          appliedAt: '2026-11-29T14:55:00.000Z',
          ledgerEntryId: 77,
          deltaSnapshot: { reversalAmount: '43648' },
        },
        timestamp: at('2026-11-29T14:55:01.000Z'),
      },
    ],
  );
  assert.equal(trace.events.length, 1);
  assert.deepEqual(trace.events[0], {
    actionKind: 'ADVANCE_SETTLEMENT_REVERSAL',
    actorName: 'Phạm Thị Hòa',
    actorId: 9,
    reason: 'Sai chiều tiền',
    at: '2026-11-29T14:55:00.000Z',
    ledgerEntryId: 77,
    reversalAmount: '43648',
  });
});

test('hành động tài chính khác không phải dấu vết của phiếu hoàn ứng', () => {
  const trace = buildSettlementTrace(
    [],
    [
      {
        id: 2,
        userId: 3,
        actorName: 'Kế toán',
        payload: { actionKind: 'EXPENSE_VOUCHER_REVERSED', reason: 'không liên quan' },
        timestamp: at('2026-11-29T10:00:00.000Z'),
      },
    ],
  );
  assert.equal(trace.events.length, 0);
});

test('thiếu appliedAt thì lấy thời điểm ghi nhật ký; thiếu delta thì không có số đảo', () => {
  const trace = buildSettlementTrace(
    [],
    [
      {
        id: 3,
        userId: 5,
        actorName: null,
        payload: { actionKind: 'ADVANCE_SETTLEMENT_CORRECTION', reason: 'Điều chỉnh theo hóa đơn' },
        timestamp: at('2026-11-29T08:30:00.000Z'),
      },
    ],
  );
  assert.equal(trace.events.length, 1);
  assert.equal(trace.events[0].at, '2026-11-29T08:30:00.000Z');
  assert.equal(trace.events[0].reversalAmount, null);
  assert.equal(trace.events[0].actorName, null);
});

test('bút toán sổ tạm ứng giữ nguyên chiều nợ/có, ghi chú và thời điểm', () => {
  const trace = buildSettlementTrace(
    [
      { id: 70, txnType: 'OPS_SETTLEMENT', debit: '43648', credit: '0', note: 'Thanh toán và quyết toán tạm ứng', timestamp: at('2026-11-29T14:50:00.000Z') },
      { id: 77, txnType: 'ADJUSTMENT', debit: '0', credit: '43648', note: 'Hoàn tác phiếu hoàn ứng PT-2611-0034: Sai chiều tiền', timestamp: at('2026-11-29T14:55:00.000Z') },
    ],
    [],
  );
  assert.deepEqual(trace.ledgerEntries, [
    { id: 70, txnType: 'OPS_SETTLEMENT', debit: '43648', credit: '0', note: 'Thanh toán và quyết toán tạm ứng', timestamp: '2026-11-29T14:50:00.000Z' },
    { id: 77, txnType: 'ADJUSTMENT', debit: '0', credit: '43648', note: 'Hoàn tác phiếu hoàn ứng PT-2611-0034: Sai chiều tiền', timestamp: '2026-11-29T14:55:00.000Z' },
  ]);
});
