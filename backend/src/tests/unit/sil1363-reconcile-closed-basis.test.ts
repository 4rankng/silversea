// FIN-01 REAL FAIL lần 2 (staging 29/11 trên build 7f3c8512, đợt Lần 12 ·
// 2026-11 · Phải thu — round 13, lô QA-E2E-1128-28265 / QATU1128000): the
// freeze lost the phụ phí dầu (legacy lock 118: freightAuto 3.978.000 +
// receivableTotal 3.998.800, KHÔNG có key fuelSurcharge — chụp trước khi fix
// SIL-1404 vào build), while the board ladder carried it (surchargeAmount
// 660.000 trên freight_rate_snapshots của chuyến 696) and the chốt recorded
// 4.638.000 (cước + dầu, trước khi board tính thêm chi-hộ 20.800). The
// exporter then had three irreconcilable numbers:
//   freeze (phía Debit Note) 3.998.800 — thiếu đúng phụ phí dầu 660.000;
//   đợt ghi nhận (round.amount) 4.638.000 — thiếu chi-hộ 20.800;
//   ladder hiện hành (phía "đợt đã chốt" bảng đối chiếu) 4.658.800.
// The bridge plan closed at residual −20.800 → block → [Lưu] disabled, and
// the OLD reconcile poured the fuel-less FROZEN basis into the record
// (target = Σ buildFrozenShipmentDebitLines) — "Đối chiếu theo phí đã khóa"
// không đổi gì: after it the bridge still blocked (Σ closedNet > amount) and
// the record itself would have lost the fuel.
// Pinned here:
//   1. the pure money chain with the EXACT staging numbers — before
//      reconcile the plan blocks (repro), after the fixed reconcile (amount
//      = Σ closed basis, per-lot basis recorded) the bridge carries the
//      660.000₫ fuel onto the note and the preview money law passes;
//   2. the reconcile law (source pins): the THU target is the đợt's recorded
//      closed truth — the per-lot chốt basis when recorded, else the SAME
//      board ladder cell the chốt act sums (thu.tongThu) — never the frozen
//      export basis; a lot with neither 409s naming the lot; the per-lot
//      basis is backfilled in the same transaction; TRA keeps the ladder
//      law (tra.tong1) and backfills too.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildFrozenShipmentDebitLines, buildRoundReconciliationBillLines } from '../../services/shipment-cost-lock-lines';
import {
  assertRoundIssuanceTotals,
  buildDebitRoundVarianceReport,
  buildRoundReconciliationPlan,
} from '../../services/debit-settlement-shared';
import { documentVatTotals } from '../../services/billing-document-shared.service';

const here = dirname(fileURLToPath(import.meta.url));
const roundsSource = readFileSync(join(here, '../../services/debit-settlement-rounds.service.ts'), 'utf8');
const costLockSource = readFileSync(join(here, '../../services/shipment-cost-lock.service.ts'), 'utf8');
const reconcileBodySource = roundsSource.slice(roundsSource.indexOf('export async function reconcileDebitSettlementRound'));

// The staging numbers, verbatim (round 13 / lock 118 / freight_rate_snapshots
// of trip 696 — qa repro 29/11 15:42Z).
const ROUND_13 = { id: 13, roundNo: 12, periodKey: '2026-11', vatRate: 0, amount: '4638000' };
const CUOC = 3_978_000;
const FUEL = 660_000;
const CHI_HO = 20_800;
const EXPORT_NET = CUOC + CHI_HO; // 3.998.800 — the fuel-less freeze
const LADDER_TONG_THU = CUOC + FUEL + CHI_HO; // 4.658.800 — the ladder's closed truth

/** The ACTIVE lock 118 snapshot — a legacy freeze: NO fuelSurcharge/approvedCost
 *  keys (hasSplit = false), receivableTotal already fuel-less. */
const LEGACY_FREEZE = {
  profit: 0, hqgsFee: 0, chiHoTotal: String(CHI_HO),
  freightAuto: CUOC, phatSinhFee: 0, payableTotal: null, zoneSurcharge: null,
  opsExpenseTotal: CHI_HO, receivableTotal: EXPORT_NET, unclassifiedFee: CHI_HO,
  externalFreightCost: null,
  freightPricingBasis: { action: 'LOCK', rateKey: 'CONT20', transportDate: '2026-11-28', priceVehicleSizeClassCode: 'CONT20.LIGHT' },
} as Record<string, unknown>;

