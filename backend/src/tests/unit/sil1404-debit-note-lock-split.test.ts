// SIL-1404 (QA đợt Lần 12 · 2026-11 — Debit Note không xuất được: khóa lô
// 3.998.800 ₫ lệch chốt 4.638.000 ₫) — the lot-lock snapshot formula + the
// preview's two total rows, pinned db-free (BE unit-only law):
//   1. The freeze's receivable split: phụ phí dầu is its OWN line and
//      'Chi phí đã duyệt' its own — the fuel is NEVER subtracted into the
//      approved cost (the old lock-side read derived it as `bucket − phụ
//      phí`, giving 20.800 − 660.000 = −639.200). Ticket numbers: freight
//      3.978.000 + fuel 660.000 + approved 20.800, VAT 0 → lock total ==
//      settled total == 4.658.800 (the Debit Note bills the frozen customer
//      debt — cước + phụ phí + chi phí đã duyệt).
//   2. The variance split reads the FREEZE's own lines (legacy freezes keep
//      the documented unknown law — the bucket stays WHOLE under chi phí đã
//      duyệt, never a negative approved cost).
//   3. The preview's two total rows obey ONE rule: 'Tổng trước thuế' = Σ the
//      pre-VAT rows; 'Tổng' = trước thuế + VAT (VAT 0 → the two rows are
//      equal) — they can never disagree by an already-counted component.
//   4. Export unlocked when the totals match; the mismatch banner money is
//      formatVND ('3.998.800 ₫'), never raw unformatted digits.
//   5. Mở khóa → Khóa lại re-snapshots (every Khóa lô runs buildCostSnapshot
//      fresh — the old snapshot is never copied).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { vatForAmount } from '@tingting/shared';

import { debitMergeReceivableSplit } from '../../services/debit-merge.service';
import {
  buildDebitRoundVarianceLineComponents,
  buildDebitRoundVarianceReport,
  buildRoundReconciliationPlan,
  assertRoundIssuanceTotals,
} from '../../services/debit-settlement-shared';
import { buildFrozenShipmentDebitLines } from '../../services/shipment-cost-lock-lines';

const here = dirname(fileURLToPath(import.meta.url));
const lockSource = readFileSync(join(here, '../../services/shipment-cost-lock.service.ts'), 'utf8');

// ─── the ticket's numbers ───────────────────────────────────────────────────
// cước gốc 3.978.000 + phụ phí dầu 660.000 + chi phí đã duyệt 20.800, VAT 0.
const FREIGHT = 3_978_000;
const FUEL = 660_000;
const APPROVED = 20_800;
const TOTAL = FREIGHT + FUEL + APPROVED; // 4.658.800

const freezeSplit = debitMergeReceivableSplit({
  revenue: undefined,
  freightAuto: FREIGHT,
  psKnownTotal: null,
  opsChargeKnownTotal: APPROVED,
  psAutoKnownTotal: FUEL,
  zoneChargeKnownTotal: null,
});

/** The settled side's ladder (the chốt board cells the round summed). */
const ticketLadder = { cuoc: String(FREIGHT), phuPhi: String(FUEL), chiPhi: String(APPROVED) };

describe('SIL-1404 — the lot-lock snapshot formula (phụ phí dầu is its own line)', () => {
  it('ticket numbers: chi phí đã duyệt = 20.800 — NEVER 20.800 − 660.000 = −639.200', () => {
    assert.equal(freezeSplit.approvedCost, APPROVED);
    assert.notEqual(freezeSplit.approvedCost, APPROVED - FUEL);
  });

  it('phụ phí dầu freezes as its OWN line and the three lines sum to the lock total', () => {
    assert.equal(freezeSplit.freight, FREIGHT);
    assert.equal(freezeSplit.fuelSurcharge, FUEL);
    assert.equal(freezeSplit.total, TOTAL);
    assert.equal(
      (freezeSplit.freight ?? 0) + (freezeSplit.fuelSurcharge ?? 0) + (freezeSplit.approvedCost ?? 0),
      freezeSplit.total,
    );
  });

  it('lock total == settled total (4.658.800 — the Debit Note bills cước + phụ phí + chi phí đã duyệt)', () => {
    // The lock side: the frozen lines the note prints total the frozen debt.
    const lines = buildFrozenShipmentDebitLines(
      { receivableTotal: TOTAL, freightAuto: FREIGHT, fuelSurcharge: FUEL, approvedCost: APPROVED },
      'QA-E2E-1128-28265',
      { vatRatePercent: 0 },
    );
    const lockTotal = lines.reduce((sum, line) => sum + (line.netAmount ?? line.baseAmount), 0);
    // The settled side: the ladder the chốt summed.
    const settledTotal = FREIGHT + FUEL + APPROVED;
    assert.equal(lockTotal, TOTAL);
    assert.equal(lockTotal, settledTotal);
  });

  it('an unknown channel stays null — never a fabricated 0₫', () => {
    const partial = debitMergeReceivableSplit({
      revenue: undefined,
      freightAuto: FREIGHT,
      psKnownTotal: null,
      opsChargeKnownTotal: null,
      psAutoKnownTotal: null,
      zoneChargeKnownTotal: null,
    });
    assert.equal(partial.total, FREIGHT);
    assert.equal(partial.fuelSurcharge, null);
  });
});

