// SIL-1363 (FIN-01) — the bridge law of a đợt-scoped Debit Note: "đối chiếu
// đủ mọi phát sinh trong đợt chốt (kể cả bill trước) vào Debit Note; nếu
// chặn thì nêu rõ dòng thiếu. Verify: xuất được Debit Note = tổng đợt chốt."
// Pure pins (no app boot, no DB — the 2026-10-19 owner ruling).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildRoundReconciliationPlan, type DebitRoundVarianceLineInput } from '../../services/debit-settlement-shared';
import { buildRoundReconciliationBillLines } from '../../services/shipment-cost-lock-lines';

const round = { id: 13, roundNo: 12, periodKey: '2026-11', amount: 4_638_000 };

const line = (overrides: Partial<DebitRoundVarianceLineInput> = {}): DebitRoundVarianceLineInput => ({
  shipmentId: 101,
  billOrBooking: 'QA-E2E-1128-28265',
  exportNet: 3_998_800,
  closedNet: 3_998_800,
  basisError: null,
  components: {
    cuocGoc: { export: null, closed: null, diff: null },
    phuPhiDau: { export: null, closed: null, diff: null },
    chiPhiDuyet: { export: null, closed: null, diff: null },
    vat: { export: null, closed: null, diff: null },
  },
  ...overrides,
});

describe('buildRoundReconciliationPlan — bridge đủ phát sinh đợt chốt vào Debit Note', () => {
  it('matched lines (the 120k+0 control) bridge nothing — the note stays byte-identical', () => {
    const plan = buildRoundReconciliationPlan({
      round: { ...round, amount: 120_000 },
      items: [
        line({ shipmentId: 101, exportNet: 120_000, closedNet: 120_000 }),
        line({ shipmentId: 102, billOrBooking: 'QA-R29-LCL-B', exportNet: 0, closedNet: 0 }),
      ],
    });
    assert.deepEqual(plan, { lines: [], block: null });
  });

  it('the QA case: a legacy round whose gap no lot can attribute becomes ONE named residual line (bill trước chưa gắn lô)', () => {
    const plan = buildRoundReconciliationPlan({ round, items: [line()] });
    assert.equal(plan.block, null);
    assert.equal(plan.lines.length, 1);
    assert.equal(plan.lines[0]!.shipmentId, null);
    assert.equal(plan.lines[0]!.amount, 639_200);
    assert.match(plan.lines[0]!.label, /khoản từ bill trước chưa gắn lô/);
  });

  it('a lot-level shortfall is bridged onto ITS lot, naming the bill', () => {
    const plan = buildRoundReconciliationPlan({
      round: { ...round, amount: 120_000 },
      items: [line({ exportNet: 100_000, closedNet: 120_000 })],
    });
    assert.equal(plan.block, null);
    assert.equal(plan.lines.length, 1);
    assert.equal(plan.lines[0]!.shipmentId, 101);
    assert.equal(plan.lines[0]!.amount, 20_000);
    assert.match(plan.lines[0]!.label, /bổ sung từ bill trước \(QA-E2E-1128-28265\)/);
  });

  it('the note equals the chốt total after the bridge (xuất được Debit Note = tổng đợt chốt)', () => {
    const plan = buildRoundReconciliationPlan({
      round,
      items: [
        line({ shipmentId: 101, exportNet: 3_998_800, closedNet: 4_100_000 }),
        line({ shipmentId: 102, billOrBooking: 'QA-R29-LCL-B', exportNet: 0, closedNet: 0 }),
      ],
    });
    assert.equal(plan.block, null);
    const bridged = 3_998_800 + plan.lines.reduce((sum, item) => sum + item.amount, 0);
    assert.equal(bridged, round.amount);
  });

  it('an export EXCEEDING the chốt blocks — and names the exact dòng', () => {
    const plan = buildRoundReconciliationPlan({
      round: { ...round, amount: 100_000 },
      items: [line({ exportNet: 120_000, closedNet: 100_000 })],
    });
    assert.deepEqual(plan.lines, []);
    assert.ok(plan.block);
    assert.match(plan.block!.message, /QA-E2E-1128-28265/);
    assert.match(plan.block!.message, /20\.000/);
  });

  it('a line missing its basis blocks — the basisError is the named reason', () => {
    const plan = buildRoundReconciliationPlan({
      round,
      items: [line({ exportNet: null, basisError: 'Lô chưa khóa chi phí — chưa có nền số liệu khóa để đối chiếu.' })],
    });
    assert.deepEqual(plan.lines, []);
    assert.ok(plan.block);
    assert.match(plan.block!.message, /QA-E2E-1128-28265/);
    assert.match(plan.block!.message, /Lô chưa khóa chi phí/);
  });

  it('a residual BELOW zero (recorded total under its own lines) blocks, never ghi thiếu', () => {
    const plan = buildRoundReconciliationPlan({
      round: { ...round, amount: 100_000 },
      items: [line({ exportNet: 120_000, closedNet: 120_000 })],
    });
    assert.deepEqual(plan.lines, []);
    assert.ok(plan.block);
    assert.match(plan.block!.message, /vượt số tiền đợt ghi nhận/);
  });
});

describe('buildRoundReconciliationBillLines — dòng phát sinh in ra Debit Note', () => {
  it('one ADHOC note row per bridge line, label printed, đợt VAT spread applied', () => {
    const rows = buildRoundReconciliationBillLines(
      { lines: [{ amount: 639_200, label: 'Phát sinh đợt chốt Lần 12 · 2026-11 — khoản từ bill trước chưa gắn lô' }] },
      { vatRatePercent: 0 },
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.sourceType, 'ADHOC');
    assert.equal(rows[0]!.lineType, 'ADHOC');
    assert.equal(rows[0]!.netAmount, 639_200);
    assert.equal(rows[0]!.taxAmount, 0);
    assert.match(rows[0]!.description ?? '', /khoản từ bill trước chưa gắn lô/);
  });

  it('a 10% đợt spreads VAT on the bridge line like the frozen lines', () => {
    const [row] = buildRoundReconciliationBillLines(
      { lines: [{ amount: 100_000, label: 'Phát sinh đợt chốt Lần 1 · 2026-11 — bổ sung từ bill trước (Bill X)' }] },
      { vatRatePercent: 10 },
    );
    assert.equal(row!.netAmount, 100_000);
    assert.equal(row!.taxAmount, 10_000);
    assert.equal(row!.grossAmount, 110_000);
  });
});