describe('SIL-1363 REAL FAIL lần 2 — the staging money chain (pure)', () => {
  const lotName = 'QA-E2E-1128-28265';

  it('the legacy freeze prints the fuel-less note side — 3.998.800, thiếu đúng phụ phí dầu', () => {
    const lines = buildFrozenShipmentDebitLines(LEGACY_FREEZE, 'SHP-2611-00901', { vatRatePercent: ROUND_13.vatRate });
    const totals = documentVatTotals(lines);
    assert.equal(totals.net, EXPORT_NET);
    const freight = lines.filter((line) => line.lineType === 'FREIGHT').reduce((sum, line) => sum + (line.netAmount ?? line.baseAmount), 0);
    assert.equal(freight, CUOC);
    // The fuel lives nowhere in this freeze — the note CANNOT print it from
    // the frozen lines; only the bridge can carry it.
    assert.ok(!LEGACY_FREEZE.hasOwnProperty('fuelSurcharge'));
  });

  it('BEFORE reconcile (the repro): the bridge blocks at residual −20.800 → [Lưu] disabled', () => {
    // closedNet = board fallback (chotAmount NULL on the legacy lot row);
    // round.amount = the chốt-time record 4.638.000.
    const plan = buildRoundReconciliationPlan({
      round: { id: ROUND_13.id, roundNo: ROUND_13.roundNo, periodKey: ROUND_13.periodKey, amount: Number(ROUND_13.amount) },
      items: [{ shipmentId: 1514, billOrBooking: lotName, exportNet: EXPORT_NET, closedNet: LADDER_TONG_THU }],
    });
    assert.ok(plan.block, 'the repro state must block');
    assert.match(plan.block.message, /vượt số tiền đợt ghi nhận/);
    assert.match(plan.block.message, /4\.658\.800/);
    assert.deepEqual(plan.lines, []);
  });

  it('AFTER the fixed reconcile (amount = Σ closed basis, lot basis recorded): the note carries the 660.000₫ fuel', () => {
    // What reconcileDebitSettlementRound now writes: round.amount = Σ closed
    // basis (4.658.800) and the per-lot basis recorded on debit_settlement_round_lots.
    const plan = buildRoundReconciliationPlan({
      round: { id: ROUND_13.id, roundNo: ROUND_13.roundNo, periodKey: ROUND_13.periodKey, amount: LADDER_TONG_THU },
      items: [{ shipmentId: 1514, billOrBooking: lotName, exportNet: EXPORT_NET, closedNet: LADDER_TONG_THU }],
    });
    assert.equal(plan.block, null);
    assert.equal(plan.lines.length, 1);
    // The ONE bridge line carries exactly the phụ phí dầu the freeze lost.
    assert.equal(plan.lines[0]!.amount, FUEL);
    assert.equal(plan.lines[0]!.shipmentId, 1514);
    assert.match(plan.lines[0]!.label, new RegExp(lotName));

    // The preview money law on the SAME lines [Lưu] issues: frozen + bridge.
    const frozen = buildFrozenShipmentDebitLines(LEGACY_FREEZE, 'SHP-2611-00901', { vatRatePercent: ROUND_13.vatRate });
    const bridge = buildRoundReconciliationBillLines(plan, { vatRatePercent: ROUND_13.vatRate });
    const totals = documentVatTotals([...frozen, ...bridge]);
    assert.equal(totals.net, LADDER_TONG_THU);
    assert.doesNotThrow(() => assertRoundIssuanceTotals(totals, { ...ROUND_13, amount: String(LADDER_TONG_THU) }));

    // The dialog gate: variance reconciled (plan completes, basis present).
    const report = buildDebitRoundVarianceReport({
      round: { ...ROUND_13, amount: String(LADDER_TONG_THU), direction: 'THU' as const },
      closedBasis: 'CHOT_RECORDED',
      reconciliation: plan,
      lines: [{
        shipmentId: 1514,
        billOrBooking: lotName,
        exportNet: EXPORT_NET,
        closedNet: LADDER_TONG_THU,
        basisError: null,
        components: {
          cuocGoc: { export: CUOC, closed: CUOC, diff: 0 },
          phuPhiDau: { export: null, closed: FUEL, diff: null },
          chiPhiDuyet: { export: CHI_HO, closed: CHI_HO, diff: 0 },
          vat: { export: 0, closed: 0, diff: 0 },
        },
      }],
    });
    assert.equal(report.reconciled, true);
    assert.equal(report.totals.closedTotal, LADDER_TONG_THU);
  });
});