describe('SIL-1404 — the lock-side component split (never bucket − phụ phí)', () => {
  it('the frozen split reads its OWN lines: 3.978.000 / 660.000 / 20.800 on both sides', () => {
    const components = buildDebitRoundVarianceLineComponents({
      direction: 'THU',
      exportNet: TOTAL,
      exportFreightNet: FREIGHT,
      exportFeeBucketNet: FUEL + APPROVED,
      exportSplit: { fuelSurcharge: FUEL, approvedCost: APPROVED },
      ladder: ticketLadder,
      closedNet: TOTAL,
    });
    assert.deepEqual(components.cuocGoc, { export: FREIGHT, closed: FREIGHT, diff: 0 });
    assert.deepEqual(components.phuPhiDau, { export: FUEL, closed: FUEL, diff: 0 });
    assert.deepEqual(components.chiPhiDuyet, { export: APPROVED, closed: APPROVED, diff: 0 });
    // The lines add back to the export total — never a fabricated split.
    assert.equal(
      (components.cuocGoc.export ?? 0) + (components.phuPhiDau.export ?? 0) + (components.chiPhiDuyet.export ?? 0),
      TOTAL,
    );
  });

  it('legacy freeze (no split keys): the bucket stays WHOLE under chi phí đã duyệt — never −639.200', () => {
    // The QA lot's pre-SIL-1404 snapshot: the frozen total lacked the fuel,
    // so the fee bucket is the approved 20.800 alone. The old derivation
    // subtracted the ladder's 660.000 into the approved cost (−639.200).
    const components = buildDebitRoundVarianceLineComponents({
      direction: 'THU',
      exportNet: FREIGHT + APPROVED,
      exportFreightNet: FREIGHT,
      exportFeeBucketNet: APPROVED,
      exportSplit: null,
      ladder: ticketLadder,
      closedNet: TOTAL,
    });
    assert.equal(components.chiPhiDuyet.export, APPROVED);
    assert.notEqual(components.chiPhiDuyet.export, APPROVED - FUEL);
    // The freeze captured no fuel line of its own — it reads unknown ('—'),
    // never a folded foreign fuel.
    assert.equal(components.phuPhiDau.export, null);
  });
});

describe('SIL-1404 — the preview total rows: Tổng = Tổng trước thuế + VAT', () => {
  const qaLine = [{
    shipmentId: 28265,
    billOrBooking: 'QA-E2E-1128-28265',
    exportNet: TOTAL,
    closedNet: TOTAL,
    components: buildDebitRoundVarianceLineComponents({
      direction: 'THU',
      exportNet: TOTAL,
      exportFreightNet: FREIGHT,
      exportFeeBucketNet: FUEL + APPROVED,
      exportSplit: { fuelSurcharge: FUEL, approvedCost: APPROVED },
      ladder: ticketLadder,
      closedNet: TOTAL,
    }),
  }];

  it('VAT 0: the two total rows are equal on BOTH sides (4.658.800)', () => {
    const report = buildDebitRoundVarianceReport({
      round: { id: 13, roundNo: 12, periodKey: '2026-11', direction: 'THU', vatRate: 0, amount: String(TOTAL) },
      lines: qaLine,
      closedBasis: 'CHOT_RECORDED',
    });
    // 'Tổng trước thuế' (Σ the pre-VAT rows) …
    assert.equal(report.totals.exportNet, TOTAL);
    assert.equal(report.totals.closedNet, TOTAL);
    // … == 'Tổng' (trước thuế + VAT, VAT 0).
    assert.equal(report.totals.exportGross, report.totals.exportNet);
    assert.equal(report.totals.closedGross, report.totals.closedNet);
    // lock total == settled total, and the export unlocks.
    assert.equal(report.totals.exportNet, report.totals.closedNet);
    assert.equal(report.reconciled, true);
  });

  it('VAT 8%: Tổng = trước thuế + VAT (never equal to, never short of, the pre-tax sum)', () => {
    const report = buildDebitRoundVarianceReport({
      round: { id: 13, roundNo: 12, periodKey: '2026-11', direction: 'THU', vatRate: 8, amount: String(TOTAL) },
      lines: qaLine,
      closedBasis: 'CHOT_RECORDED',
    });
    assert.equal(report.totals.closedNet, TOTAL);
    assert.equal(report.totals.closedVat, vatForAmount(TOTAL, 8));
    assert.equal(report.totals.closedGross, TOTAL + vatForAmount(TOTAL, 8));
    assert.equal(report.totals.exportGross, report.totals.closedGross);
  });

  it('the totals never disagree by an already-counted component: Tổng − Tổng trước thuế == VAT', () => {
    const report = buildDebitRoundVarianceReport({
      round: { id: 13, roundNo: 12, periodKey: '2026-11', direction: 'THU', vatRate: 10, amount: String(TOTAL) },
      lines: qaLine,
      closedBasis: 'CHOT_RECORDED',
    });
    assert.equal(
      (report.totals.closedGross ?? 0) - (report.totals.closedNet ?? 0),
      report.totals.closedVat,
    );
    assert.equal(
      (report.totals.exportGross ?? 0) - (report.totals.exportNet ?? 0),
      report.totals.exportVat,
    );
  });

  it('export unlocked when the totals match (the bridge has nothing to carry)', () => {
    const plan = buildRoundReconciliationPlan({
      round: { id: 13, roundNo: 12, periodKey: '2026-11', amount: TOTAL },
      items: [{ shipmentId: 28265, billOrBooking: 'QA-E2E-1128-28265', exportNet: TOTAL, closedNet: TOTAL }],
    });
    assert.deepEqual(plan, { lines: [], block: null });
    assert.doesNotThrow(() => assertRoundIssuanceTotals(
      { net: TOTAL, tax: 0, gross: TOTAL },
      { id: 13, roundNo: 12, periodKey: '2026-11', amount: String(TOTAL), vatRate: 0 },
    ));
  });
});

