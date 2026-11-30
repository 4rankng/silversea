import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// SIL-1454 (id 1928) — QA 30/11 repro trên build a795bca4: 2 yêu cầu
// POST /api/accounting/deposits/51/refund GỬI ĐỒNG THỜI, khác Idempotency-Key,
// mỗi yêu cầu hoàn 15.001 ₫ → cả hai trả 200, 2 bút toán sổ quỹ (97 + 98),
// hoàn đúp 30.002 ₫. Luật KB §2.5.1 V12: chống ghi trùng — máy chủ khóa giao
// dịch khi ghi hoàn cược; tối đa 1 yêu cầu được ghi nhận.
//
// Logic chốt chặn nằm ở assertNotDuplicateRefundTick (pin thuần trong
// deposit-refund-duplicate-tick.test.ts). Kim này đóng băng phần NỐI DÂY
// trong markDepositRefunded — chỗ một refactor có thể làm rơi guard mà vẫn
// xanh mọi test kia, và không có seam db-free nào khác cho nó (BE unit-only
// ruling 2026-10-19): khóa FOR UPDATE serialize 2 tick, đọc tranche vừa post
// DƯỚI khóa, và từ chối TRƯỚC khi ghi bất kỳ bút toán nào.
const source = readFileSync(
  path.resolve(process.cwd(), 'src/services/deposit-refund-tracker.service.ts'),
  'utf8',
);

function markDepositRefundedBody(): string {
  const start = source.indexOf('export async function markDepositRefunded');
  assert.ok(start >= 0, 'markDepositRefunded phải còn tồn tại');
  const end = source.indexOf('\nexport ', start + 1);
  return source.slice(start, end === -1 ? source.length : end);
}

describe('SIL-1454 — write path tick hoàn cược giữ nguyên wiring chống ghi trùng', () => {
  const body = markDepositRefundedBody();

  test('dòng tracker khóa FOR UPDATE trước khi resolve tick', () => {
    assert.match(
      body,
      /from\(s\.depositRefundTrackers\)[\s\S]*?\.for\('update'\)/,
      '2 request đồng thời phải serialize trên khóa row-level của dòng cược',
    );
  });

  test('tranche vừa post được đọc dưới khóa và nạp cho guard', () => {
    assert.match(
      body,
      /refundPostedMovementId[\s\S]*?from\(s\.treasuryMovements\)[\s\S]*?refundPostedMovementId/,
      'guard phải thấy bút toán vừa ghi của tick trước (đọc dưới cùng khóa)',
    );
    assert.match(
      body,
      /assertNotDuplicateRefundTick\(\{[\s\S]*?lastPostedAt: row\.refundPostedAt,[\s\S]*?tranche: plan\.tranche,/,
      'guard nhận tranche của lần tick này đối chiếu lần post gần nhất',
    );
  });

  test('guard chạy TRƯỚC mọi bút toán sổ quỹ', () => {
    const guard = body.indexOf('assertNotDuplicateRefundTick(');
    const posting = body.indexOf('LedgerService.postEntry');
    assert.ok(guard >= 0, 'markDepositRefunded phải gọi guard');
    assert.ok(posting >= 0, 'markDepositRefunded phải post ledger entry');
    assert.ok(guard < posting, 'yêu cầu trùng phải bị từ chối trước khi ghi bất kỳ bút toán nào');
  });
});
