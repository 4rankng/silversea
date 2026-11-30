import { z } from 'zod';
import { DriverIncidentalCostType } from './constants';
import type { TreasuryFundCode } from './schemas/treasury';

export const EXPENSE_SOURCE_KINDS = ['OPS', 'DRIVER', 'TRIP', 'INVOICE'] as const;
export type ExpenseSourceKind = typeof EXPENSE_SOURCE_KINDS[number];
export const EXPENSE_COST_GROUPS = ['INVOICED_LIFT', 'INVOICED_DROP', 'INVOICED_OTHER', 'OPS_REGULAR', 'OPS_INCIDENTAL', 'DRIVER_SHIPMENT', 'DRIVER_ROAD', 'INVOICE_SERVICE'] as const;
export type ExpenseCostGroup = typeof EXPENSE_COST_GROUPS[number];
export const EXPENSE_COST_GROUP_LABELS: Record<ExpenseCostGroup, string> = {
  INVOICED_LIFT: 'Nâng có hóa đơn', INVOICED_DROP: 'Hạ có hóa đơn', INVOICED_OTHER: 'Chi hộ có hóa đơn khác',
  OPS_REGULAR: 'Giao nhận Ops', OPS_INCIDENTAL: 'Phát sinh Ops', DRIVER_SHIPMENT: 'Chi phí lô hàng',
  DRIVER_ROAD: 'Tiền đường', INVOICE_SERVICE: 'Chi phí hóa đơn',
};
/** SIL-1098 (KB §5.4.5 K5.35 = §6.2 K6.12; QuyTrinhO2C.md §7.5) — nguồn quỹ
 *  bắt buộc của một DÒNG CHI theo nhóm chi phí: dòng chi hộ có hóa đơn (kể cả
 *  chi phí hóa đơn) thuộc Quỹ tiền mặt; ứng Ops, chi phí lô hàng không hóa đơn,
 *  phát sinh Ops, tiền đường và cược container thuộc Quỹ công ty. Chọn sai thì
 *  phiếu bị từ chối kèm tên dòng sai quỹ; phiếu trộn dòng hai nguồn bị từ chối
 *  kèm yêu cầu tách phiếu. BE (`assertVoucherFundMatches`) và FE (hộp thoại lập
 *  phiếu) đọc chung bảng này — hai cổng không được lệch nhau (tiền lệ SIL-769). */
export const EXPENSE_COST_GROUP_REQUIRED_FUND: Readonly<Record<ExpenseCostGroup, TreasuryFundCode>> = {
  INVOICED_LIFT: 'TM', INVOICED_DROP: 'TM', INVOICED_OTHER: 'TM', INVOICE_SERVICE: 'TM',
  OPS_REGULAR: 'COMPANY', OPS_INCIDENTAL: 'COMPANY', DRIVER_SHIPMENT: 'COMPANY', DRIVER_ROAD: 'COMPANY',
};
/** Tên dòng khi từ chối ("tên dòng sai quỹ" của K5.35): tên phí + nhãn nhóm —
 *  tên phí trống thì lấy nhãn nhóm, thiếu nhóm thì để dấu ngang. Hợp đồng hiển
 *  thị dùng chung để thông báo BE và FE gọi tên cùng một dòng như nhau. */
