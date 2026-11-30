// Card 20260921_12 — Bảng kiểm soát phơi phiếu / tiền đường client.
import { api } from '../lib/api';
import type { ShipmentDebitDetail } from './shipmentDebit';

export type ChiHoConfirmation = 'CONFIRMED' | 'UNCONFIRMED';

/** SIL-974 (K10.54 §10.8.6) — the ngoài-chốt trips beside the board window.
 *  The shape IS the debit-detail section's (card 20260924_3), so the ONE
 *  shared `UnattachedTripsTable` renders both surfaces — never re-declared. */
export type PhoiPhieuUnattachedTrip = ShipmentDebitDetail['unattachedTrips'][number];

export interface PhoiPhieuRow {
  tripId: number;
  tripCode: string | null;
  shipmentId: number;
  shipmentCode: string | null;
  billOrBooking: string | null;
  customerName: string | null;
  factoryName?: string | null;
  routeName: string | null;
  containerNumber: string | null;
  containerTypeLabel: string | null;
  /** Card 20260921_15 — trọng lượng HÀNG. */
  cargoWeightKg: number | null;
  /** Card 20260928_172 — TRỌNG TẢI CONTAINER (rated capacity of the type).
   *  Distinct from the cargo weight; null = this type has no rating. */
  containerPayloadKg: number | null;
  liftSite: string | null;
  dropSite: string | null;
  plateNumber: string | null;
  driverName: string | null;
  carrierName?: string | null;
  /** FB-097 — NCC nhà xe của chuyến (suppliers.id khi external là SUPPLIER). */
  carrierSupplierId?: number | null;
  departureDate: string | null;
  /** Appointment day in Vietnam, or the established shipment schedule fallback. */
  transportDate?: string | null;
  tripStatus: string | null;
  /** SIL-1246 reopen — the LOT (shipment) status: keys the '+ Chi phí'
   *  drawer's completed-lot reconciliation warning (KB §1.1.4). */
  shipmentStatus?: string | null;
  /** The day the POD paper was taken (ngày lấy phơi) as entered on the desktop
   *  detail dialog — the board's "đã nhận phơi / chưa nhận phơi" state and its
   *  date read from this pair. Optional so an older in-flight payload renders. */
  phoiTakenDate?: string | null;
  /** The accountant's free-text take status, ride-along detail under the
   *  binary phoi state. */
  phoiTakeStatus?: string | null;
  /** 0 when the lot holds no OPS/TRIP chi-hộ rows — a verified zero, never
   *  null (SIL-729 r8, KB §6.7: a lot-attached cell never reads 'Chưa xác
   *  định'; the chi-hộ dialog prints the same 0). */
  chiHoThu: number;
  chiHoTra: number;
  /** Ticket 18/11 Task 3.1 — cột GHI CHÚ đứng ngay sau TRẠNG THÁI: ghi chú
   *  composed của lô (CUS customerNotes trước, điều vận operationalNotes
   *  sau, nối '; '). Optional so an older in-flight payload renders '—'. */
  ghiChu?: string | null;
  /** CR12-03 (SIL-1464) — the accountant's OWN note (trip_financial_state.
   *  phoi_accountant_note). Separate data from `ghiChu`/cusDispatchNotes;
   *  optional so an older in-flight payload renders '—'. */
  accountantNote?: string | null;
  /** Card 20261002_292: the COMPANY-paid (TRIP-kind) slice of the chi-hộ
   *  totals, labeled separately in the cell. Optional so an older in-flight
   *  backend payload still renders. */
  chiHoTripThu?: number | null;
  chiHoTripTra?: number | null;
  tienDuong: number | null;
  pendingTienDuongAmount?: number;
  pendingTienDuongCount?: number;
  /** Per-direction eligible-entry counts (approved ∧ remaining>0) — the
   *  toolbar counter previews exactly what the voucher will consume. */
  eligibleIn: number;
  eligibleOut: number;
  cusDispatchNotes: string[];
  /** Card 20260928_162 — the OPS expense-note family (the not-charged REASON
   *  foremost) from the same projection the dispatch plan grids read. Reason
   *  text only: no amount, no fund detail (OpsVanHanh §9.1). Optional so an
   *  older in-flight backend payload still renders. */
  opsRecoveryNotes?: string[];
  driverNote: string | null;
  confirmable: boolean;
  openSources: Array<{ sourceId: number; expectedVersion: number; remaining: number }>;
  /** SIL-783 (id 906) — the trip's chi-hộ rows for the board's inline
   *  Số-HĐ editing. Optional so an older in-flight backend payload renders.
   *  SIL-807 — every expense row of the lot shows (OPS/DRIVER/TRIP);
   *  `sourceKind` picks the entries/:kind mutation route, DRIVER rows carry
   *  `costType` for the fee-label fallback. */
  chiHoRows?: Array<{
    entryId: number;
    sourceId: number;
    version: number;
    sourceKind?: 'OPS' | 'DRIVER' | 'TRIP';
    costType?: string | null;
    feeName: string | null;
    invoiceNumber: string | null;
    confirmed: boolean;
  }>;
  /** SIL-1085 (K2.71) — the per-direction disposition of this row's chi-hộ
   *  khoản: the ones the consolidated phiếu will carry, and the ones it leaves
   *  out, each with its reason. The rule is the counter's own, so the count
   *  and the disclosure can never disagree. */
  voucherSources?: {
    IN: PhoiPhieuVoucherSource[];
    OUT: PhoiPhieuVoucherSource[];
  };
}

