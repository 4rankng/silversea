// Card 20260923_12 — shared nhà xe identity derivation for the chot-debit
// board and the Chọn Debit settlement service. Its own module so the board
// assembly and the settlement guards share ONE derivation with no
// service→service import cycle.
import { vatForAmount } from '@tingting/shared';
import { ApiError } from '../errors';
import { formatVND } from '../lib/format';

export interface CarrierDerivationEntry {
  plate: string | null;      // own-fleet plate (truck without a carrier owner)
  carrierId: number | null;  // trucks.carrier_id (subcontracted tractor)
  externalId: number | null; // external entity id when type is CUSTOMER
  externalPlate: string | null;
}

export function normalizeCarrierPlate(plate: string): string {
  return plate.trim().replace(/\s+/g, ' ').toUpperCase();
}

/** One canonical key per nhà xe identity; null = no identifiable carrier. */
export function carrierKeyForEntry(entry: CarrierDerivationEntry): string | null {
  if (entry.carrierId != null) return `CUST:${entry.carrierId}`;
  if (entry.externalId != null) return `CUST:${entry.externalId}`;
  if (entry.externalPlate) return `PLATE:${normalizeCarrierPlate(entry.externalPlate)}`;
  if (entry.plate) return 'OWN';
  return null;
}

/** Distinct keys for one lot's trips, first-seen order. */
export function carrierKeysForLot(entries: CarrierDerivationEntry[]): string[] {
  const keys: string[] = [];
  for (const entry of entries) {
    const key = carrierKeyForEntry(entry);
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

// ─── FIN-04 (QA 29/11) — the dispatch-saved group identity ──────────────────

/** The "phân bổ xe" identity a dispatch group assignment ("Gán xe nhóm")
 *  persists on the lot's active fulfillment — the SAME saved group Dispatch
 *  renders its named carrier from. Trips stamped by that flow carry only the
 *  carrier type and the money, so the payable close must resolve the vendor
 *  here ("ghép payable giữ nguyên nhà xe từ điều phối"). */
export interface PlannedCarrierIdentity {
  /** shipment_fulfillments.planned_carrier_type — 'OWN' | 'EXTERNAL'. */
  carrierType: string | null;
  /** shipment_fulfillments.planned_external_carrier_id (customers.id). */
  externalCarrierId: number | null;
}

/** One canonical carrier key from the saved group identity; null = none. */
export function plannedCarrierKey(planned: PlannedCarrierIdentity | null | undefined): string | null {
  if (planned == null) return null;
  if (planned.carrierType === 'EXTERNAL') {
    return planned.externalCarrierId != null ? `CUST:${planned.externalCarrierId}` : null;
  }
  if (planned.carrierType === 'OWN') return 'OWN';
  return null;
}

/** One lot's carrier keys: for a grouped lot the saved group is the vendor
 *  truth (a reissued partner never re-identifies the group); otherwise the
 *  trips derive as always, with the saved plan only filling a lot whose trips
 *  yield nothing. */
export function lotCarrierKeys(
  entries: CarrierDerivationEntry[],
  planned: PlannedCarrierIdentity | null | undefined,
  grouped: boolean,
): string[] {
  const planKey = plannedCarrierKey(planned);
  if (grouped && planKey != null) return [planKey];
  const keys = carrierKeysForLot(entries);
  if (keys.length > 0) return keys;
  return planKey != null ? [planKey] : [];
}

// ─── QA13-09 — the board's Cước trả ĐV cell law (ONE law: board + Chọn Debit)

/** One active trip's vendor-money stamp
 *  (trip_carrier_info.external_freight_cost as the wire returns it). */
export interface DebitCarrierTripMoney {
  externalFreightCost: string | number | null;
}

export interface DebitCarrierPayableCell {
  /** VND wire string (money fields string|null); null = Chưa xác định. */
  value: string | null;
  known: boolean;
}

/**
 * Cước trả ĐV law, pure — ONE derivation for the Kiểm soát lô hàng board
 * and the Chọn Debit settlement facts (each used to carry a private copy,
 * and both dropped a REAL carrier stamp the LCL grouping flow had stamped).
 *
 * Reading order:
 *   1. The trips' vendor money: the KNOWN rows sum. A row is known when its
 *      external_freight_cost carries a finite number — a stamped 0₫ counts
 *      (the member-zero law stamps exactly that). The previous all-or-nothing
 *      law (`known === trip count`) discarded a real stamp whenever the lot
 *      carried a second active trip the money seams never priced (the LCL
 *      seams price ONE trip per lot — loadLiveTripFactsByShipment, first hit
 *      wins), so a Lô 1 with 120.000₫ stamped on its run rendered an EMPTY
 *      cell while the Lớp-2 summary (composeLotPayableCosts, K2.74 "tổng
 *      phải trả tính từ cả hai bảng của lô", unit-pinned) showed the same
 *      money. One payable law now: known rows sum, unknown rows contribute
 *      nothing — the summary's own rule.
 *   2. No known trip row → the lot's OWN stored payable (FIN-04, SIL-1513):
 *      member 2..N of a group reads 0₫ ("nhảy tiền" — the group pays the
 *      vendor once); every other lot reads the manual Cước trả ĐVVC that
 *      stays on the lot, else the mirrored plan cost — the FIRST non-null
 *      value across the lot's active fulfillments (the mirror keeps them
 *      equal; a fulfillment re-created after the mirror starts null and must
 *      not shadow the stamped rate). The channel is the lot's money whether
 *      or not it still rides a group: `planned_carrier_cost` is the per-lot
 *      money field every grouping writer mirrors into (SIL-492 merge,
 *      SIL-493 kept-100% on Tách nhóm), and the dissolve law keeps the
 *      manual on the survivor ("giữ class + BKS + money"). A whole-group
 *      "Tách nhóm" clears costGroupId while restoring per-lot money into
 *      exactly these channels — gating the fallback on costGroupId erased
 *      the kept 100% as '—' and took Tổng trả + Lợi nhuận with it (board
 *      QA-DEC-LCL-GRP-A/B, SIL-1513).
 *   3. Nothing known anywhere → unknown (null) — the honest "Thiếu cước trả
 *      ĐV" state; an absent price is never a fabricated 0₫.
 */
export function deriveDebitCarrierPayableCell(args: {
  trips: ReadonlyArray<DebitCarrierTripMoney>;
  costGroupId: string | null;
  costGroupOrder: number | null;
  costGroupFreightManual: string | null;
  /** The lot's active fulfillments' planned_carrier_cost values, in
   *  fulfillment-id order. */
  plannedCosts: ReadonlyArray<string | null>;
}): DebitCarrierPayableCell {
  let knownTrips = 0;
  let tripSum = 0;
  for (const trip of args.trips) {
    const raw = trip.externalFreightCost;
    const value = Number(raw);
    if (raw != null && raw !== '' && Number.isFinite(value)) {
      knownTrips += 1;
      tripSum += value;
    }
  }
  if (knownTrips > 0) return { value: String(tripSum), known: true };
  if (args.costGroupId != null && (args.costGroupOrder ?? 1) > 1) {
    return { value: String(0), known: true };
  }
  // FIN-04 stored channel, grouped or not (SIL-1513): the manual "Cước trả
  // ĐVVC" that stays on the lot, else the first non-null mirrored plan cost.
  const plannedCost = args.plannedCosts.find((cost) => cost != null && cost !== '') ?? null;
  const storedRate = args.costGroupFreightManual ?? plannedCost;
  if (storedRate != null) return { value: String(Number(storedRate)), known: true };
  return { value: null, known: false };
}

// ─── SIL-1512 (LCL-04) — the display-only deferral state of the payable ─────

/** One determination-owner lot's payable channels — exactly the stored/trip
 *  facts deriveDebitCarrierPayableCell reads: the trips' vendor money, the
 *  group's manual "Cước trả ĐVVC" and the planned_carrier_cost mirror. */
export interface CarrierPayableDeterminationFacts {
  trips: ReadonlyArray<DebitCarrierTripMoney>;
  costGroupFreightManual: string | null;
  plannedCosts: ReadonlyArray<string | null>;
}

/**
 * SIL-1512 (LCL-04) — is this lot's carrier payable DEFERRED? (display-only —
 * no money or split law reads this). Deferred = no determination has answered
 * yet: the price will self-determine from the carrier price board after trip
 * completion ("giá trả tự xác định từ bảng giá nhà xe sau khi hoàn thành
 * chuyến, phân bổ lead/follower theo cấu hình") — the promise the deferred
 * cells must name instead of standing as a bare 0 ₫ / dash.
 *
 * The determination OWNER is the lot itself when ungrouped and the cost
 * group's Lô 1 (costGroupOrder 1) when the lot is a member: a member's own
 * trip stamps ("nhảy tiền" 0 ₫) and its planned '0' mirror are SPLIT
 * artifacts of an undetermined price, never a determination — asking the
 * member's own channels would drop the note at issuance while the price is
 * still pending. The caller resolves the owner and passes its facts.
 *
 * External carriers only: the deferral promise IS the carrier price board's;
 * an own-fleet run has no "bảng giá nhà xe" to resolve after completion.
 */
export function isCarrierPayableDeferred(args: {
  externalCarrier: boolean;
  owner: CarrierPayableDeterminationFacts;
}): boolean {
  if (!args.externalCarrier) return false;
  // The owner IS the principal (or an ungrouped lot) — groupId null + order 1
  // skips the member-zero branch so the answer comes from the owner's own
  // determination channels exactly as deriveDebitCarrierPayableCell reads them.
  return !deriveDebitCarrierPayableCell({
    trips: args.owner.trips,
    costGroupId: null,
    costGroupOrder: 1,
    costGroupFreightManual: args.owner.costGroupFreightManual,
    plannedCosts: args.owner.plannedCosts,
  }).known;
}

// ─── Ticket 18/11 Task 2.4 (SIL-855) — Debit Note ↔ đợt chốt ───────────────

/** A Debit Note (công nợ phải thu khách) may only attach a THU round of the
 *  SAME customer: a TRA round settles with the nhà xe, not the customer
 *  invoice run. Lives on this db-free module so the chốt service, the
 *  issuance service and the unit pin share ONE law with no import cycle. */
export function assertRoundAttachableToDebitNote(
  round: { customerId: number; direction: string; roundNo: number; periodKey: string },
  customerId: number,
): void {
  if (round.customerId !== customerId) {
    throw new ApiError(409, `Đợt chốt Lần ${round.roundNo} · ${round.periodKey} không cùng khách hàng với các lô được xuất Debit Note.`);
  }
  if (round.direction !== 'THU') {
    throw new ApiError(400, `Debit Note phải thu khách chỉ gắn đợt chiều THU — đợt Lần ${round.roundNo} · ${round.periodKey} là chiều TRA (trả nhà xe), không phát sinh công nợ phải thu.`);
  }
}

/** SIL-855 QA 23/11 (round 5 = 8.536.320 ₫, Công nợ chỉ nhận 4.268.160 ₫) —
 *  the MONEY LAW of a đợt-scoped Debit Note: what the preview shows and what
 *  [Lưu] posts must equal the round record exactly. The đợt's amount is the
 *  board's server-derived Tổng-thu sum at [Chốt đợt] time; the note's lines
 *  come from a DIFFERENT basis (the frozen lock snapshots), so any freeze
 *  that lost a lot's money (R3P-677-C froze null freight) used to slide
 *  through both the preview and the issuance silently. Net is exact (VND
 *  integers, never rounded); gross must equal amount + vatForAmount — the
 *  same whole-base VAT the TỔNG HỢP table prints. A mismatch 409s BEFORE any
 *  document exists, naming the designed remedy (fix the freeze, re-lock,
 *  re-issue) instead of half-posting. Lives beside
 *  assertRoundAttachableToDebitNote so the preview, the issuance and the
 *  unit pin share ONE law with no import cycle. */
export function assertRoundIssuanceTotals(
  totals: { net: number; tax: number; gross: number },
  round: { id: number; roundNo: number; periodKey: string; amount: string | number; vatRate: number },
  remedyHint?: string,
): void {
  const roundAmount = Number(round.amount);
  const roundVat = vatForAmount(roundAmount, round.vatRate);
  const roundGross = roundAmount + roundVat;
  if (totals.net === roundAmount && totals.gross === roundGross) return;
  throw new ApiError(409,
    `Tổng Debit Note lệch với đợt chốt Lần ${round.roundNo} · ${round.periodKey} (#${round.id}): `
    + `bảng khóa lô cho ${formatVND(totals.net, true)} + VAT ${formatVND(totals.tax, true)} = ${formatVND(totals.gross, true)}, `
    + `đợt đã chốt ${formatVND(roundAmount, true)} + VAT ${formatVND(roundVat, true)} = ${formatVND(roundGross, true)}. `
    + 'Nguyên nhân thường gặp: một lô của đợt bị khóa khi chưa có đủ số tiền cước (ô Cước thu trống trên bảng Kiểm soát lô hàng tại thời điểm khóa). '
    + 'Mở khóa lô, bảo đảm bảng đã có đủ số tiền, khóa lại rồi mới xuất Debit Note — mỗi lần Khóa lô chụp lại toàn bộ số tiền từ bảng hiện hành '
    + '(bản khóa cũ không tự đổi số), tiền không bao giờ được đẩy thiếu so với đợt chốt.'
    + (remedyHint ? ` ${remedyHint}` : ''));
}

// ─── FIN-01 (QA 28/11, đợt Lần 12 · 2026-11): per-line variance read ────────
// The mismatch alert above names only the two aggregates (bảng khóa lô cho X,
// đợt đã chốt Y) — the accountant cannot see WHICH line drifted. These pure
// types + builder turn the two bases into a per-lot table: the export basis
// (what the preview/[Lưu]/XLSX print) against the per-lot money the đợt
// recorded at chốt time. Lives beside assertRoundIssuanceTotals so the
// service read and the unit pins share ONE law with no import cycle.

/** One đợt lot's two money bases. A missing basis is `null` — never a
 *  fabricated 0₫ (the money-state law): an unlocked lot has no frozen basis,
 *  a board cell that never summed has no ladder value. */
export interface DebitRoundVarianceLineInput {
  shipmentId: number;
  billOrBooking: string | null;
  /** What the export path prints for this lot today (THU: the frozen lock
   *  snapshot's net; TRA: the board's Tổng 1). */
  exportNet: number | null;
  /** What the đợt recorded for this lot at chốt time (the per-lot amount the
   *  chốt summed; legacy rows predate the column → the live-board fallback
   *  the caller resolves). */
  closedNet: number | null;
  /** Why the export basis is missing (lô chưa khóa / ô chưa có số / bản khóa
   *  không đọc được) — surfaced verbatim, never swallowed. */
  basisError?: string | null;
  /** SIL-1324 — the line's 4-component pairs (cước gốc / phụ phí dầu /
   *  chi phí đã duyệt / VAT), built by the caller who holds both bases'
   *  component splits. */
  components: DebitRoundVarianceComponents;
}

export interface DebitRoundVarianceLine extends DebitRoundVarianceLineInput {
  /** exportNet − closedNet; null when either basis is missing. */
  diff: number | null;
  exportVat: number | null;
  closedVat: number | null;
  mismatch: boolean;
}

// ─── SIL-1324 (K2.173 §2.2.9): the per-line 4-component reconciliation ──────
// The net-level table localizes a drift to a LINE; the KB wants it localized
// to the COMPONENT (cước gốc / phụ phí dầu / chi phí đã duyệt / VAT) of the
// line. Each component carries both computations: what the Debit Note sẽ
// xuất prints vs what the đợt đã chốt ladder reads — plus the resulting diff.
// A missing side is `null`, never a fabricated 0₫ (the money-state law).
export type DebitRoundVarianceComponentId = 'cuocGoc' | 'phuPhiDau' | 'chiPhiDuyet' | 'vat' | 'net';

export interface DebitRoundVarianceComponentPair {
  /** What the Debit Note sẽ xuất prints for this component (frozen THU:
   *  the FREIGHT line / the frozen fee bucket's split; TRA: the live ladder
   *  the bản kê prints). */
  export: number | null;
  /** What the đợt's ladder reads for this component (the same cells the
   *  chốt summed; a CHOT_RECORDED round froze only the per-lot total, so
   *  the component columns read the live ladder — the net row stays the
   *  recorded gate). */
  closed: number | null;
  /** export − closed; null when either side is missing. */
  diff: number | null;
}

export type DebitRoundVarianceComponents = Record<
  'cuocGoc' | 'phuPhiDau' | 'chiPhiDuyet' | 'vat',
  DebitRoundVarianceComponentPair
>;

/** SIL-1324 (K2.173 §2.2.9) — one ladder cell read as money. A blank cell is
 *  unknown (`null`), never a fabricated 0₫. */
export function ladderCellNumber(cell: string | number | null | undefined): number | null {
  if (cell == null || cell === '') return null;
  const value = Number(cell);
  return Number.isFinite(value) ? value : null;
}

/** Knowns-sum of two ladder cells: a single known cell reads alone, two
 *  knowns add, two unknowns stay unknown (the board's own knowns-sum law). */
export function ladderKnownSum(a: string | number | null | undefined, b: string | number | null | undefined): number | null {
  const left = ladderCellNumber(a);
  const right = ladderCellNumber(b);
  if (left == null && right == null) return null;
  return (left ?? 0) + (right ?? 0);
}

/** SIL-1404 — the lock side's frozen component lines (from the cost-lock
 *  snapshot's own keys). `null` = the freeze never knew the line — never a
 *  fabricated 0₫. */
export interface FrozenReceivableSplit {
  fuelSurcharge: number | null;
  approvedCost: number | null;
}

/** SIL-1324 — ONE line's 4-component pairs (cước gốc / phụ phí dầu / chi phí
 *  đã duyệt / VAT) between the Debit Note sẽ xuất and the đợt đã chốt.
 *
 *  THU (the Debit Note side): the export components come from the FROZEN
 *  lines the note prints — cước gốc = the FREIGHT line net; the fee bucket =
 *  the SERVICE_FEE line net ("Phí và phát sinh thu khách (đã khóa)"). The
 *  split of that bucket reads the FREEZE's own lines (SIL-1404):
 *  phụ phí dầu is its own frozen line and 'Chi phí đã duyệt' its own — NEVER
 *  `bucket − phụ phí`. The old derivation folded a foreign LIVE fuel into
 *  the approved cost whenever the frozen bucket lacked the fuel (the QA đợt
 *  Lần 12 · 2026-11 lot: 20.800 − 660.000 = −639.200). A legacy freeze
 *  without the split keys keeps the documented unknown law: the bucket stays
 *  WHOLE under chi phí đã duyệt and phụ phí dầu reads unknown — components
 *  always add back to the bucket, never a fabricated split.
 *
 *  TRA (the nhà xe bản kê side): the export basis IS the live ladder (the
 *  existing net law), so both sides read the same cells — the component
 *  rows reconcile by construction and the net row carries the recorded
 *  total drift. TRA has no fuel split: phụ phí dầu stays unknown.
 *
 *  The closed components read the live ladder cells (cuocThu / phuPs /
 *  lạch huyện + phát sinh) — the same ladder the chốt summed; a
 *  CHOT_RECORDED round froze only the per-lot total, which stays the gate
 *  on the net row. */
export function buildDebitRoundVarianceLineComponents(input: {
  direction: 'THU' | 'TRA';
  exportNet: number | null;
  exportFreightNet: number | null;
  exportFeeBucketNet: number | null;
  /** SIL-1404 — the freeze's own component lines (null = legacy freeze
   *  without the split keys). */
  exportSplit: FrozenReceivableSplit | null;
  ladder: {
    cuoc: string | number | null;
    phuPhi: string | number | null;
    chiPhi: string | number | null;
  } | null;
  closedNet: number | null;
}): DebitRoundVarianceComponents {
  const ladderCuoc = input.ladder == null ? null : ladderCellNumber(input.ladder.cuoc);
  const ladderPhuPhi = input.ladder == null ? null : ladderCellNumber(input.ladder.phuPhi);
  const ladderChiPhi = input.ladder == null ? null : ladderCellNumber(input.ladder.chiPhi);
  if (input.direction === 'THU') {
    // SIL-1404 — the frozen split (its own lines), never `bucket − phụ phí`.
    // A legacy freeze keeps the bucket whole under chi phí đã duyệt and
    // phụ phí dầu unknown (the fuel is NOT in that bucket — folding the
    // ladder's fuel into the approved cost is exactly the defect).
    const exportPhuPhi = input.exportSplit?.fuelSurcharge ?? null;
    const exportChiPhi = input.exportSplit != null
      ? input.exportSplit.approvedCost
      : input.exportFeeBucketNet;
    return {
      cuocGoc: { export: input.exportFreightNet, closed: ladderCuoc, diff: input.exportFreightNet != null && ladderCuoc != null ? input.exportFreightNet - ladderCuoc : null },
      phuPhiDau: { export: exportPhuPhi, closed: ladderPhuPhi, diff: exportPhuPhi != null && ladderPhuPhi != null ? exportPhuPhi - ladderPhuPhi : null },
      chiPhiDuyet: { export: exportChiPhi, closed: ladderChiPhi, diff: exportChiPhi != null && ladderChiPhi != null ? exportChiPhi - ladderChiPhi : null },
      vat: { export: null, closed: null, diff: null }, // the builder stamps the VAT spread
    };
  }
  return {
    cuocGoc: { export: ladderCuoc, closed: ladderCuoc, diff: ladderCuoc == null ? null : 0 },
    phuPhiDau: { export: null, closed: null, diff: null },
    chiPhiDuyet: { export: ladderChiPhi, closed: ladderChiPhi, diff: ladderChiPhi == null ? null : 0 },
    vat: { export: null, closed: null, diff: null }, // the builder stamps the VAT spread
  };
}

/** The FIRST divergence of the đợt: the first line (input order) whose
 *  component scan finds a nonzero diff, checked in the fixed order cước gốc
 *  → phụ phí dầu → chi phí đã duyệt → VAT → net; a totals-only drift (a
 *  legacy round whose recorded amount moved without its per-lot bases)
 *  surfaces as the `net` component of the first line. */
export interface DebitRoundFirstMismatch {
  shipmentId: number;
  billOrBooking: string | null;
  component: DebitRoundVarianceComponentId;
  diff: number;
}

export interface DebitRoundVarianceReport {
  round: {
    id: number;
    roundNo: number;
    periodKey: string;
    direction: 'THU' | 'TRA';
    vatRate: number;
    /** The đợt's recorded closed money (the record of truth the export gate
     *  asserts against), with its VAT spread at the đợt's rate. */
    closedAmount: number;
    closedVat: number;
    closedGross: number;
  };
  items: DebitRoundVarianceLine[];
  totals: {
    /** Σ export basis (pre-VAT); null when ANY line lacks its export basis —
     *  the aggregate is never summed over holes (that is how half-money
     *  shipped in R3P-677-C). */
    exportNet: number | null;
    /** SIL-1404 — the preview's two total rows obey ONE rule ('Tổng trước
     *  thuế' = Σ the pre-VAT rows; 'Tổng' = trước thuế + VAT; VAT 0 → the two
     *  rows are equal): these ROW-DERIVED per-side sums are what the footer
     *  'Tổng' renders — the recorded total never masquerades as a row sum
     *  beside rows that already count their own components. */
    exportVat: number | null;
    exportGross: number | null;
    closedNet: number | null;
    closedVat: number | null;
    closedGross: number | null;
    /** The đợt's RECORDED total (round.amount) — the gate truth the summary
     *  and the reconciliation assert against, never a row sum. */
    closedTotal: number;
    /** Σ export basis − the RECORDED total (the export gate's drift). */
    varianceNet: number | null;
  };
  /** Per-component aggregates over the lines — the same never-sum-over-holes
   *  law: a component with any unknown side sums to null. */
  componentTotals: DebitRoundVarianceComponents;
  /** K2.173 — the first divergence across the whole đợt (see the type). */
  firstMismatch: DebitRoundFirstMismatch | null;
  mismatchCount: number;
  /** true ⇔ the export gate would pass: every line prints a basis and the
   *  sum equals the recorded total. The dialog keys its Save/XLSX unlock to
   *  the preview 409 clearing, which is this same law server-side. With a
   *  reconciliation plan supplied (FIN-01) the gate instead demands the
   *  bridge be complete: the note carries the plan's lines and totals the
   *  chốt exactly. */
  reconciled: boolean;
  /** FIN-01 — the bridge lines that carry the delta into the Debit Note
   *  ("đối chiếu đủ mọi phát sinh trong đợt chốt, kể cả bill trước") plus
   *  the named refusal when the gap cannot be carried. */
  reconciliation?: RoundReconciliationPlan;
  /** Where the per-lot closed money came from: the chốt-time column when the
   *  round recorded it, else the live board ladder (legacy rows) — labeled so
   *  a fallback line is never mistaken for a recorded figure. */
  closedBasis: 'CHOT_RECORDED' | 'BOARD_FALLBACK';
}

/** Component scan order for the first divergence: the ticket's fixed ladder,
 *  the net row last (it is the gate, not the localization). */
const FIRST_MISMATCH_ORDER: DebitRoundVarianceComponentId[] = ['cuocGoc', 'phuPhiDau', 'chiPhiDuyet', 'vat', 'net'];

function firstNonZeroDiff(components: DebitRoundVarianceComponents, netDiff: number | null): { component: DebitRoundVarianceComponentId; diff: number } | null {
  const pairs: Record<DebitRoundVarianceComponentId, number | null> = {
    cuocGoc: components.cuocGoc.diff,
    phuPhiDau: components.phuPhiDau.diff,
    chiPhiDuyet: components.chiPhiDuyet.diff,
    vat: components.vat.diff,
    net: netDiff,
  };
  for (const component of FIRST_MISMATCH_ORDER) {
    const diff = pairs[component];
    if (diff != null && diff !== 0) return { component, diff };
  }
  return null;
}

function sumComponentPairs(items: DebitRoundVarianceLine[], key: keyof DebitRoundVarianceComponents): DebitRoundVarianceComponentPair {
  // Never sum over holes: any line missing either side nulls the aggregate
  // (the same law the exportNet total runs).
  const complete = items.every((item) => item.components[key].export != null && item.components[key].closed != null);
  if (!complete) return { export: null, closed: null, diff: null };
  const exportSum = items.reduce((sum, item) => sum + (item.components[key].export ?? 0), 0);
  const closedSum = items.reduce((sum, item) => sum + (item.components[key].closed ?? 0), 0);
  return { export: exportSum, closed: closedSum, diff: exportSum - closedSum };
}

/** SIL-1363 — fold ONE lot's bridge money ("phát sinh đợt chốt … bill trước")
 *  onto the lot's NOTE side: the bridge is money the note prints beyond the
 *  frozen export basis, so the per-component table must show what actually
 *  prints. It covers the components the frozen side falls short of — a KNOWN
 *  shortfall first (both sides present, closed > export), then a component the
 *  freeze never knew (export unknown but closed known), the ticket's ladder
 *  order within each class. Money the components cannot name stays on the net
 *  row only (the bridge line prints as its own note row). */
function foldBridgeIntoLine(line: DebitRoundVarianceLineInput, bridge: number): DebitRoundVarianceLineInput {
  if (bridge <= 0 || line.exportNet == null) return line;
  const components: DebitRoundVarianceComponents = {
    cuocGoc: { ...line.components.cuocGoc },
    phuPhiDau: { ...line.components.phuPhiDau },
    chiPhiDuyet: { ...line.components.chiPhiDuyet },
    vat: { ...line.components.vat },
  };
  let remaining = bridge;
  const cover = (pair: DebitRoundVarianceComponentPair): void => {
    if (remaining <= 0) return;
    const shortfall = pair.export == null
      ? (pair.closed == null ? 0 : pair.closed)
      : (pair.closed == null ? 0 : Math.max(0, pair.closed - pair.export));
    const take = Math.min(remaining, shortfall);
    if (take <= 0) return;
    pair.export = (pair.export ?? 0) + take;
    if (pair.closed != null) pair.diff = pair.export - pair.closed;
    remaining -= take;
  };
  const ladder: Array<keyof DebitRoundVarianceComponents> = ['cuocGoc', 'phuPhiDau', 'chiPhiDuyet'];
  for (const key of ladder) {
    const pair = components[key];
    if (pair.export != null && pair.closed != null && pair.closed > pair.export) cover(pair);
  }
  for (const key of ladder) {
    const pair = components[key];
    if (pair.export == null && pair.closed != null) cover(pair);
  }
  return { ...line, exportNet: line.exportNet + bridge, components };
}

export function buildDebitRoundVarianceReport(input: {
  round: { id: number; roundNo: number; periodKey: string; direction: 'THU' | 'TRA'; vatRate: number; amount: string | number };
  lines: DebitRoundVarianceLineInput[];
  /** The caller knows which source fed the per-lot closed money (stored
   *  chốt column vs live-board fallback) — declared, not guessed. */
  closedBasis: 'CHOT_RECORDED' | 'BOARD_FALLBACK';
  /** FIN-01 — the bridge plan (when the caller computes one): its presence
   *  re-keys `reconciled` to "the bridge completes" and explains the
   *  variance at line level. */
  reconciliation?: RoundReconciliationPlan;
}): DebitRoundVarianceReport {
  const closedTotal = Number(input.round.amount);
  // SIL-1363 — the bridge's per-lot lines are money the NOTE prints beyond
  // the frozen export basis; folding them onto their lot's note side makes
  // the table show what the note actually prints (QA Lần 12 · 2026-11: the
  // legacy freeze lost the 660.000 ₫ phụ phí dầu — the bridge carries it, so
  // the Phụ phí dầu row reads 660.000 ₫ on the note side, not '—'). The
  // round-level residual (shipmentId null — "khoản từ bill trước chưa gắn
  // lô") is not a lot's money: it prints as its own note row and never folds
  // into a line.
  const bridgeByLot = new Map<number, number>();
  for (const bridgeLine of input.reconciliation?.lines ?? []) {
    if (bridgeLine.shipmentId == null) continue;
    bridgeByLot.set(bridgeLine.shipmentId, (bridgeByLot.get(bridgeLine.shipmentId) ?? 0) + bridgeLine.amount);
  }
  const items: DebitRoundVarianceLine[] = input.lines
    .map((line) => foldBridgeIntoLine(line, bridgeByLot.get(line.shipmentId) ?? 0))
    .map((line) => {
    const diff = line.exportNet != null && line.closedNet != null ? line.exportNet - line.closedNet : null;
    return {
      ...line,
      diff,
      exportVat: line.exportNet == null ? null : vatForAmount(line.exportNet, input.round.vatRate),
      closedVat: line.closedNet == null ? null : vatForAmount(line.closedNet, input.round.vatRate),
      mismatch: diff != null && diff !== 0,
    };
  });
  // Never-sum-over-holes on every column: a line missing either basis nulls
  // its aggregate (the R3P-677-C half-money law).
  const columnSum = (pick: (item: DebitRoundVarianceLine) => number | null): number | null =>
    items.every((item) => pick(item) != null)
      ? items.reduce((sum, item) => sum + (pick(item) ?? 0), 0)
      : null;
  const exportTotal = columnSum((item) => item.exportNet);
  const closedNetTotal = columnSum((item) => item.closedNet);
  const exportVatTotal = columnSum((item) => item.exportVat);
  const closedVatTotal = columnSum((item) => item.closedVat);
  // SIL-1404 — 'Tổng' = 'Tổng trước thuế' + VAT, derived from the SAME rows
  // (documentVatTotals' net/tax/gross meaning): the two preview total rows
  // can never disagree by an already-counted component again.
  const exportGross = exportTotal != null && exportVatTotal != null ? exportTotal + exportVatTotal : null;
  const closedGross = closedNetTotal != null && closedVatTotal != null ? closedNetTotal + closedVatTotal : null;
  const varianceNet = exportTotal == null ? null : exportTotal - closedTotal;
  // SIL-1324 — the vat pair rides the line's derived VAT spread (the same
  // per-line law the table prints), not a caller-provided copy.
  for (const item of items) {
    item.components.vat = {
      export: item.exportVat,
      closed: item.closedVat,
      diff: item.exportVat != null && item.closedVat != null ? item.exportVat - item.closedVat : null,
    };
  }
  const componentTotals: DebitRoundVarianceComponents = {
    cuocGoc: sumComponentPairs(items, 'cuocGoc'),
    phuPhiDau: sumComponentPairs(items, 'phuPhiDau'),
    chiPhiDuyet: sumComponentPairs(items, 'chiPhiDuyet'),
    vat: sumComponentPairs(items, 'vat'),
  };
  const firstLineMismatch = items.reduce<DebitRoundFirstMismatch | null>((found, item) => {
    if (found != null) return found;
    const hit = firstNonZeroDiff(item.components, item.diff);
    return hit == null ? null : {
      shipmentId: item.shipmentId,
      billOrBooking: item.billOrBooking,
      component: hit.component,
      diff: hit.diff,
    };
  }, null);
  // A totals-only drift (a legacy round whose recorded amount was corrected
  // without its per-lot bases, so every line agrees but the aggregates don't)
  // still names its point: the net component of the first line.
  const firstMismatch: DebitRoundFirstMismatch | null = firstLineMismatch
    ?? (varianceNet != null && varianceNet !== 0 && items.length > 0
      ? { shipmentId: items[0]!.shipmentId, billOrBooking: items[0]!.billOrBooking, component: 'net', diff: varianceNet }
      : null);
  return {
    round: {
      id: input.round.id,
      roundNo: input.round.roundNo,
      periodKey: input.round.periodKey,
      direction: input.round.direction,
      vatRate: input.round.vatRate,
      closedAmount: closedTotal,
      closedVat: vatForAmount(closedTotal, input.round.vatRate),
      closedGross: closedTotal + vatForAmount(closedTotal, input.round.vatRate),
    },
    items,
    totals: {
      exportNet: exportTotal,
      exportVat: exportVatTotal,
      exportGross,
      closedNet: closedNetTotal,
      closedVat: closedVatTotal,
      closedGross,
      closedTotal,
      varianceNet,
    },
    componentTotals,
    firstMismatch,
    mismatchCount: items.filter((item) => item.mismatch).length,
    reconciled: input.reconciliation != null
      ? input.reconciliation.block == null && items.every((item) => item.exportNet != null)
      : varianceNet != null && varianceNet === 0 && items.every((item) => item.exportNet != null),
    ...(input.reconciliation != null ? { reconciliation: input.reconciliation } : null),
    closedBasis: input.closedBasis,
  };
}

// ─── FIN-01 (QA 29/11, đợt Lần 12 · 2026-11): đối chiếu đủ mọi phát sinh ────
// ─── trong đợt chốt (kể cả bill trước) vào Debit Note ──────────────────────
// The money law of a đợt-scoped note is "Tổng Debit Note = Tổng đợt chốt":
// what the accountant chốt'd is what the customer is billed. The export
// basis (frozen lock snapshots) can fall SHORT of the chốt record — a
// phát sinh recorded at chốt time whose charge lives on an earlier bill
// ("bill trước"; the 639.200₫ QA case is a legacy round whose per-lot
// columns predate the chốt, so the gap sits at round level). Instead of
// letting the aggregate 409 sit unexplained, the delta becomes an EXPLICIT
// reconciliation line on the note ("phát sinh đợt chốt … bill trước") — the
// export proceeds at the chốt total and the line names the money. A gap
// that cannot be carried honestly (a line missing its basis, an export
// EXCEEDING the chốt, a residual below zero) still blocks — and the block
// names the exact dòng thiếu ("nếu chặn thì nêu rõ dòng thiếu").

/** One bridge line: money the note carries beyond the frozen export basis. */
export interface RoundReconciliationLine {
  /** The lot the delta belongs to; null = round-level residual (a legacy
   *  round whose gap no lot basis can attribute — "khoản từ bill trước"). */
  shipmentId: number | null;
  billOrBooking: string | null;
  /** Whole-VND positive amount. */
  amount: number;
  /** The line's own explanation, printed as the note row's description. */
  label: string;
}

export interface RoundReconciliationPlan {
  lines: RoundReconciliationLine[];
  /** Named refusal — the dòng thiếu that cannot be bridged. */
  block: { message: string } | null;
}

/** The ONE bridge of a đợt into its Debit Note. `round.amount` is "Tổng đợt
 *  chốt" — the money the note must equal after the bridge: the UNION of the
 *  đợt's recorded money and every per-lot closed basis (the caller computes
 *  it as max(recorded, Σ closed basis)). The plan then closes at exactly that
 *  total: per-lot deltas ("bổ sung từ bill trước") carry each closed basis
 *  beyond its frozen export, and the residual ("chưa gắn lô") carries
 *  recorded money no lot basis explains. A caller that feeds the drifted
 *  record BELOW its own closed lines still gets the named residual-âm
 *  refusal — the caller contract is the covered total, not the raw record. */
export function buildRoundReconciliationPlan(input: {
  round: { id: number; roundNo: number; periodKey: string; amount: number };
  items: ReadonlyArray<{
    shipmentId: number;
    billOrBooking: string | null;
    exportNet: number | null;
    closedNet: number | null;
    basisError?: string | null;
  }>;
}): RoundReconciliationPlan {
  const roundTag = `Lần ${input.round.roundNo} · ${input.round.periodKey}`;
  const lines: RoundReconciliationLine[] = [];
  let closedSum = 0;
  for (const item of input.items) {
    const lotName = item.billOrBooking ?? `lô #${item.shipmentId}`;
    if (item.exportNet == null || item.closedNet == null) {
      return {
        lines: [],
        block: {
          message: `Không đối chiếu được dòng ${lotName} của đợt chốt ${roundTag}: `
            + `${item.basisError?.trim() || 'một trong hai nền số liệu (khóa lô / số chốt) chưa có'}`
            + ' — Debit Note chưa thể xuất, hãy bổ sung nền số liệu của dòng này.',
        },
      };
    }
    const delta = item.closedNet - item.exportNet;
    if (delta < 0) {
      return {
        lines: [],
        block: {
          message: `Dòng ${lotName} của đợt chốt ${roundTag} in thừa ${formatVND(-delta, true)} so với số đợt đã chốt `
            + `(khóa lô cho ${formatVND(item.exportNet, true)}, đợt chốt ${formatVND(item.closedNet, true)})`
            + ' — không thể ghi thiếu số tiền đợt chốt; nêu rõ dòng này để xử lý thủ công.',
        },
      };
    }
    closedSum += item.closedNet;
    if (delta > 0) {
      lines.push({
        shipmentId: item.shipmentId,
        billOrBooking: item.billOrBooking,
        amount: delta,
        label: `Phát sinh đợt chốt ${roundTag} — bổ sung từ bill trước (${lotName})`,
      });
    }
  }
  const residual = input.round.amount - closedSum;
  if (residual < 0) {
    return {
      lines: [],
      block: {
        message: `Tổng số chốt các dòng của đợt ${roundTag} vượt số tiền đợt ghi nhận `
          + `(${formatVND(closedSum, true)} > ${formatVND(input.round.amount, true)})`
          + ' — không thể ghi thiếu số tiền đợt chốt; nêu rõ chênh lệch để xử lý thủ công.',
      },
    };
  }
  if (residual > 0) {
    lines.push({
      shipmentId: null,
      billOrBooking: null,
      amount: residual,
      label: `Phát sinh đợt chốt ${roundTag} — khoản từ bill trước chưa gắn lô`,
    });
  }
  return { lines, block: null };
}
