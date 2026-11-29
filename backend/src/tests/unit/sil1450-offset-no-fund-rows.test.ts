/**
 * SIL-1450 (id 1923) — pin nhánh cấn trừ (offset-only) của phiếu hoàn ứng:
 * đường ghi phiếu (ghi nhận / điều chỉnh / hoàn tác / gỡ tự đối trừ) KHÔNG
 * bao giờ tạo dòng quỹ — Sổ quỹ / Ngân hàng chỉ chứa dòng Phiếu thu / Phiếu chi
 * (treasuryMovements), nên phiếu hoàn ứng vắng khỏi sổ LÀ ĐÚNG nghiệp vụ (QA
 * 1128: 71 dòng không đổi across before/post/approved/reversed — không có dòng
 * ma 43.648 / 65.005). Nhánh TIỀN THẬT (real cash) tồn tại ở kênh phiếu tiền:
 * treasury.service.ts ghi treasuryMovements gốc + dòng đảo reversal — pin ở
 * mức branch statement, không có đường real-cash nào trong scope phiếu hoàn ứng.
 *
 * Unit pins only (no DB — static source scans, mẫu sil830).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (file: string) =>
  fs.readFileSync(path.resolve(process.cwd(), `src/services/${file}`), 'utf8');

const advanceSettlementSource = read('advance-settlement.service.ts');
const advanceSharedSource = read('advance-shared.service.ts');
const reversalSource = read('advance-settlement-reversal.service.ts');
const treasurySource = read('treasury.service.ts');

describe('SIL-1450 — phiếu hoàn ứng offset-only: không đường ghi dòng quỹ', () => {
  it('không service ghi phiếu hoàn ứng nào GHI dòng treasuryMovements (không dòng quỹ ma trên Sổ quỹ)', () => {
    // advance-shared chỉ ĐỌC treasuryMovements để tính tài khoản quỹ OPS —
    // hợp lệ; điều cấm là mọi đường GHI (insert/update/delete) dòng quỹ.
    for (const [file, source] of [
      ['advance-settlement.service.ts', advanceSettlementSource],
      ['advance-shared.service.ts', advanceSharedSource],
      ['advance-settlement-reversal.service.ts', reversalSource],
    ] as const) {
      for (const write of ['insert(s.treasuryMovements)', 'update(s.treasuryMovements)', 'delete(s.treasuryMovements)']) {
        assert.ok(!source.includes(write),
          `${file} không được ${write} — phiếu hoàn ứng chỉ là cấn trừ trên sổ tạm ứng`);
      }
    }
  });

  it('bút toán của phiếu hoàn ứng là sổ tạm ứng FORWARDER (OPS_SETTLEMENT / ADJUSTMENT), không phải tài khoản quỹ', () => {
    // applyNewSettlementEffects ghi OPS_SETTLEMENT; releaseAutoOffsetSettlements
    // và applyApprovedSettlementReversal ghi ADJUSTMENT — cùng entityType
    // FORWARDER trên sổ tạm ứng. Không có entityType quỹ/FUND trong ledger law.
    for (const [file, source] of [
      ['advance-settlement.service.ts', advanceSettlementSource],
      ['advance-shared.service.ts', advanceSharedSource],
    ] as const) {
      const postings = source.split('LedgerService.postEntry').length - 1;
      const forwarderScopes = source.split("entityType: 'FORWARDER'").length - 1;
      assert.ok(postings > 0, `${file} phải có postEntry`);
      assert.equal(forwarderScopes, postings,
        `${file}: mọi postEntry của đường ghi phiếu hoàn ứng phải là FORWARDER-scoped`);
    }
  });

  it('Sổ quỹ / Ngân hàng chỉ đọc dòng treasuryMovements — không có phiếu thu/chi thì không có dòng sổ', () => {
    assert.ok(treasurySource.includes('.from(s.treasuryMovements)'),
      'listTreasuryLedger phải FROM treasuryMovements');
    assert.ok(!treasurySource.includes('OPS_SETTLEMENT'),
      'Sổ quỹ không bao giờ đọc bút toán OPS_SETTLEMENT của phiếu hoàn ứng');
    // listTreasuryLedger rows chỉ phát sinh khi một phiếu tiền (Phiếu thu/chi)
    // đã tạo treasuryMovement — nguồn dòng là voucherCode/receiptId của phiếu tiền.
    assert.ok(treasurySource.includes('voucherCode') && treasurySource.includes('receiptCode'),
      'mỗi dòng sổ quỹ mang định danh phiếu thu/chi thật — không có dòng tổng hợp tự chế');
  });
});

describe('SIL-1450 — nhánh real-cash: chỉ kênh phiếu tiền, có dòng gốc + dòng đảo', () => {
  it('treasury.service ghi dòng quỹ gốc và dòng đảo reversal — real cash chỉ ở Phiếu thu/chi', () => {
    const movementInserts = treasurySource.split('insert(s.treasuryMovements)').length - 1;
    assert.ok(movementInserts >= 2,
      'kênh tiền thật phải có insert dòng gốc + insert dòng đảo (reversal) trên treasuryMovements');
    assert.ok(treasurySource.includes('const [reversal] = await executor.insert(s.treasuryMovements)'),
      'dòng đảo reversal phải là treasuryMovement thật của phiếu tiền');
  });
});