/** SIL-1085 (K2.71) — one chi-hộ khoản's disposition in the consolidated
 *  phiếu. `feeName` + `invoiceNumber` are the display name the screen shows
 *  (the KB asks for the fee name, never an internal code); `reason` is why
 *  the phiếu leaves the khoản out. */
export interface PhoiPhieuVoucherSource {
  sourceId: number;
  entryId: number;
  sourceKind: 'OPS' | 'DRIVER' | 'TRIP';
  /** The lái-xe cost type — the fee-label fallback when feeName is blank. */
  costType?: string | null;
  feeName: string | null;
  invoiceNumber: string | null;
  confirmed: boolean;
  /** The money this khoản carries on this direction (0 when it carries none). */
  amount: number;
  /** True = the consolidated phiếu will carry this khoản. */
  included: boolean;
  /** Why the phiếu leaves it out; null when it is carried. */
  reason: 'UNCONFIRMED' | 'SETTLED' | 'NO_PAYABLE' | 'NO_RECEIVABLE' | 'NOT_CHI_HO' | null;
}

export async function listPhoiPhieuRows(params: {
  dateFrom?: string; dateTo?: string; status?: string; search?: string;
  sortBy?: 'grouped' | 'date'; confirmation?: ChiHoConfirmation | '';
}): Promise<{ items: PhoiPhieuRow[]; unattachedTrips?: PhoiPhieuUnattachedTrip[] }> {
  const query = new URLSearchParams();
  if (params.dateFrom) query.set('dateFrom', params.dateFrom);
  if (params.dateTo) query.set('dateTo', params.dateTo);
  if (params.status) query.set('status', params.status);
  if (params.search) query.set('search', params.search);
  if (params.sortBy) query.set('sortBy', params.sortBy);
  if (params.confirmation) query.set('confirmation', params.confirmation);
  return api.get(`/expense-accounting/phoi-phieu/rows?${query.toString()}`);
}

export async function createPhoiPhieuVoucher(body: {
  tripIds: number[];
  /** SIL-1030 (K6.13) — the shared lot's shipment ids (lots with no single
   *  live trip); omitted when the selection is trips only. */
  shipmentIds?: number[];
  direction: 'IN' | 'OUT';
  treasuryAccountId: number;
  /** SIL-1030 (K6.13) — "ngày chi" of the phiếu form; omitted = today. */
  valueDate?: string;
  physicalReference?: string;
  /** SIL-1099 (K2.113) — per-source Số tiền (partial collection), keyed by the
   *  OPS source id the lot entries carry; omitted = book full remaining. */
  amountBySourceId?: Record<string, number>;
  /** SIL-1099 (K2.113 §2.2.8.4) — thu một phần, giữ phần còn lại: the bare
   *  single-khoản split (`amount` thu / `part` giữ lại). Multi-khoản uses
   *  `amountBySourceId`. */
  amount?: number;
  part?: number;
}, idempotencyKey?: string): Promise<{ voucherId: number; code: string; total: number; entries: number }> {
  return api.post('/expense-accounting/phoi-phieu/vouchers', body, {
    idempotencyKey,
  });
}