export function expenseCostLineName(feeName: string | null | undefined, costGroup: ExpenseCostGroup | null | undefined): string {
  const label = costGroup ? EXPENSE_COST_GROUP_LABELS[costGroup] : null;
  const fee = feeName?.trim();
  return fee ? (label ? `${fee} (${label})` : fee) : label ?? '—';
}
/** Suggested labels only: selecting one never invents a rate or a transaction. */
export const OPS_EXPENSE_SUGGESTIONS: ReadonlyArray<{ group: ExpenseCostGroup; names: readonly string[] }> = [
  { group: 'INVOICED_LIFT', names: ['Nâng vỏ', 'Nâng hàng', 'Lưu bãi nâng'] },
  { group: 'INVOICED_DROP', names: ['Hạ vỏ', 'Hạ hàng', 'Lưu vỏ', 'Lưu bãi hạ'] },
  { group: 'INVOICED_OTHER', names: ['Hạ tầng công nghệ', 'Gia hạn', 'Vệ sinh', 'Soi chiếu', 'Kiểm hóa', 'Bốc xếp', 'Công nhân', 'Cơ sở hạ tầng', 'Lưu kho'] },
  { group: 'OPS_REGULAR', names: ['Làm hàng luồng xanh', 'Làm hàng luồng vàng', 'Làm hàng luồng đỏ', 'Chọn vỏ', 'Chi hải quan'] },
  { group: 'OPS_INCIDENTAL', names: ['Sửa tờ khai', 'Vận chuyển phát sinh', 'Chi công nhân', 'Ngoài giờ', 'Nợ phơi', 'Xe nâng', 'Kẹp chì hải quan', 'Bóc tem nguy hiểm'] },
];
export const expenseVndSchema = z.number().finite().int().min(0).max(999_999_999_999);
/**
 * Card 20260928_181 — a SIGNED expense amount. The PM rule lets an expense row
 * carry a negative number, and such a row is then excluded from every total
 * (see `sumExcludingNegative`). The constraints stay as tight as the unsigned
 * schema: integer VND inside the money ceiling, with 0 rejected — 0 is an empty
 * row, not a signed row. Use this ONLY for the amount of an expense line
 * (trip expense buy amount, Ops expense amount, driver incidental amount);
 * revenue, deposits, advances and voucher/treasury amounts keep `expenseVndSchema`.
 */
export const signedExpenseVndSchema = z.number().finite().int()
  .min(-999_999_999_999).max(999_999_999_999)
  .refine(value => value !== 0, 'Số tiền không được bằng 0.');
