/**
/**
 * API client for the Ops field-operations portal (docs/prd/OpsVanHanh.docx),
 * backed by backend/src/routes/ops.ts.
 */
import { api, fileCommandFingerprint } from '../lib/api';
import type { ExpenseCostGroup } from '@tingting/shared';

export interface OpsOrderItem {
  id: number;
  shipmentCode: string | null;
  status: string | null;
  tradeDirection: string | null;
  billRef: string | null;
  customerName: string | null;
  routeName: string | null;
  pinned: boolean;
  pinnedAt: string | null;
  containerCount: number;
  containerNumbers: string[];
  containerIds: number[];
  /** SIL-844 (id 973): EVERY container row (số hay chưa) — the expense
   *  picker's data. Optional: older payloads fall back to the
   *  containerIds/containerNumbers zip. */
  containers?: Array<{ id: number; number: string | null }>;
  /** SIL-601 (id 702): owning lot's mode — an LCL lot counts as 1 cont. */
  cargoMode?: 'FCL' | 'LCL' | null;
  /** SIL-1496 (UX-10) — số kiện hàng của lô (hàng lẻ hiển thị "N kiện" thay
   *  cho "1 cont" chỉ là đơn vị đếm). */
  packageCount?: number | null;
  /** SIL-1494 (UX-08): the lot carries an active accounting lock — expense
   *  writes are refused, so the form must say so before entry. */
  accountingLocked?: boolean;
  /** SIL-1494 QA retest 02/12: active LOT cost lock — the OTHER 409 the
   *  expense form must name up front (assertShipmentCostUnlocked). */
  costLocked?: boolean;
}

export interface OpsWalletSummary {
  totalAdvance: string;
  approved: string;
  pending: string;
  rejected: string;
  /**
/** Σ refundAmount các đề nghị thanh toán tạm ứng ĐÃ DUYỆT */
  returned: string;
  /**
/** totalAdvance − (approved + pending) − returned; có thể âm */
  balance: string;
}

export interface OpsFundBookEntry {
  key: string;
  date: string;
  kind: 'ADVANCE' | 'EXPENSE' | 'REFUND' | 'REFUND_REVERSAL' | 'REIMBURSEMENT';
  label: string;
  /** Mã chứng từ hiển thị (phiếu quyết toán / phiếu thu chi) hoặc null. */
  reference: string | null;
  /** Số tiền có dấu góc nhìn quỹ nhân viên: + nhận, − chi/hoàn. */
  amount: string;
}

export interface OpsFundBookPeriod {
  from?: string;
  to?: string;
}

export interface OpsFundBook {
  items: OpsFundBookEntry[];
  /** Σ toàn thời gian — luôn là con số này, không đổi theo khoảng lọc. */
  closing: string;
  walletBalance: string;
  /** "Còn phải hoàn ứng" của kế toán, cũng toàn thời gian. */
  outstandingAdvanceBalance: string;
  matches: boolean;
  /**
   * Card 20260928_168 (ruling PM 2026-09-29 câu 2): các con số theo khoảng
   * ngày đang chọn. `periodOpening` là số dư lũy kế TRƯỚC `from` (0 khi không
   * lọc) và `periodClosing` = periodOpening + net trong kỳ, tức số dư cuối
   * `to`; do đó periodOpening + (net trong kỳ) luôn bằng periodClosing — lát
   * cắt không bao giờ lệch với sổ mà nó cắt ra. from/to null = không lọc, và
   * khi đó `periodClosing` trùng đúng `closing` toàn thời gian.
   */
  period: { from: string | null; to: string | null };
  periodOpening: string;
  periodIn: string;
  periodOut: string;
  periodClosing: string;
}

export type OpsExpenseStatus = 'DRAFT' | 'RECORDED' | 'VOIDED' | 'PENDING' | 'APPROVED' | 'REJECTED';

/**
 * Card 20261008_2 — full-set per-status counts for the "Lịch sử chi phí"
 * status filter tabs (the envelope's `statusCounts`, never page-derived).
 * Each bucket sizes exactly the rows that tab reveals across BOTH sources the
 * list merges (native Ops rows + legacy trip-sourced rows), so the numeral
 * always agrees with the list behind it. Buckets the legacy loader's
 * asymmetry keeps out of a view (DRAFT/VOIDED/PENDING/REJECTED never see the
 * legacy rows) stay honest by construction; every key is always present and
 * an empty bucket is `0`, never absent.
 */