describe('SIL-1404 — the mismatch banner money is formatVND (owner ruling 29/11)', () => {
  it('the banner prints thousand-separated ₫ — never raw unformatted digits', () => {
    assert.throws(
      () => assertRoundIssuanceTotals(
        { net: 3_998_800, tax: 0, gross: 3_998_800 },
        { id: 13, roundNo: 12, periodKey: '2026-11', amount: '4638000', vatRate: 0 },
      ),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        const message = 'message' in error ? String(error.message) : '';
        assert.match(message, /bảng khóa lô cho 3\.998\.800 ₫/);
        assert.match(message, /đợt đã chốt 4\.638\.000 ₫/);
        assert.doesNotMatch(message, /(?<!\d)3998800(?!\d)/, 'no raw unformatted money digits');
        assert.doesNotMatch(message, /(?<!\d)4638000(?!\d)/, 'no raw unformatted money digits');
        // The guidance names the repair route (Mở khóa → Khóa lại re-snapshots).
        assert.match(message, /Mở khóa lô/);
        assert.match(message, /khóa lại/);
        assert.match(message, /chụp lại toàn bộ số tiền/);
        return true;
      },
    );
  });

  it('matching totals never throw — the export stays unlocked', () => {
    assert.doesNotThrow(() => assertRoundIssuanceTotals(
      { net: 4_658_800, tax: 0, gross: 4_658_800 },
      { id: 13, roundNo: 12, periodKey: '2026-11', amount: '4658800', vatRate: 0 },
    ));
  });
});

describe('SIL-1404 — XLSX Debit Note ô tiền = number cell ₫ định dạng (owner ruling 29/11)', () => {
  it('every Debit Note money cell carries the ₫ number format — never a bare or đ-suffixed cell', () => {
    const xlsxSource = readFileSync(join(here, '../../services/billing-export-debit-note-xlsx.service.ts'), 'utf8');
    const moneyFmts = xlsxSource.match(/const moneyFmt = '[^']+';/g) ?? [];
    assert.ok(moneyFmts.length >= 2, 'both Debit Note renderers own a money format');
    for (const line of moneyFmts) {
      assert.equal(line, `const moneyFmt = '#,##0" ₫"';`, `money cells use the ₫ format: ${line}`);
    }
    assert.doesNotMatch(xlsxSource, /numFmt = '#,##0" đ"'/, '₫ is the ONLY VND symbol — never đ');
  });
});

describe('SIL-1404 — Mở khóa → Khóa lại re-snapshots (recompute, never a copied snapshot)', () => {
  it('every Khóa lô freezes a FRESH snapshot through buildCostSnapshot', () => {
    const lockBody = lockSource.slice(
      lockSource.indexOf('export async function lockShipmentCost'),
      lockSource.indexOf('export interface UnlockShipmentCostInput'),
    );
    assert.match(lockBody, /const snapshot = await buildCostSnapshot\(input\.shipmentId, tx\);/,
      'the lock writer recomputes the snapshot on every lock — an unlock → relock never carries the old numbers');
  });

  it('the freeze writes the split keys from the board read (fuel its own line, approved cost its own)', () => {
    const freezeBody = lockSource.slice(
      lockSource.indexOf('async function buildCostSnapshot'),
      lockSource.indexOf('export interface LockShipmentCostInput'),
    );
    assert.match(freezeBody, /const mergeSplit = mergeItem\?\.control\.receivableSplit \?\? null;/);
    assert.match(freezeBody, /fuelSurcharge: mergeSplit\?\.fuelSurcharge \?\? null,/);
    assert.match(freezeBody, /approvedCost: mergeSplit\?\.approvedCost \?\? null,/);
    assert.doesNotMatch(freezeBody, /approvedCost:.*-/,
      'the approved cost is never computed by subtracting the fuel surcharge');
  });
});
