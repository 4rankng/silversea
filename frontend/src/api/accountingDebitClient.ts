// Card 20260921_21 — KẾ HOẠCH ĐIỀU ĐỘNG TỔNG HỢP (accounting chốt-debit CORE)
// client. Types mirror the service response (money fields string|null —
// Chưa xác định, never a fabricated 0).
import { api } from '../lib/api';

import { randomId } from "../lib/random-id";
export interface AccountingDebitBoardThu {
  cuocThu: string | null;
  lachHuyen: string | null;
  phuPs: string | null;
  phatSinhCus: string | null;
  tongThu: string | null;
}

export interface AccountingDebitBoardTra {
  cuocTraDv: string | null;
  lachHuyenDv: string | null;
  phatSinhDv: string | null;
  tong1: string | null;
  phiRu: string | null;
}

export interface AccountingDebitBoardRow {
  shipmentId: number;
  code: string | null;
  customerName: string | null;
  customerId: number | null;
  carrierKeys: string[];
  /** K2.45 — the carrier payment-term warning (hạn thanh toán chưa xác
   *  định): the server's named reason when one of the lot's own external
   *  carrier customers lost its linked supplier, quoted verbatim on the
   *  Phương tiện cell. Null/absent = silent. Optional so a rolling
   *  deployment can lag the board wire without breaking the cell. */
  paymentTermWarning?: string | null;
  ngay: string | null;
  billOrBooking: string | null;
  /** K3.61 — số tờ khai của lô, gộp cả hai store (per-cont attribute trước,
   *  entity rows sau, dedup): display key thứ hai ngay sau Bill/Booking.
   *  Optional so a rolling deployment can lag the wire: absent → ô Số
   *  Bill/Book chỉ hiện ref như trước. */
  customsNumber?: string | null;
  containers: string[];
  phanXe: string[];
  /** SIL-838 — nhà máy/kho hàng + tuyến dưới tên KH. Optional so a rolling
   *  deployment can lag the board wire without breaking the cell. */
  factoryName?: string | null;
  routeName?: string | null;
  /** SIL-838 — BKS thực từ trip (đã lọc biển trùng nhãn phân xe). FE lật
   *  tới `lcl.actualTruckNo` trước, plates là fallback + nguồn cho FCL. */
  truckPlates?: string[];
  /** Ticket 18/11 Task 2.4 — BKS báo khách (xe ảo) at TOP level: the BE
   *  board projection already carries `lot.billingTruckNo`; the Debit Note
   *  preview prints it per row (100% BKS báo khách). Optional so a rolling
   *  deployment can lag the wire. */
  billingTruckNo?: string | null;
  /** FB-094 — LCL grouping facts (null on FCL/ungrouped rows). */
  lcl?: {
    label: string;
    actualTruckNo: string | null;
    billingTruckNo: string | null;
    ghépCùngRef: string | null;
    /** Card 211026024348 — the REV group id behind the row's "Tách nhóm"
     *  action (null = not in a rev group). Optional so a rolling deployment
     *  can lag the board wire without breaking the cell. */
    revGroupId?: string | null;
    /** SIL-191 (QA R42) — the COST (ghép trả ĐV) group id. The QA's merged
     *  lots were cost-merged, where revGroupId is null and only the
     *  ghépCùngRef fallback named the group; the strip's "Tách nhóm" reads
     *  this to unmerge the RIGHT dimension. Optional for the same rolling
     *  deployment reason. */
    costGroupId?: string | null;
  } | null;
  thu: AccountingDebitBoardThu;
  tra: AccountingDebitBoardTra;
  /** K2.23 (SIL-1084) — the PRE-override engine/contract value of the Cước
   *  thu cell, rendered beside the input for đối chiếu (null = Chưa xác định,
   *  never a fabricated 0); the FE reason-dialog compares against it.
   *  Optional so a rolling deployment can lag the wire without breaking the
   *  cell (absent → no comparison line, plain SIL-805 save). */
  cuocThuAuto?: string | null;
  /** The engine formula note behind cuocThuAuto (snapshot formula_text;
   *  "nhãn công thức nếu có" — null when the channel recorded none). */
  cuocThuAutoFormula?: string | null;
  /** SIL-771 — 'Chi phí ngoài' kế toán nhập; null = chưa nhập (đóng góp 0). */
  chiPhiNgoai: string | null;
  loiNhuan: string | null;
  /** SIL-1512 (LCL-04) — display-only: the carrier payable is deferred (the
   *  price self-determines from the carrier price board after trip
   *  completion, phân bổ lead/follower) — the deferred money cells carry the
   *  note naming WHEN the price appears. Optional so a rolling deployment
   *  can lag the wire: absent → the payable reads determined. */
  carrierPayableDeferred?: boolean;
  /** SIL-773 — dòng đã 'Lưu - Phê duyệt từng dòng và ẩn' (ISO) hoặc null. */
  debitHiddenAt: string | null;
  ghiChu: string | null;
  adjustment: {
    status: 'NONE' | 'PENDING' | 'CONFIRMED';
    requestId: number | null;
    requestedAt: string | null;
    confirmedAt: string | null;
  };
  /** FB-094 (card 201026112300) — ACTIVE cost-lock time (ISO) or null: the
   *  consolidated debit-note export only accepts locked lots. */
  costLockedAt: string | null;
}