export interface OpsExpenseStatusCounts {
  all: number;
  DRAFT: number;
  RECORDED: number;
  VOIDED: number;
  PENDING: number;
  APPROVED: number;
  REJECTED: number;
}

export interface OpsExpenseRow {
  sourceKind?: 'OPS' | 'TRIP';
  sourceId?: number;
  /** Trip of a legacy (TRIP-sourced) row — the Sửa/Xóa route into the chi-hô
   *  entry APIs (card 071026141580). */
  tripId?: number | null;
  id: number;
  shipmentId: number;
  shipmentCode: string | null;
  billRef: string | null;
  /** SIL-858 — Khách hàng / Nhà máy column data. */
  customerName?: string | null;
  factoryName?: string | null;
  /** SIL-858 — the row's own container tờ khai (null on lot-wide rows). */
  declarationNumber?: string | null;
  /** SIL-858 — settlement voucher code when already settled. */
  opsSettlementCode?: string | null;
  containerNumber: string | null;
  /** SIL-881 — ALL cont numbers the row covers, id order (single-cont rows
   *  carry exactly one; chung lô rows none). */
  containerNumbers?: string[];
  expenseTypeCode: string;
  expenseTypeName: string | null;
  requiresInvoice: boolean | null;
  amount: string;
  paidAt: string;
  note: string | null;
  approvalStatus: OpsExpenseStatus;
  rejectionReason: string | null;
  opsSettlementId: number | null;
  hasPhoto: boolean;
  /** Nullable since card 20261005 — shipment-level accountant expenses have no individual payer. */
  paidById: number | null;
  paidByName: string | null;
  createdAt: string;
  version?: number;
  confirmedAt?: string | null;
  costGroup?: ExpenseCostGroup | null;
  feeName?: string | null;
  customerChargeAmount?: number | null;
  invoiceNumber?: string | null;
  invoiceDate?: string | null;
  /** SIL-1465 — the phiếu-thu badge: true while the row carries a phiếu thu
   *  still waiting for its invoice conversion (Chờ đổi HĐ). */
  isReceipt?: boolean | null;
  receiptNumber?: string | null;
  recoveryNote?: string | null;
}

export interface OpsExpensePhoto {
  id: number;
  storageKey: string;
  url: string;
  uploadedAt: string;
}

/** A cont that already carries someone's live cost declaration — the data
 *  behind the duplicate-cont warning on the declaration form (plan step 5).
 *  Warning-only: the form shows it and keeps saving enabled. */
export interface OpsContainerClaimant {
  containerId: number;
  containerNumber: string | null;
  paidByName: string | null;
  /** OPS-01 — the claiming row's fee type: the banner surfaces only the
   *  claims matching a draft row's selected type (V17 same-type law). */
  expenseTypeCode: string;
  expenseTypeName: string | null;
}

/** Card 141026230720 — one live row the write path bounced as a duplicate:
 *  same expense type on the same scope (container, or lot-wide). Rendered by
 *  the entry form's confirm panel before an explicit override resend. */
export interface OpsExpenseDuplicateHit {
  id: number;
  /** OPS-04 — the hit's own type + Số hóa đơn: "trùng = cùng cont + loại +
   *  ID hóa đơn (hoặc phạm vi)" — a repeat fee type under a DIFFERENT invoice
   *  number is a legitimate separate charge and never a duplicate. */
  expenseTypeCode: string;
  invoiceNumber: string | null;
  expenseTypeName: string | null;
  containerNumber: string | null;
  /** SIL-881 — every cont the earlier row covers; the refusal names the
   *  ones overlapping the new declaration. */
  containerNumbers?: string[];
  /** Previous entrant (chiphispec §2): id + name (username fallback). */
  paidById: number | null;
  paidByName: string | null;
  amount: string;
  paidAt: string;
}

/** SIL-1059 r3 — one probed fee type's live duplicates, the exact payload the
 *  write path's 409 carries per code, served read-only for the pre-save
 *  question. */