export async function listPhoiPhieuStk(): Promise<{ items: Array<{ id: number; code: string; name: string }> }> {
  return api.get('/expense-accounting/phoi-phieu/stk');
}

export interface PhoiPhieuFeeRow {
  /** The OPS EXPENSE entry id — the id space every mutation route keys on. */
  entryId: number;
  sourceId: number;
  version: number;
  sourceKind?: 'OPS' | 'TRIP';
  feeName: string | null;
  /** Card 2026-10-05_373 spec table 1.1.3 — "Nội dung phí kèm mã đơn". The
   *  table's own "Hóa đơn" column carries the invoice number, so this is the
   *  lot / shipment code. */
  shipmentCode?: string | null;
  invoiceNumber: string | null;
  amountTra: number;
  amountThu: number | null;
  payerName: string | null;
  payerUserId: number | null;
  confirmed: boolean;
}

export interface PhoiPhieuChiHoDetail {
  tripId: number;
  tripCode: string | null;
  shipmentId: number;
  ngayLayPhoi: string | null;
  trangThaiLay: string | null;
  rows: PhoiPhieuFeeRow[];
  totals: { thu: number; tra: number };
}

export async function getPhoiPhieuChiHo(tripId: number, confirmation?: ChiHoConfirmation): Promise<PhoiPhieuChiHoDetail> {
  const query = confirmation ? `?confirmation=${confirmation}` : '';
  return api.get(`/expense-accounting/phoi-phieu/${tripId}/chi-ho${query}`);
}

export async function updatePhoiPhieuMeta(tripId: number, body: {
  ngayLayPhoi?: string | null; trangThaiLay?: string | null;
}, idempotencyKey?: string): Promise<{ ok: true }> {
  return api.put(`/expense-accounting/phoi-phieu/${tripId}/phoi-meta`, body, {
    idempotencyKey,
  });
}

/** CR12-03 (SIL-1464) — the accountant saves their OWN note on a board trip.
 *  PUT /phoi-phieu/:tripId/accountant-note — idempotency-keyed like every
 *  material write; `note: null` clears. The endpoint cannot touch the
 *  dispatch notes (shipments.customer_notes / operational_notes). */
export async function updatePhoiPhieuAccountantNote(tripId: number, body: {
  note: string | null;
}, idempotencyKey?: string): Promise<{ tripId: number; accountantNote: string | null; updatedAt: string }> {
  return api.put(`/expense-accounting/phoi-phieu/${tripId}/accountant-note`, body, {
    idempotencyKey,
  });
}

// Card 20261005 — ô "Cược" Bill/Book. Tra từ chính các lô hàng còn sống theo
// 1–4 chữ số; server trả tối đa 10 dòng gợi ý.
export interface BillBookMatch {
  shipmentId: number;
  reference: string;
  shippingLineName: string | null;
  customerName: string | null;
}

export async function searchBillBook(digits: string): Promise<{ items: BillBookMatch[] }> {
  return api.get(`/shipments/bill-book-search?digits=${encodeURIComponent(digits)}`);
}

export async function setPhoiPhieuDeposit(tripId: number, body: {
  depositShipmentId: number | null;
  depositBillNumber: string | null;
  expectedVersion: number;
}): Promise<{ ok: true; version: number }> {
  return api.put(`/expense-accounting/phoi-phieu/${tripId}/deposit`, body);
}

export interface PhoiPhieuDepositState {
  depositBillNumber: string | null;
  depositShipmentId: number | null;
  depositCustomerName: string | null;
  tripVersion: number;
}

export async function getPhoiPhieuDeposit(tripId: number): Promise<PhoiPhieuDepositState> {
  return api.get(`/expense-accounting/phoi-phieu/${tripId}/deposit`);
}

export async function updatePhoiPhieuRowAmounts(tripId: number, sourceId: number, body: {
  expectedVersion: number; reason: string; amount?: number; customerChargeAmount?: number;
  payerUserId?: number | null;
  /** SIL-783 (id 906) — the Số HĐ edit from the board; null clears it. The
   *  update schema already accepts it (expenseInputFields). */
  invoiceNumber?: string | null;
}, opts: { kind?: 'OPS' | 'DRIVER' | 'TRIP'; idempotencyKey?: string } = {}): Promise<unknown> {
  return api.post(`/expense-accounting/entries/${opts.kind ?? 'OPS'}/${sourceId}/update`, body, {
    idempotencyKey: opts.idempotencyKey,
  });
}

