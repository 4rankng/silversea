// SIL-1445 (id 1918) — resubmitting the receipt just recorded must be
// recognised as the same receipt ("trả kết quả đã ghi nhận và chỉ rõ phiếu
// cũ"), a different content under the same code must explain the conflict and
// reconcile (đối chiếu), and NO message may ever instruct minting a new code
// for the same payment (owner AC).
// Pure unit tests only (no app boot, no DB — the 2026-10-19 owner ruling).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isIdenticalPaymentReceipt,
  paymentReceiptConflictMessage,
  paymentReceiptLegacyMessage,
} from '../../services/payment-allocation.service';

describe('SIL-1445 payment receipt resubmission', () => {
  it('identical content (customer + requestHash) is a replay, not a conflict', () => {
    const existing = { customerId: 7, requestHash: 'abc' };
    assert.equal(isIdenticalPaymentReceipt(existing, { customerId: 7, requestHash: 'abc' }), true);
    assert.equal(isIdenticalPaymentReceipt(existing, { customerId: 8, requestHash: 'abc' }), false);
    assert.equal(isIdenticalPaymentReceipt(existing, { customerId: 7, requestHash: 'def' }), false);
  });

  it('conflict message names the old receipt and reconciles — never asks for a new code', () => {
    const message = paymentReceiptConflictMessage('QA-AUD/00862', {
      customerId: 7,
      receivedAmount: 17863,
      createdAt: new Date('2026-11-29T09:00:00.000Z'),
    });
    assert.ok(message.includes('QA-AUD/00862'));
    assert.ok(message.includes('17.863'));
    assert.ok(message.includes('Đối chiếu'));
    assert.ok(!/mã (biên lai )?mới/i.test(message), message);
    assert.ok(!message.includes('dùng mã'), message);
  });

  it('legacy message points at the old ledger record and keeps the code', () => {
    const message = paymentReceiptLegacyMessage('QA-PORTAL/000753', {
      entityId: 7,
      total: 17453,
      timestamp: new Date('2026-11-29T09:00:00.000Z'),
    });
    assert.ok(message.includes('QA-PORTAL/000753'));
    assert.ok(message.includes('17.453'));
    assert.ok(message.includes('giữ nguyên mã'));
    assert.ok(!/mã (biên lai )?mới/i.test(message), message);

    const bare = paymentReceiptLegacyMessage('QA-PORTAL/000753', null);
    assert.ok(bare.includes('giữ nguyên mã'));
    assert.ok(!/mã (biên lai )?mới/i.test(bare), bare);
  });
});