export interface OpsExpenseDuplicateProbe {
  items: Array<{ expenseTypeCode: string; duplicates: OpsExpenseDuplicateHit[] }>;
}

export interface OpsFleetTruck {
  truckId: number;
  licensePlate: string;
  trailerPlate: string | null;
  tripId: number | null;
  tripCode: string | null;
  shipmentId: number | null;
  shipmentCode: string | null;
  billRef: string | null;
  driverName: string | null;
  status: 'CREATED' | 'IN_TRANSIT' | 'COMPLETED' | null;
  lastEventType: string | null;
  updatedAt: string | null;
}

export interface OpsSettlementListItem {
  id: number;
  code: string;
  status: 'DRAFT' | 'RECORDED' | 'VOIDED' | 'PENDING' | 'APPROVED' | 'REJECTED';
  totalAmount: string;
  note: string | null;
  createdAt: string;
  approvedAt: string | null;
  opsUserId: number;
  opsUserName: string | null;
}

export interface OpsSettlementGroupItem {
  id?: number;
  shipmentId: number;
  shipmentCode: string | null;
  customerName: string | null;
  billRef: string | null;
  containerNumber: string | null;
  /** SIL-811 — the row's container cell: assigned cont, else the lot's merged
   *  roll-call ('2 cont: …'), else 'Phí chung lô'. */
  containerLabel?: string | null;
  /** SIL-811/SIL-845 — this row's cont tờ khai (null on lot-wide rows) plus
   *  the lot's cont/tờ khai roll-calls, feeding the flat phiếu's Số tờ khai
   *  cell via settlementRowDeclarationCell. */
  declarationNumber?: string | null;
  lotContainerNumbers?: string[] | null;
  lotDeclarationNumbers?: string[] | null;
  expenseTypeName: string | null;
  requiresInvoice: boolean | null;
  amount: string;
  approvalStatus: string;
}

export interface OpsSettlementDetail {
  settlement: Omit<OpsSettlementListItem, 'opsUserId' | 'opsUserName'> & {
    opsUserId: number;
    opsUserName: string | null;
  };
  grouping: {
    groups: Array<{
      shipmentId: number;
      shipmentCode: string | null;
      customerName: string | null;
      billRef: string | null;
      withInvoice: { items: OpsSettlementGroupItem[]; total: string };
      withoutInvoice: { items: OpsSettlementGroupItem[]; total: string };
      total: string;
    }>;
    // SIL-751 — rawGrand/excludedNegative expose the card 20260928_197 rule
    // (grand excludes negative rows) so the sheet can show the reconciliation
    // line: grand = rawGrand − excludedNegative.
    totals: {
      withInvoice: string;
      withoutInvoice: string;
      grand: string;
      rawGrand: string;
      excludedNegative: string;
    };
  };
}

export interface OpsExpenseTypeOption {
  id: number;
  code: string;
  name: string;
  requiresInvoice: boolean | null;
  /** Card 20260928_161 — the catalog's settlement category (LIFT / DROP /
   *  HQGS / CSHT / KHAC / PHAT_SINH, null = chưa phân loại). Always sent by
   *  `/ops/expense-types`; the Ops form derives its Nâng / Hạ / Phí khác group
   *  from it. Optional only so hand-written fixtures stay valid. */
  category?: string | null;
}

export interface OpsAdvanceRequestRow {
  id: number;
  version: number;
  requesterId: number;
  amount: string;
  /** Posted funding, net of reversals. Absent means UNKNOWN, never "unfunded". */
  fundedAmount?: number;
  reason: string;
  status: string;
  createdAt: string;
  approverName?: string | null;
  approvedAt?: string | null;
}

export interface OpsAdvanceRequestEnvelope {
  items: OpsAdvanceRequestRow[];
  total: number;
  page: number;
  limit: number;
  /**
   * Full-set counts per status (requester-scoped, status filter excluded) —
   * KPIs must never derive from the current page (ForwarderAdvancesPage rule).
   * Optional only so hand-written fixtures stay valid; the server always sends
   * it.
   */
  statusCounts?: Record<string, number>;
}

function qs(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : '';
}