export async function createPhoiPhieuRow(tripId: number, body: Record<string, unknown>, idempotencyKey?: string): Promise<unknown> {
  return api.post('/expense-accounting/entries', { tripId, ...body } as Record<string, unknown>, {
    idempotencyKey,
  });
}

export async function voidPhoiPhieuRow(tripId: number, sourceId: number, reason: string, idempotencyKey?: string): Promise<{ ok: true }> {
  return api.delete(`/expense-accounting/phoi-phieu/${tripId}/rows/${sourceId}`, {
    headers: { 'Content-Type': 'application/json' }, idempotencyKey,
    body: JSON.stringify({ reason }),
  });
}

export interface PhoiPhieuTienDuongRow {
  sourceId: number;
  version: number;
  costType: string;
  feeName: string | null;
  driverEnteredAmount: number | null;
  amount: number;
  confirmed: boolean;
  driverName: string | null;
  /** Card 20261005_373: the accountable person behind the payment, matching the
   *  chi-hộ row's `payerName`. The tiền-đường grid reads it only for display —
   *  no mutation, no aria/tooltip. `null` renders `—`. */
  payerName: string | null;
  occurredAt: string | null;
}

export interface PhoiPhieuTienDuongDetail {
  tripId: number;
  tripCode: string | null;
  rows: PhoiPhieuTienDuongRow[];
  totals: { total: number; confirmed: number };
  /** SIL-1068 — the trip's norm allowance when it is the money the board's
   *  Tiền đường cell falls back to (no counted confirmed driver road row),
   *  null otherwise; the dialog prints it so "Đã duyệt" equals the cell. */
  normAllowance: number | null;
}

export async function getPhoiPhieuTienDuong(tripId: number): Promise<PhoiPhieuTienDuongDetail> {
  return api.get(`/expense-accounting/phoi-phieu/${tripId}/tien-duong`);
}

export async function confirmPhoiPhieuTienDuong(tripId: number, sourceId: number, expectedVersion: number, idempotencyKey?: string): Promise<unknown> {
  return api.post('/expense-accounting/confirm', {
    entries: [{ sourceKind: 'DRIVER', sourceId, expectedVersion }],
  }, { idempotencyKey });
}

export interface PhoiPhieuReportRow {
  party: string;
  /** Card 201026095604b — operational display label (shortName ?? name).
   *  `party` stays the grouping/drill-down key; display layers read this
   *  field instead of deriving a short form from the string. */
  partyShortName: string | null;
  /** Ledger-side entity identity the aging/payables reconciliation joins by
   *  (ID-first; name is only the fallback). Null for unknown/internal rows. */
  partyId: number | null;
  partyKind: 'customer' | 'carrier' | 'vendor' | null;
  /** SIL-1015 (CR-011 Task 3.2) — the payables split key: true only for the
   *  own-fleet ('XE NHÀ — SILVER SEA') row, so the report splits Xe nhà vs
   *  Vendor on a wire fact, never on the party display string. */
  isOwnFleet: boolean;
  tienNang: number;
  tienHa: number;
  psKhac: number;
  tongPhaiThuTra: number;
  daThuTra: number;
  conLai: number;
  ghiChu: string | null;
  /** Card 20260928_173 AC2/AC3 — movements in the period, and both ledger
   *  legs of the subject: the receivable (cash IN) and the payable (cash OUT).
   *  A subject that moved on both is one row, so it needs both figures. */
  soLuong: number;
  phaiThu: number;
  phaiTra: number;
}

export async function getPhoiPhieuReport(kind: 'THU' | 'TRA', params: {
  dateFrom?: string; dateTo?: string;
  scope?: 'SELF' | 'ALL' | 'UNASSIGNED';
}): Promise<{ rows: PhoiPhieuReportRow[]; grand: PhoiPhieuReportRow }> {
  const query = new URLSearchParams({ kind });
  if (params.dateFrom) query.set('dateFrom', params.dateFrom);
  if (params.dateTo) query.set('dateTo', params.dateTo);
  if (params.scope) query.set('scope', params.scope);
  return api.get(`/expense-accounting/phoi-phieu/report?${query.toString()}`);
}

/** Card 191026160000 — one summary row's drill-down: the party's not-yet-paid
 *  lots in the same window, carrying the per-fee family split (nâng / hạ /
 *  PS khác) and each source's open remainder. */