export const expenseDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, 'Ngày không hợp lệ.');
export const expenseSourceRefSchema = z.object({ sourceKind: z.enum(EXPENSE_SOURCE_KINDS), sourceId: z.number().int().positive(), expectedVersion: z.number().int().positive() }).strict();
export type ExpenseSourceRef = z.infer<typeof expenseSourceRefSchema>;
export const expenseInputFields = {
  costGroup: z.enum(EXPENSE_COST_GROUPS).optional(), feeName: z.string().trim().min(1).max(200).optional(),
  invoiceNumber: z.string().trim().max(100).nullable().optional(), invoiceDate: expenseDateSchema.nullable().optional(),
  // CR12-04 (SIL-1465) — the Phiếu-thu declaration: is_receipt marks a cash
  // cost backed by a paper phiếu thu; receipt_number holds that paper's số
  // while invoice_number stays empty until the receipt-tracking conversion.
  // Declared here so the .strict() create/update entry schemas accept the
  // fields instead of 400-ing the FE payload.
  isReceipt: z.boolean().optional(),
  receiptNumber: z.string().trim().max(100).nullable().optional(),
  recoveryNote: z.string().trim().max(1000).nullable().optional(),
};
export const expenseAccountingUpdateSchema = z.object({
  expectedVersion: z.number().int().positive(), reason: z.string().trim().min(1).max(1000),
  ...expenseInputFields, amount: signedExpenseVndSchema.optional(), customerChargeAmount: expenseVndSchema.optional(),
  expenseDate: expenseDateSchema.optional(), note: z.string().max(2000).nullable().optional(),
  payerKind: z.enum(['USER', 'COMPANY', 'SUPPLIER']).optional(), payerUserId: z.number().int().positive().nullable().optional(),
  photoStorageKeys: z.array(z.string().min(1).max(500)).max(20).optional(),
  tripId: z.number().int().positive().optional(),
  driverCostType: z.nativeEnum(DriverIncidentalCostType).optional(),
}).strict();
export type ExpenseAccountingUpdate = z.infer<typeof expenseAccountingUpdateSchema>;
export const expenseConfirmSchema = z.object({ entries: z.array(expenseSourceRefSchema).min(1).max(200) }).strict();
export const expenseVoucherSchema = z.object({
  direction: z.enum(['IN', 'OUT']), treasuryAccountId: z.number().int().positive(), valueDate: expenseDateSchema,
  physicalReference: z.string().trim().min(1).max(160), note: z.string().trim().max(2000).optional(),
  entries: z.array(expenseSourceRefSchema.extend({ amount: expenseVndSchema.refine(v => v > 0) })).min(1).max(200),
}).strict();
export type ExpenseVoucherInput = z.infer<typeof expenseVoucherSchema>;
export const expenseReconciliationSchema = z.object({
  opsUserId: z.number().int().positive(), from: expenseDateSchema, to: expenseDateSchema,
  entries: z.array(expenseSourceRefSchema).min(1).max(200),
  advances: z.array(z.object({ advanceRequestId: z.number().int().positive(), amount: expenseVndSchema.refine(v => v > 0) }).strict()).max(200),
  note: z.string().max(2000).optional(),
}).strict().refine(v => v.from <= v.to, 'Khoảng ngày không hợp lệ.');
export type ExpenseReconciliationInput = z.infer<typeof expenseReconciliationSchema>;
export const expenseListQuerySchema = z.object({
  sourceKind: z.enum(EXPENSE_SOURCE_KINDS).optional(), from: expenseDateSchema.optional(), to: expenseDateSchema.optional(),
  shipmentId: z.coerce.number().int().positive().optional(), payerId: z.coerce.number().int().positive().optional(),
  truckId: z.coerce.number().int().positive().optional(), accountantId: z.coerce.number().int().nonnegative().optional(),
  confirmed: z.enum(['true', 'false']).optional(), search: z.string().max(200).optional(),
  groupByVehicle: z.enum(['true', 'false']).optional(), page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
}).strict();
export type ExpenseListQuery = z.infer<typeof expenseListQuerySchema>;
export interface ExpenseAccountingEntry {
  id: number; sourceKind: ExpenseSourceKind; sourceId: number; version: number;
  shipmentId: number; shipmentContainerId: number | null; tripId: number | null; truckId: number | null;
  customerId: number; shipmentCode: string; tripCode: string | null; truckPlate: string | null; customerName: string;
  containerNumber: string | null; costGroup: ExpenseCostGroup | null; expenseTypeCode: string; feeName: string;
  amount: number; customerChargeAmount: number | null; invoiceNumber: string | null; invoiceDate: string | null;
  /** CR12-04 (SIL-1465) — the Phiếu-thu declaration of the source row. */
  isReceipt: boolean; receiptNumber: string | null;
  expenseDate: string; payerKind: 'USER' | 'COMPANY' | 'SUPPLIER' | null; payerUserId: number | null;
  payerName: string | null; recordedById: number | null; confirmedById: number | null; confirmedAt: string | null;
  /** Card 20260928_168 AC1 — who approved, resolved for display. The write path
   *  stores only `confirmedById`; a reader that has the name fills it. Null when
   *  the row is unapproved, so a UI must not read it as "approved by nobody". */
  confirmedByName: string | null;
  note: string | null; recoveryNote: string | null; photoStorageKeys: string[];
  receivedAmount: number | null; paidAmount: number | null; outstandingReceivable: number | null; outstandingPayable: number | null;
  payableEntityType: 'FORWARDER' | 'DRIVER' | 'VENDOR' | 'CARRIER' | null; payableEntityId: number | null;
  linkedTripExpenseId: number | null; accountantId: number | null; status: 'RECORDED' | 'VOIDED';
  evidenceMissing: boolean; locked: boolean; reconciliationId: number | null;
  driverName: string | null; routeName: string | null; carrierName: string | null; carrierCode: string | null;
  operationalNotes: string | null; customerNotes: string | null; driverNotes: string | null;
  allocatedAdvanceAmount: number | null; financialMetadataComplete: boolean; canViewPayments: boolean; isLegacy: boolean;
}
export interface ExpenseAccountingList {
  items: ExpenseAccountingEntry[]; total: number; page: number; limit: number;
  totals: { amount: number; customerChargeAmount: number | null; receivedAmount: number | null; paidAmount: number | null; outstandingReceivable: number | null; outstandingPayable: number | null };
  unknownReceivableCount: number; unknownPayableCount: number; canViewPayments: boolean;
}
export interface ExpenseVoucher {
  reversal?: { valueDate: string; physicalReference: string; amount: number; reason: string | null; reversedById: number | null } | null;
  counterpartyName?: string | null; treasuryAccountName?: string | null;
  unappliedAmount?: number; paymentReceiptId?: number | null;
  id: number; code: string; direction: 'IN' | 'OUT'; treasuryAccountId: number; valueDate: string;
  physicalReference: string; amount: number; version: number; status: 'RECORDED' | 'REVERSED';
  counterpartyType: string; counterpartyId: number; createdById: number; createdAt: string; note: string | null;
  entries: Array<ExpenseSourceRef & { amount: number }>;
}
export interface ExpenseReconciliation {
  voidedAt?: string | null;
  id: number; code: string; opsUserId: number; from: string; to: string; amount: number; advanceAmount: number;
  initialDifference: number; paidAmount: number; refundedAmount: number; remainingDifference: number;
  // Card 20261005 — "đã hoàn ứng xong" là một sự kiện nghiệp vụ do kế toán xác
  // nhận, không phải hệ quả của số 0 (nếu suy ra từ số thì sẽ tự ghi khi render).
  refundSettledAt: string | null; refundSettledByName: string | null;
  entries: ExpenseSourceRef[]; createdAt: string; note: string | null;
  advances?: Array<{ advanceRequestId: number; amount: number; reason: string | null }>;
}
export interface TruckAccountantAssignment {
  truckId: number; truckPlate: string; accountantId: number | null; accountantName: string | null;
  version: number; assignedAt: string | null;
}