export async function listAccountingDebitBoard(params: {
  dateFrom?: string;
  dateTo?: string;
  /** SIL-773 — true = hiện cả các dòng đã 'Lưu - Phê duyệt từng dòng và ẩn'. */
  includeHidden?: boolean;
}): Promise<{ items: AccountingDebitBoardRow[]; total: number }> {
  const query = new URLSearchParams();
  if (params.dateFrom) query.set('dateFrom', params.dateFrom);
  if (params.dateTo) query.set('dateTo', params.dateTo);
  if (params.includeHidden) query.set('includeHidden', 'true');
  return api.get(`/accounting/debit-board?${query.toString()}`);
}

/** SIL-771 — lưu 'Chi phí ngoài' của một lô (null = xoá). Server chặn 409
 *  khi lô đã khóa chi phí / khóa sổ kế toán. Material-write middleware đòi
 *  Idempotency-Key: khóa xác định theo (lô, giá trị) — gõ lại cùng giá trị
 *  replay cùng kết quả, không tạo hiệu ứng thứ hai. */
export function setDebitExternalCost(input: {
  shipmentId: number;
  chiPhiNgoai: number | null;
}): Promise<{ shipmentId: number; chiPhiNgoai: string | null }> {
  return api.post('/accounting/debit-board/external-cost', input, {
    headers: { 'Idempotency-Key': `external-cost-${input.shipmentId}-${input.chiPhiNgoai ?? 'null'}` },
  });
}

/** SIL-805 — tên wire của 8 ô giá/chi phí kế toán sửa trực tiếp trên dòng. */
export type DebitRateField =
  | 'cuocThu' | 'lachHuyen' | 'phuPs' | 'phatSinhCus'
  | 'cuocTraDv' | 'lachHuyenDv' | 'phatSinhDv' | 'phiRu';

/** SIL-805 — lưu các ô giá/chi phí sửa trực tiếp trên dòng: mỗi key trong
 *  `rates` là MỘT ô được lưu (number nguyên VND). SIL-864 — `containerId`
 *  nhắm đúng dòng container (FCL ≥2 conts); omitted = dòng baseline cấp lô.
 *  Server chặn 409 khi lô đã khóa chi phí / khóa sổ kế toán; cùng khóa
 *  (lô, container, các cặp field=giá trị đã sort) replay cùng kết quả. */
export function setDebitRateOverrides(input: {
  shipmentId: number;
  containerId?: number | null;
  rates: Partial<Record<DebitRateField, number | null>>;
  /** K2.23 (SIL-1084) — the mandatory grounds the reason dialog collects for
   *  a Cước-thu edit differing from the engine/contract price; the service
   *  stores it verbatim in the DEBIT_RATE_OVERRIDE_SET audit. NOT part of
   *  the Idempotency-Key: same rates = same end state = the replay law. */
  reason?: string;
}): Promise<{ shipmentId: number; containerId: number | null; rates: Record<DebitRateField, number | null> }> {
  const pairs = Object.entries(input.rates)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([field, value]) => `${field}=${value}`);
  return api.post('/accounting/debit-board/rates', input, {
    headers: { 'Idempotency-Key': `rate-override-${input.shipmentId}-${input.containerId ?? 'lot'}-${pairs.join('|')}` },
  });
}