export interface PhoiPhieuPartyLot {
  /** The trip the lot books through; NULL = the shipment's shared fees with
   *  no single live trip (SIL-729). SIL-1030 (K6.13): those book through
   *  their shipmentId in the batch phiếu — the drawer's selection key is the
   *  negated shipment id. */
  tripId: number | null;
  shipmentId: number;
  billOrBooking: string | null;
  containerNumber: string | null;
  plateNumber?: string | null;
  departureDate: string | null;
  tienNang: number;
  tienHa: number;
  psKhac: number;
  total: number;
  daThuTra: number;
  conLai: number;
  /** Ticket 18/11 Task 3.2 — the main board's composed Ghi chú of the lot.
   *  Optional so an older in-flight payload renders '—'. */
  ghiChu?: string | null;
  /** SIL-916 — the party the lot's money belongs to. Carried on the row so the
   *  BATCH drill-down (every party in the window) shows whose money it is. */
  party?: string;
  entries: Array<{ sourceId: number; expectedVersion: number; amount: number; bucket: 'nang' | 'ha' | 'khac' }>;
  /** SIL-1085 (K2.71a) — the khoản the phiếu leaves out (chưa đối chiếu):
   *  named by fee + amount so the drawer never drops them in silence.
   *  Optional so an older in-flight payload renders an empty list. */
  excluded?: Array<{ sourceId: number; feeName: string | null; amount: number }>;
}

export async function getPhoiPhieuPartyLots(kind: 'THU' | 'TRA', party: string | null, params: {
  dateFrom?: string; dateTo?: string;
  scope?: 'SELF' | 'ALL' | 'UNASSIGNED';
}): Promise<{ items: PhoiPhieuPartyLot[] }> {
  const query = new URLSearchParams({ kind });
  // A null party = the BATCH drill-down (every party in the window).
  if (party) query.set('party', party);
  if (params.dateFrom) query.set('dateFrom', params.dateFrom);
  if (params.dateTo) query.set('dateTo', params.dateTo);
  if (params.scope) query.set('scope', params.scope);
  return api.get(`/expense-accounting/phoi-phieu/report/party-lots?${query.toString()}`);
}

// Card 20260921_8 — vehicle → kế toán assignment board data + reassignment.
export interface PhoiPhieuTruckAssignment {
  truckId: number;
  plate: string;
  accountantId: number | null;
  accountantName: string | null;
  version: number;
}
export interface PhoiPhieuTruckAssignmentBoard {
  assignments: PhoiPhieuTruckAssignment[];
  unassignedTrucks: Array<{ truckId: number; plate: string }>;
  accountants: Array<{ id: number; fullName: string | null }>;
}

export async function listPhoiPhieuTruckAssignments(): Promise<PhoiPhieuTruckAssignmentBoard> {
  return api.get('/expense-accounting/phoi-phieu/truck-assignments');
}

export async function assignPhoiPhieuTruckAccountant(truckId: number, body: {
  accountantId: number | null; expectedVersion: number;
}, idempotencyKey?: string): Promise<unknown> {
  return api.put(`/expense-accounting/phoi-phieu/trucks/${truckId}/accountant`, body, {
    idempotencyKey,
  });
}

// Card 20260928_166 — the 39-truck split in ONE request. The route is
// all-or-nothing (assignTruckAccountantsBatch runs inside a single
// transaction), so a bad truck aborts the whole batch rather than leaving a
// half-applied split, and re-sending a batch whose trucks are already on that
// accountant is a no-op instead of a second audit row. This client was simply
// missing: the route existed, nothing could reach it.
export async function assignPhoiPhieuTruckAccountantsBatch(body: {
  accountantId: number | null; truckIds: number[];
}, idempotencyKey?: string): Promise<{ items: PhoiPhieuTruckAssignment[] }> {
  return api.post('/expense-accounting/assignments/batch', body, { idempotencyKey });
}

export async function correctPhoiPhieuRow(sourceId: number, body: Record<string, unknown>, opts: { kind?: 'OPS' | 'DRIVER' | 'TRIP'; idempotencyKey?: string } = {}): Promise<unknown> {
  return api.post(`/expense-accounting/entries/${opts.kind ?? 'OPS'}/${sourceId}/correct`, body, {
    idempotencyKey: opts.idempotencyKey,
  });
}