export interface ExpenseWorkRow {
  // shipmentCode carries a BUSINESS key (Số Booking/Bill) since the id-leak
  // purge — id-derived codes are banned from display text. null = neither
  // present → the UI renders '—'.
  id: string; tripId: number | null; shipmentId: number; shipmentCode: string | null;
  scheduledAt: string | null; customerName: string; routeName: string | null;
  factoryName: string | null;
  roadBreakdown: { roadAllowance: number | null; shiftAllowance: number | null; toll: number | null; extra: number | null; tollBasis: 'ACTUAL' | 'ESTIMATED' | 'UNKNOWN'; sharedWithTripId: number | null };
  containerNumber: string | null; containerType: string | null; classification: string | null;
  liftLocation: string | null; dropLocation: string | null; carrierName: string | null;
  vehiclePlate: string | null; driverName: string | null; operationalNotes: string | null; driverNotes: string | null;
  receivable: number | null; payable: number | null; road: number | null; entries: ExpenseAccountingEntry[];
}
export interface ExpenseWorkList {
  items: ExpenseWorkRow[]; total: number; page: number; limit: number;
  totals: { receivable: number | null; payable: number | null; road: number | null };
}
/** SIL-779 — bảng đối soát chi phí tập trung (/accounting/hoan-ung). The
 *  progress vocabulary and confirmRef contract are the ops-review law (card
 *  20260921_10): the tick action rides the EXISTING batch confirm, never a
 *  forked confirmation path. */