export const opsClient = {
  // ── Kế hoạch làm hàng ──
  // SIL-843 — date param tùy chọn; response date là ngày đã lọc hoặc null
  // (null = danh sách xuyên ngày: mặc định không chọn ngày, hoặc đang tìm kiếm).
  getOrders: (date: string, q?: string) =>
    api.get<{ date: string | null; items: OpsOrderItem[] }>(`/ops/orders${qs({ date, q })}`),
  /**
/** PUT set-semantics: a replayed request converges instead of toggling. */
  setPin: (shipmentId: number, pinned: boolean) =>
    api.put<{ pinned: boolean }>(`/ops/orders/shipment-pins/${shipmentId}`, { pinned }),

  // ── Ví ──
  getWalletSummary: () => api.get<OpsWalletSummary>('/ops/wallet/summary'),
  // Card 20260928_168 — the sổ quỹ reads over a period (ruling PM câu 2). The
  // window is part of the REQUEST, not a client-side filter, so the rows and
  // the summary figures always come from one read of one window.
  getFundBook: (period?: OpsFundBookPeriod) =>
    api.get<OpsFundBook>(`/ops/wallet/fund-book${qs({ from: period?.from, to: period?.to })}`),
  getWalletExpenses: (status?: OpsExpenseStatus) =>
    api.get<{ items: OpsExpenseRow[]; statusCounts: OpsExpenseStatusCounts }>(`/ops/wallet/expenses${qs({ status })}`),
  createAdvanceRequest: (body: { amount: number; reason: string }) =>
    api.post<unknown>('/ops/wallet/advance-requests', body),
  getWalletAdvanceRequests: (params?: { status?: string; page?: number; limit?: number }) =>
    api.get<OpsAdvanceRequestEnvelope>(
      `/ops/wallet/advance-requests${qs({ status: params?.status, page: params?.page, limit: params?.limit })}`,
    ),

  // ── Khoản chi ──
  getExpenseTypes: () =>
    api.get<{ items: OpsExpenseTypeOption[] }>('/ops/expense-types'),
  // SIL-813 — the creatable catalog: a typed fee name the list lacks is
  // persisted into the matching group (requiresInvoice follows the TAB) and
  // comes back as a full option for the next dialogs. created=false means the
  // name already existed and the live row returned.
  createExpenseType: (body: { name: string; requiresInvoice: boolean }) =>
    api.post<{ item: OpsExpenseTypeOption; created: boolean }>('/ops/expense-types', body),
  // Duplicate-cont heads-up: who already declared against each cont of the
  // lot. Warning-only — never a write verdict (plan step 5 removed the grant).
  getContainerClaimants: (shipmentId: number) =>
    api.get<OpsContainerClaimant[]>(`/ops/expenses/cont-claimants${qs({ shipmentId })}`),
  // SIL-1059 r3 — the PRE-SAVE duplicate question: the same live rows the
  // write gate checks (same type + same set-overlap scope), read-only, so the
  // dialog opens the yellow panel before Lưu instead of only after a 409.
  // One call covers every distinct fee type the draft carries; an empty
  // containerIds means the chung-lô scope, which the write gate never bounces.
  checkExpenseDuplicates: (shipmentId: number, expenseTypeCodes: string[], containerIds: number[]) =>
    api.get<OpsExpenseDuplicateProbe>(`/ops/expenses/duplicate-check${qs({
      shipmentId,
      expenseTypeCodes: expenseTypeCodes.join(','),
      containerIds: containerIds.join(','),
    })}`),
  createExpense: (body: {
    shipmentId: number;
    /** SIL-881 — the FULL container set of ONE declaration (K cont + tổng X =
     *  01 dòng). The server folds a legacy single id into the set. */
    shipmentContainerIds?: number[];
    shipmentContainerId?: number | null;
    expenseTypeCode: string;
    amount: string | number;
    paidAt: string;
    note?: string | null;
    photoStorageKeys?: string[];
    costGroup?: ExpenseCostGroup;
    hasInvoice?: boolean;
    feeName?: string;
    invoiceNumber?: string | null;
    invoiceDate?: string | null;
    /** SIL-1465 — the '[ ] Phiếu thu' flag: true ships the receipt number and
     *  lets invoiceNumber ride null until the invoice conversion. */
    isReceipt?: boolean;
    receiptNumber?: string | null;
    recoveryNote?: string | null;
    /** Card 20260921_5 — the Thực-thu side of the no-invoice pair; the server
     *  route schema has always accepted it (invoice rows ignore the override). */
    customerChargeAmount?: string | number | null;
    /** Card 141026230720 — set only after the operator explicitly confirmed
     *  the duplicate warning (legit split payments etc.). The unconfirmed
     *  save bounces with 409 OPS_EXPENSE_DUPLICATE and the modal shows the
     *  confirm panel instead of a red toast. */
    duplicateConfirmed?: boolean;
  }) => api.post<OpsExpenseRow & { id: number }>('/ops/expenses', body),
  updateExpense: (id: number, body: Record<string, unknown>) =>
    api.patch<OpsExpenseRow>(`/ops/expenses/${id}`, body),
  deleteExpense: (id: number, reason: string) => api.delete<{ success: boolean }>(`/ops/expenses/${id}`, { body: JSON.stringify({ reason }) }),
  uploadExpensePhoto: async (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    const fingerprint = ['ops-expense-photo', fileCommandFingerprint(file)].join(':');
    return api.upload('/ops/expense-photos/upload', formData, {
      retryFingerprint: fingerprint,
    }) as Promise<{ storageKey: string; url: string }>;
  },
  attachExpensePhoto: (expenseId: number, storageKey: string) =>
    api.post<OpsExpensePhoto | null>(`/ops/expenses/${expenseId}/photos`, { storageKey }),
  deleteExpensePhoto: (photoId: number) =>
    api.delete<{ success: boolean }>(`/ops/expense-photos/${photoId}`),
  getExpensePhotos: (expenseId: number) =>
    api.get<{ items: OpsExpensePhoto[] }>(`/ops/expenses/${expenseId}/photos`),

  // ── Đối soát khoản chi ──
  getSettlements: (status?: string) =>
    api.get<{ items: OpsSettlementListItem[] }>(`/ops/settlements${qs({ status })}`),
  createSettlement: (note?: string) =>
    api.post<OpsSettlementListItem>('/ops/settlements', note ? { note } : {}),
  getSettlement: (id: number) =>
    api.get<OpsSettlementDetail>(`/ops/settlements/${id}`),
  /** Blob download via the authed api client — plain <a href> would 401
   *  because authMiddleware reads only the Authorization header. */
  downloadSettlementExport: async (id: number, code: string, admin = false) => {
    const blob = await api.getBlob(`/ops/${admin ? 'admin/' : ''}settlements/${id}/export`);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${code}.xlsx`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  },

  // ── Fleet ──
  // SIL-1088 (K2.85) — scope ('assigned' mặc định | 'all') + month/year của
  // bộ chọn tháng toàn cục: mức 3 tra cứu theo tháng, không bao giờ bỏ qua
  // tham số.
  getFleet: (params: { scope?: 'assigned' | 'all'; month?: number; year?: number } = {}) =>
    api.get<{ items: OpsFleetTruck[] }>(`/ops/fleet${qs(params)}`),
  getTruckOpsAssignments: () =>
    api.get<{ items: Array<{ truckId: number; opsUserId: number; opsUserName: string | null }> }>(
      '/ops/trucks/ops-assignments'),
  setTruckOpsAssignment: (truckId: number, opsUserId: number | null) =>
    api.put<{ opsUserId: number | null }>(`/ops/trucks/${truckId}/ops-assignment`, { opsUserId }),

  // ── Sổ khoản chi (kế toán/quản lý) ──
  getAdminExpenses: (filters: { status?: OpsExpenseStatus; opsUserId?: number; from?: string; to?: string } = {}) =>
    api.get<{ items: OpsExpenseRow[] }>(`/ops/admin/expenses${qs(filters)}`),
  getAdminSettlements: (status?: string) =>
    api.get<{ items: OpsSettlementListItem[] }>(`/ops/admin/settlements${qs({ status })}`),
  getAdminSettlement: (id: number) =>
    api.get<OpsSettlementDetail>(`/ops/admin/settlements/${id}`),
  reopenSettlementDraft: (id: number) => api.post<OpsSettlementListItem>(`/ops/settlements/${id}/reopen-draft`, {}),
  finalizeSettlement: (id: number) => api.post<OpsSettlementListItem>(`/ops/settlements/${id}/finalize`, {}),
};