describe('SIL-1363 — the reconcile targets the recorded closed basis (source pins)', () => {
  const body = reconcileBodySource;

  it('the THU target reads the board ladder cell the chốt sums (thu.tongThu), never the frozen lines', () => {
    assert.match(body, /isTra \? row\.tra\.tong1 : row\.thu\.tongThu/);
    // The old defect — building the target from buildFrozenShipmentDebitLines
    // — must not come back inside the reconcile.
    assert.equal(body.includes('buildFrozenShipmentDebitLines'), false, 'the frozen basis is the EXPORT side, not the reconcile target');
  });

  it('a recorded per-lot chốt basis takes precedence; a lot with neither basis 409s naming the lot', () => {
    assert.match(body, /chotAmount: s\.debitSettlementRoundLots\.amount/);
    assert.match(body, /số tiền \$\{isTra \? 'phải trả' : 'phải thu'\} trên bảng điều động/);
  });

  it('the reconcile backfills the per-lot chốt basis in the same transaction as the recorded total', () => {
    const backfill = body.indexOf('await tx.update(s.debitSettlementRoundLots)');
    const roundWrite = body.indexOf('await tx.update(s.debitSettlementRounds)');
    const audit = body.indexOf('await tx.insert(s.auditLogs)');
    assert.ok(backfill > 0, 'the per-lot basis backfill write is missing');
    assert.ok(roundWrite > 0 && audit > roundWrite);
    assert.ok(backfill > roundWrite, 'the backfill rides the same tx as the recorded total');
    assert.match(body, /amount: String\(/);
  });

  it('the zero-variance control and the pre-flighted money law survive the retarget', () => {
    assert.match(body, /không có chênh lệch để đối chiếu/);
    const assertIdx = body.indexOf('assertRoundIssuanceTotals(');
    const writeIdx = body.indexOf('await tx.update(s.debitSettlementRounds)');
    assert.ok(assertIdx >= 0 && writeIdx > assertIdx);
  });
});

// ─── SIL-1363 acceptance (QA fail 3, staging a795bca4): the export works ────
// ─── WITHOUT the manual reconcile dance ─────────────────────────────────────
// The QA shape, verbatim: a legacy freeze WITHOUT the fuelSurcharge key prints
// 3.998.800 ₫ (cước 3.978.000 + chi hộ 20.800), the closed ladder carries all
// three components (…+ phụ phí dầu 660.000 = 4.658.800), and the round record
// is the drifted 4.638.000 (chi hộ missing at close time). "Tổng đợt chốt" —
// the money the chốt COVERS and the note must equal — is max(recorded, Σ
// per-lot closed basis) = 4.658.800.
describe('SIL-1363 acceptance — QA shape exports with the automatic bridge (no manual dance)', () => {
  const lotName = 'QA-E2E-1128-28265';
  const CHOT_TOTAL = Math.max(Number(ROUND_13.amount), LADDER_TONG_THU); // 4.658.800
  const qaPlan = () => buildRoundReconciliationPlan({
    round: { id: ROUND_13.id, roundNo: ROUND_13.roundNo, periodKey: ROUND_13.periodKey, amount: CHOT_TOTAL },
    items: [{ shipmentId: 1514, billOrBooking: lotName, exportNet: EXPORT_NET, closedNet: LADDER_TONG_THU }],
  });
  const qaLine = {
    shipmentId: 1514,
    billOrBooking: lotName,
    exportNet: EXPORT_NET,
    closedNet: LADDER_TONG_THU,
    basisError: null,
    components: {
      cuocGoc: { export: CUOC, closed: CUOC, diff: 0 },
      // The legacy freeze knows neither split key: phụ phí dầu is unknown on
      // the note side and the whole 20.800 bucket sits under chi phí đã duyệt
      // (buildDebitRoundVarianceLineComponents' documented unknown law).
      phuPhiDau: { export: null, closed: FUEL, diff: null },
      chiPhiDuyet: { export: CHI_HO, closed: CHI_HO, diff: 0 },
      vat: { export: null, closed: null, diff: null },
    },
  };

  it('(a)+(d) the automatic bridge carries the 660.000 ₫ phụ phí dầu; the note totals Tổng đợt chốt', () => {
    const plan = qaPlan();
    assert.equal(plan.block, null, 'the bridge must fire WITHOUT the reconcile act');
    assert.equal(plan.lines.length, 1);
    assert.equal(plan.lines[0]!.amount, FUEL);
    assert.equal(plan.lines[0]!.shipmentId, 1514);
    assert.match(plan.lines[0]!.label, /bổ sung từ bill trước \(QA-E2E-1128-28265\)/);

    const frozen = buildFrozenShipmentDebitLines(LEGACY_FREEZE, 'SHP-2611-00901', { vatRatePercent: ROUND_13.vatRate });
    const bridge = buildRoundReconciliationBillLines(plan, { vatRatePercent: ROUND_13.vatRate });
    const totals = documentVatTotals([...frozen, ...bridge]);
    // (d) export total = Tổng đợt chốt (cước + chi hộ + phụ phí dầu).
    assert.equal(totals.net, LADDER_TONG_THU);
    assert.doesNotThrow(() => assertRoundIssuanceTotals(totals, { ...ROUND_13, amount: String(CHOT_TOTAL) }));
  });

  it('(b) the reconciliation table attributes the bridge to Phụ phí dầu — 660.000 ₫ note side, totals equal', () => {
    const report = buildDebitRoundVarianceReport({
      round: { ...ROUND_13, direction: 'THU' as const },
      closedBasis: 'BOARD_FALLBACK',
      reconciliation: qaPlan(),
      lines: [qaLine],
    });
    const line = report.items[0]!;
    // The bridged component shows on the NOTE side — never '—'.
    assert.deepEqual(line.components.phuPhiDau, { export: FUEL, closed: FUEL, diff: 0 });
    assert.deepEqual(line.components.cuocGoc, { export: CUOC, closed: CUOC, diff: 0 });
    assert.deepEqual(line.components.chiPhiDuyet, { export: CHI_HO, closed: CHI_HO, diff: 0 });
    // The per-lot "Tổng trước thuế" row and the footer totals agree both sides.
    assert.equal(line.exportNet, LADDER_TONG_THU);
    assert.equal(line.closedNet, LADDER_TONG_THU);
    assert.equal(line.diff, 0);
    assert.equal(report.totals.exportNet, LADDER_TONG_THU);
    assert.equal(report.totals.closedNet, LADDER_TONG_THU);
    assert.deepEqual(report.componentTotals.phuPhiDau, { export: FUEL, closed: FUEL, diff: 0 });
    // The per-lot scan finds no divergence (every component agrees) and the
    // footer totals match; what remains is the RECORD's own drift (4.638.000
    // recorded vs the covered 4.658.800 — chi-hộ landed after chốt). The
    // pinned 'LỆCH CH_TỔNG' law names it on the net row; the audit-trailed
    // 'Đối chiếu theo phí đã khóa' act owns that realign, never the export.
    assert.deepEqual(report.firstMismatch, { shipmentId: 1514, billOrBooking: lotName, component: 'net', diff: 20_800 });
    assert.equal(report.mismatchCount, 0);
  });

  it('(c) the save gate opens without the manual reconcile — reconciled ⇔ the bridge completes', () => {
    const report = buildDebitRoundVarianceReport({
      round: { ...ROUND_13, direction: 'THU' as const },
      closedBasis: 'BOARD_FALLBACK',
      reconciliation: qaPlan(),
      lines: [qaLine],
    });
    assert.equal(report.reconciled, true);
    // The bridge's own evidence line names the carried money.
    assert.equal(report.reconciliation?.block ?? null, null);
    assert.equal(report.reconciliation?.lines[0]?.amount, FUEL);
  });
});

describe('SIL-1363 — the money-law anchor is "Tổng đợt chốt" (source pins)', () => {
  it('loadRoundVarianceCore anchors the bridge at max(recorded, Σ per-lot closed basis)', () => {
    const coreBody = roundsSource.slice(roundsSource.indexOf('async function loadRoundVarianceCore'));
    assert.match(coreBody, /const chotTotal = Math\.max\(Number\(round\.amount\), closedBasisTotal\)/);
    assert.match(coreBody, /amount: chotTotal \}/);
  });

  it('the preview money law asserts against the chốt-covered total (the recorded-anchor call shape stays)', () => {
    assert.match(roundsSource, /round = \{ \.\.\.round, amount: String\(reconciliation\.chotTotal\) \}/);
    // The pinned wiring literal (debit-note-money-law) stays byte-identical.
    assert.match(roundsSource, /assertRoundIssuanceTotals\(totals, round, isTra/);
  });

  it('the [Lưu] issuance keeps the half-money refusal and admits the covered total', () => {
    assert.match(
      costLockSource,
      /roundMoneyRecord = \{ \.\.\.roundMoneyRecord, amount: String\(Math\.max\(Number\(roundMoneyRecord\.amount\), totals\.net\)\) \}/,
    );
    assert.match(costLockSource, /roundMoneyRecord = \{ id: round\.id, roundNo: round\.roundNo, periodKey: round\.periodKey, amount: round\.amount, vatRate: round\.vatRate \}/);
    assert.match(costLockSource, /assertRoundIssuanceTotals\(totals, roundMoneyRecord\)/);
  });
});