export const EXPENSE_REVIEW_PROGRESS = ['CHUA_XAC_NHAN', 'DA_XAC_NHAN', 'DA_LAP_PHIEU'] as const;
export type ExpenseReviewProgress = typeof EXPENSE_REVIEW_PROGRESS[number];
export interface CostReviewRow extends ExpenseAccountingEntry {
  progress: ExpenseReviewProgress;
  confirmRef: ExpenseSourceRef;
  /** Số dòng trong cửa sổ bảng đang mở trùng cụm (cùng lô + tên phí + số
   *  tiền). > 1 = dấu hiệu trùng lặp cho kế toán rà soát. */
  duplicateCount: number;
  /** 18/11 ticket 3.3 — cột hiển thị do cost-review service bổ sung (không
   *  nằm trong phép chiếu sổ sách): nhà máy của lô, số tờ khai (thuộc tính
   *  per-container — card 261013200312), số phiếu quyết toán
   *  (expense_reconciliations.code) khi dòng đã lập phiếu, và cờ phí không
   *  hóa đơn theo danh mục loại phí (requires_invoice = false). */
  factoryName: string | null;
  declarationNumber: string | null;
  reconciliationCode: string | null;
  noInvoice: boolean;
}
export interface CostReviewTotals {
  unconfirmedAmount: number; confirmedAmount: number;
  unconfirmedCount: number; duplicateRows: number;
}
export interface CostReviewList {
  items: CostReviewRow[];
  /** The loader's FULL filtered-set total — it still counts the INVOICE rows
   *  the service drops from `items`. Pagination may not assume total equals
   *  the review table's row universe. */
  total: number; page: number; limit: number;
  totals: CostReviewTotals;
}
export const expenseAccountingCreateSchema = z.object({
  // Card 20261005 — a shipment-level expense needs NO trip: lô hàng chưa có
  // chuyến vận chuyển vẫn phải khai được chi phí. `shipmentId` is the anchor;
  // `tripId` is optional context (null = phí chung của lô, không thuộc chuyến).
  tripId: z.number().int().positive().nullable(),
  shipmentId: z.number().int().positive(), expenseTypeCode: z.string().trim().min(1).max(50),
  // Card 20260928_197 — the expense amount is SIGNED (card 20260928_181's
  // `signedExpenseVndSchema`); every total that reads it drops negative rows
  // via `sumExcludingNegative`. `customerChargeAmount` is the receivable side
  // and stays unsigned — money owed by a customer is never negative.
  amount: signedExpenseVndSchema, customerChargeAmount: expenseVndSchema,
  expenseDate: expenseDateSchema, costGroup: z.enum(EXPENSE_COST_GROUPS), feeName: z.string().trim().min(1).max(200),
  invoiceNumber: z.string().trim().max(100).nullable().optional(), invoiceDate: expenseDateSchema.nullable().optional(),
  // CR12-04 (SIL-1465) — Phiếu-thu declaration on the create lane (the
  // update lane carries the pair through expenseInputFields above).
  isReceipt: z.boolean().optional(),
  receiptNumber: z.string().trim().max(100).nullable().optional(),
  payerKind: z.enum(['COMPANY', 'USER', 'SUPPLIER']), payerUserId: z.number().int().positive().nullable().optional(),
  supplierId: z.number().int().positive().nullable().optional(), note: z.string().max(2000).optional(), recoveryNote: z.string().max(1000).optional(),
  driverCostType: z.nativeEnum(DriverIncidentalCostType).optional(),
}).strict();
export type ExpenseAccountingCreate = z.infer<typeof expenseAccountingCreateSchema>;
/** Card 20261005 — nhập nhiều khoản chi liên tục, ghi all-or-nothing trong 1 tx. */
export const expenseAccountingCreateBatchSchema = z.object({
  items: z.array(expenseAccountingCreateSchema).min(1).max(50),
}).strict();
export type ExpenseAccountingCreateBatch = z.infer<typeof expenseAccountingCreateBatchSchema>;