/** SIL-773 / SIL-1447 — deterministic Idempotency-Key for a selection: the
 *  same set of lots replays the same command, a different set is a new one
 *  (createDebitNoteBatch precedent — FNV-1a over the sorted ids). */
function selectionIdempotencyKey(prefix: string, shipmentIds: number[]): string {
  const run = [...shipmentIds].sort((x, y) => x - y).join(',');
  let hash = 0x811c9dc5;
  for (let i = 0; i < run.length; i++) {
    hash ^= run.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${prefix}-${shipmentIds.length}-${hash.toString(16)}`;
}

/** SIL-773 — nút 'Lưu - Phê duyệt từng dòng và ẩn' theo selection: server
 *  ghi dấu debit_hidden_at/by; dòng rời danh sách tác nghiệp, bật
 *  includeHidden vẫn tra lại được lịch sử. */
export function reconcileAndHideDebitLots(shipmentIds: number[]): Promise<{ hidden: number[] }> {
  return api.post('/accounting/debit-board/reconcile-hide', { shipmentIds }, {
    headers: { 'Idempotency-Key': selectionIdempotencyKey('reconcile-hide', shipmentIds) },
  });
}

/** SIL-1447 — 'Hoàn tác' của xác nhận đối soát trên các lô đã ẩn: xóa dấu
 *  debit_hidden_at/by, dòng quay về bảng làm việc (không đổi con số nào). */
export function unreconcileDebitLots(shipmentIds: number[]): Promise<{ unhidden: number[] }> {
  return api.post('/accounting/debit-board/reconcile-undo', { shipmentIds }, {
    headers: { 'Idempotency-Key': selectionIdempotencyKey('reconcile-undo', shipmentIds) },
  });
}

// Card 20260923_12 — Chọn Debit settlement rounds (đợt chốt). Query key lives
// HERE, not in api/keys.ts, while that file is another lane's WIP surface.
export const DEBIT_SETTLEMENT_ROUNDS_KEY = ['accounting-debit-settlement-rounds'] as const;

export interface DebitSettlementRoundRow {
  id: number;
  customerId: number;
  customerName: string | null;
  direction: 'THU' | 'TRA';
  carrierKey: string;
  carrierLabel: string | null;
  periodKey: string;
  roundNo: number;
  dateFrom: string;
  dateTo: string;
  amount: string;
  vatRate: number;
  vatAmount: number;
  totalAmount: number;
  ghiChu: string | null;
  lotCount: number;
  createdAt: string;
}

export interface CreateSettlementRoundBody {
  shipmentIds: number[];
  dateFrom: string;
  dateTo: string;
  roundNo: number;
  month: number;
  year: number;
  direction: 'THU' | 'TRA';
  vatRate: 0 | 5 | 8 | 10;
  ghiChu?: string;
}

export async function listSettlementRounds(): Promise<{ items: DebitSettlementRoundRow[] }> {
  return api.get('/accounting/debit-board/settlement-rounds');
}

export async function createSettlementRound(body: CreateSettlementRoundBody): Promise<DebitSettlementRoundRow> {
  return api.post('/accounting/debit-board/settlement-rounds', body);
}

// Ticket 18/11 Task 2.4 (SIL-855) — bảng xem trước Xuất Debit Note của MỘT
// đợt: server computes the rows + 4 closing totals on the SAME frozen-lock
// basis the [Lưu] issuance uses, so preview ≡ Công nợ by construction.
export interface DebitNoteRoundPreviewItem {
  shipmentId: number;
  /** SIL-868 — the SỐ BILL/BOOKING identity; the internal SHP-* code never
   *  reaches the preview modal. */
  billOrBooking: string | null;
  customerName: string | null;
  /** BKS báo khách — THU rounds only; null on TRA (nhà xe) statements so the
   *  customer plate can never reach the payable ledger (SIL-1092, K6.32). */
  billingTruckNo: string | null;
  /** SIL-1092 (K6.32) — BKS THỰC của chuyến (own truck plate / external
   *  carrier plate, fallback ĐV actualTruckNo). */
  actualTruckNo: string | null;
  /** SIL-1092 (K6.32) — loại xe tính cước trả (cost vehicle class); null when
   *  the lot carries none — rendered '—', never inferred. */
  vehicleType: string | null;
  /** SIL-1094 (KB §3.6.5 K3.87) — dòng lô ghép mang chú thích "Ghép xe cùng
   *  Bill [Số Bill Lô 1]" (cột GHI CHÚ); null cho lô không ghép. Optional so
   *  a rolling deployment can lag the wire. */
  mergeNote?: string | null;
  net: number;
  costLockedAt: string | null;
}

export interface DebitRoundReconciliationLine {
  /** The lot the delta belongs to; null = round-level residual ("khoản từ
   *  bill trước chưa gắn lô"). */
  shipmentId: number | null;
  billOrBooking: string | null;
  amount: number;
  label: string;
}

export interface DebitNoteRoundPreview {
  round: {
    id: number;
    roundNo: number;
    periodKey: string;
    direction: 'THU' | 'TRA';
    vatRate: number;
    customerName: string | null;
    /** SIL-1510 — the recipient the TRA workbook header names ('nhà xe: …',
     *  same label law as DebitSettlementRoundRow.carrierLabel). Optional so a
     *  rolling deployment can lag the wire. */
    carrierLabel?: string | null;
  };
  items: DebitNoteRoundPreviewItem[];
  totals: { net: number; tax: number; gross: number };
  /** FIN-01 (SIL-1363) — the bridge rows the note prints beyond the frozen
   *  per-lot lines ("phát sinh đợt chốt … bill trước"); the preview table
   *  sums to `totals` with them. Optional on a rolling deploy. */
  reconciliationLines?: DebitRoundReconciliationLine[];
}

export async function getDebitNoteRoundPreview(roundId: number): Promise<DebitNoteRoundPreview> {
  return api.get(`/accounting/debit-board/settlement-rounds/${roundId}/debit-note-preview`);
}

// ─── FIN-01 (QA 28/11, đợt Lần 12 · 2026-11) — per-line variance + controlled ──
// ─── reconciliation ────────────────────────────────────────────────────────────
// The preview 409s on a totals mismatch naming only the two aggregates; the
// variance read answers WHICH line drifted and the reconcile act realigns the
// recorded total to Σ the underlying charges (reason-gated, audited). The
// export block is preserved: Save/XLSX stay keyed to the preview passing,
// which only happens after the record and the charges agree.

// ─── SIL-1324 (K2.173 §2.2.9) — the per-line 4-component pairs ──────────────
export type DebitRoundVarianceComponentId = 'cuocGoc' | 'phuPhiDau' | 'chiPhiDuyet' | 'vat' | 'net';

export interface DebitRoundVarianceComponentPair {
  /** Debit Note sẽ xuất — '—' (null) when the side has no number. */
  export: number | null;
  /** Đợt đã chốt (the ladder cells the chốt summed). */
  closed: number | null;
  diff: number | null;
}

export type DebitRoundVarianceComponents = Record<
  'cuocGoc' | 'phuPhiDau' | 'chiPhiDuyet' | 'vat',
  DebitRoundVarianceComponentPair
>;

export interface DebitRoundFirstMismatch {
  shipmentId: number;
  billOrBooking: string | null;
  component: DebitRoundVarianceComponentId;
  diff: number;
}

export interface DebitRoundVarianceItem {
  shipmentId: number;
  billOrBooking: string | null;
  /** What the export prints for this lot today (THU: frozen snapshot net;
   *  TRA: board Tổng 1). null = no basis yet — '—', never a fabricated 0₫. */
  exportNet: number | null;
  /** What the đợt recorded per line at chốt time (live-board fallback for
   *  legacy rounds — the report's closedBasis says which). */
  closedNet: number | null;
  diff: number | null;
  exportVat: number | null;
  closedVat: number | null;
  mismatch: boolean;
  /** SIL-1324 — the line's cước gốc / phụ phí dầu / chi phí đã duyệt / VAT
   *  pairs. Optional so a rolling deployment can lag the wire. */
  components?: DebitRoundVarianceComponents;
  basisError?: string | null;
}

export interface DebitRoundVarianceReport {
  round: {
    id: number;
    roundNo: number;
    periodKey: string;
    direction: 'THU' | 'TRA';
    vatRate: number;
    closedAmount: number;
    closedVat: number;
    closedGross: number;
  };
  items: DebitRoundVarianceItem[];
  totals: {
    exportNet: number | null;
    /** SIL-1404 — the two preview total rows obey ONE rule ('Tổng trước
     *  thuế' = Σ the pre-VAT rows; 'Tổng' = trước thuế + VAT; VAT 0 → the two
     *  rows are equal): the footer 'Tổng' renders the ROW-DERIVED gross
     *  below — never the recorded total beside rows that already count their
     *  own components. Optional so a rolling deployment can lag the wire
     *  (the footer then degrades to the legacy figures). */
    exportVat?: number | null;
    exportGross?: number | null;
    closedNet?: number | null;
    closedVat?: number | null;
    closedGross?: number | null;
    /** The đợt's RECORDED total (round.amount) — the gate truth the summary
     *  and reconciliation assert against, never a row sum. */
    closedTotal: number;
    varianceNet: number | null;
  };
  /** Per-component aggregates (never summed over holes). Optional so a
   *  rolling deployment can lag the wire. */
  componentTotals?: DebitRoundVarianceComponents;
  /** K2.173 — the first divergence of the đợt (line + component + diff). */
  firstMismatch?: DebitRoundFirstMismatch | null;
  mismatchCount: number;
  reconciled: boolean;
  /** FIN-01 (SIL-1363) — the bridge that carries the delta into the Debit
   *  Note ("đối chiếu đủ mọi phát sinh trong đợt chốt, kể cả bill trước")
   *  plus the named refusal (dòng thiếu) when the gap cannot be carried. */
  reconciliation?: { lines: DebitRoundReconciliationLine[]; block: { message: string } | null };
  closedBasis: 'CHOT_RECORDED' | 'BOARD_FALLBACK';
  /** The reconciliation audit trail (who/why/when, old→new), newest first —
   *  rendered beside the table so a corrected total shows its grounds. */
  history: Array<{
    at: string;
    actorName: string | null;
    reason: string;
    beforeAmount: number;
    afterAmount: number;
    varianceNet: number;
  }>;
}

/** GET …/settlement-rounds/:id/variance — the export dialog's line-level
 *  mismatch table + audit trail (same office clearance as the preview). */
export async function getDebitRoundVariance(roundId: number): Promise<DebitRoundVarianceReport> {
  return api.get(`/accounting/debit-board/settlement-rounds/${roundId}/variance`);
}

export interface ReconcileDebitRoundResult {
  roundId: number;
  roundNo: number;
  periodKey: string;
  direction: 'THU' | 'TRA';
  lotCount: number;
  before: { amount: number; vat: number; gross: number };
  after: { amount: number; vat: number; gross: number };
  varianceNet: number;
  reconciledBy: number;
  reconciledByName: string | null;
  reconciledAt: string;
  reason: string;
}

/** POST …/settlement-rounds/:id/reconcile — realign the recorded closed total
 *  to Σ the underlying charges. The server refuses without a reason (and when
 *  there is no variance, or the đợt already issued a Debit Note). The
 *  material-write middleware demands an Idempotency-Key; one fresh UUID per
 *  click is the whole key (the unlock precedent — a replay converges
 *  server-side on the zero-variance refusal or the recorded response). */
export async function reconcileDebitRound(roundId: number, reason: string): Promise<ReconcileDebitRoundResult> {
  return api.post(`/accounting/debit-board/settlement-rounds/${roundId}/reconcile`, { reason }, {
    headers: { 'Idempotency-Key': `round-reconcile-${roundId}-${randomId()}` },
  });
}

export async function confirmRateAdjustments(requestIds: number[]): Promise<{ confirmed: number }> {
  return api.post('/accounting/debit-board/rate-adjustments/confirm', { requestIds });
}

export async function withdrawRateAdjustments(requestIds: number[]): Promise<{ withdrawn: number }> {
  return api.post('/accounting/debit-board/rate-adjustments/withdraw', { requestIds });
}
