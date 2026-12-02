/**
 * Driver fulfillment write path (split from driver.service, 2026-09-01 — LOC
 * budget): milestone recording on owned fulfillments, start side-effects,
 * incidental costs, and the "HOÀN THÀNH CHUYẾN" full-close. Shared
 * progress-event/milestone helpers live in trip-pod.service; the read models
 * and trip-level progress stay in driver.service, which re-exports this
 * module's public surface for import compatibility.
 */
import { config } from '../config';
import { db, type Executor } from '../db';
import * as s from '../db/schema';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import {
  DRIVER_FULFILLMENT_PROGRESS_SEQUENCE,
  NO_INVOICE_EVIDENCE_TYPE_LABELS,
  RECEIPT_EVIDENCE_EXPENSE_TYPE_CODES,
  TRIP_POD_FILE_LABELS,
  driverLotCostRequiresReceipt,
  DriverProgressEventType,
  DriverIncidentalCostType,
  Role,
  TripStatus,
  type DriverIncidentalCostInput,
  type ExpenseCostGroup,
} from '@tingting/shared';
import { upsertExpenseAccountingSource, receivableForDerivedCharge, lockExpenseSource, assertExpenseSourceMutable } from './expense-accounting-source.service';
import { ApiError } from '../errors';
import { runIdempotent, IDEMPOTENCY_ENDPOINTS } from './idempotency.service';
import { assertTripShipmentAccountingUnlocked } from './shipment-accounting-lock.service';
import { lockTripFinancialAuthority } from './trip-financial-authority-lock.service';
import type { Tx } from './trip-shared';
import { transitionTripStatus } from './trip-status-machine.service';
import { syncAttendanceAfterStatusChange, toBusinessDateString } from './trip-attendance-sync.service';
import { KET_HOP_SEQUENCE_BLOCK_MESSAGE, ketHopSequenceGateVerdict } from './trip-pair-rules.service';
import { syncTripWorkDays } from './attendance.service';
import { invalidateReportCaches } from '../lib/report-cache';
import { createCustomerVisibleEvent } from './shipment-coordination.service';
import {
  assertTripOwnedByDriver,
  buildDriverFulfillmentSequenceError,
  getDriverCompletionEvidenceStatus,
  getMissingRequiredPodTypesForCompletion,
  insertDriverProgressEventTx,
  isDriverFulfillmentMilestone,
  listOrderedMilestoneTypesTx,
  loadDriverProgressEventTx,
  loadOwnedFulfillmentTrip,
  nextDriverFulfillmentMilestone,
  type DriverCompletionEvidenceStatus,
  type DriverProgressEvent,
} from './trip-pod.service';
import { assertOrderAcceptDirection } from './delivery-stage';
import { getEpodConfig } from './epod-config.service';

/**
 * Kết hợp sequencing gate (LoHangKepKetHop §3.3 / TC-GHEP-010): Lệnh 2 of an
 * ACTIVE KET_HOP pair must not start until Lệnh 1 has finished returning the
 * cargo — "finished" means the first trip is COMPLETED or its completion
 * evidence is already submitted (the board's same readiness signal). KEP
 * pairs run simultaneously, so they never gate. Lệnh 1 (order 1) and unpaired
 * trips pass straight through.
 */
async function assertKetHopSequencingAllowedTx(tx: Tx, tripId: number): Promise<void> {
  const [row] = await tx.select({
    pairId: s.trips.activeTripPairId,
    pairOrder: s.trips.activeTripPairOrder,
  }).from(s.trips).where(eq(s.trips.id, tripId)).limit(1);
  if (!row?.pairId || row.pairOrder !== 2) return;

  const [pair] = await tx.select({
    status: s.tripPairs.status,
    pairKind: s.tripPairs.pairKind,
    firstTripId: s.tripPairs.firstTripId,
  }).from(s.tripPairs).where(eq(s.tripPairs.id, row.pairId)).limit(1);
  if (!pair || pair.status !== 'ACTIVE' || pair.pairKind !== 'KET_HOP') return;

  const [first] = await tx.select({ status: s.trips.status })
    .from(s.trips).where(eq(s.trips.id, pair.firstTripId)).limit(1);
  const firstDone = first?.status === TripStatus.COMPLETED
    || (await getDriverCompletionEvidenceStatus(pair.firstTripId, tx)).ready;
  // SIL-638 TC8 — the law itself is unit-pinned as ketHopSequenceGateVerdict
  // (trip-pair-rules.service); the load here only assembles its facts.
  const verdict = ketHopSequenceGateVerdict({
    pairStatus: pair.status,
    pairKind: pair.pairKind,
    pairOrder: 2,
    hasFirstTrip: true,
    firstTripStatus: first?.status ?? null,
    firstEvidenceReady: firstDone,
  });
  if (verdict === 'block') {
    throw new ApiError(409, KET_HOP_SEQUENCE_BLOCK_MESSAGE);
  }
}

/**
 * Shared milestone-event recorder (tx-scoped): inserts the progress event,
 * publishes the customer-visible milestone event, and — for DELIVERED —
 * writes the deliveryAttempts audit row. Used by both the driver's explicit
 * progress route and the completion auto-record loop below.
 */
async function recordMilestoneEventTx(
  tx: Tx,
  ownedTrip: Awaited<ReturnType<typeof loadOwnedFulfillmentTrip>>,
  driverId: number,
  eventType: DriverProgressEventType,
  occurredAtIso: string,
  actorUserId: number,
  evidence: { note?: string; inferredFromCompletion?: boolean } = {},
): Promise<DriverProgressEvent> {
  const event = await insertDriverProgressEventTx(tx, ownedTrip.tripId, driverId, {
    eventType, occurredAt: occurredAtIso, note: evidence.note,
  }, actorUserId);
  const publication = customerPublicationForDriverEvent(eventType, event.occurredAt, evidence.inferredFromCompletion);
  if (publication) {
    const customerEvent = await createCustomerVisibleEvent({
      shipmentId: ownedTrip.shipmentId,
      eventKey: `driver-progress:${event.id}:${eventType}`,
      eventType: 'MILESTONE',
      title: publication.title,
      message: publication.message,
      occurredAt: event.occurredAt,
      createdBy: actorUserId,
    }, undefined, tx);
    // Ad-hoc shipments produce no customer-visible event (skipped upstream),
    // so the delivery attempt records only what exists.
    if (eventType === DriverProgressEventType.DELIVERED) {
      const [scope] = await tx.select({
        shipmentContainerId: s.shipmentFulfillments.shipmentContainerId,
      }).from(s.shipmentFulfillments).where(eq(s.shipmentFulfillments.id, ownedTrip.fulfillmentId)).limit(1);
      await tx.insert(s.deliveryAttempts).values({
        shipmentId: ownedTrip.shipmentId,
        fulfillmentId: ownedTrip.fulfillmentId,
        tripId: ownedTrip.tripId,
        shipmentContainerId: scope?.shipmentContainerId ?? null,
        driverProgressEventId: event.id,
        customerVisibleEventId: customerEvent?.id ?? null,
        result: 'DELIVERED',
        occurredAt: event.occurredAt,
        recordedBy: actorUserId,
      });
    }
  }
  return event;
}

/**
 * SIL-1053 (r28d) — a closed or accounting-locked trip records no further
 * milestones. The refusal fires BEFORE the sequence check (a closed trip must
 * never get the misleading "sai trình tự" 409) and before the idempotency
 * layer (a refused press records nothing).
 */
async function assertFulfillmentAcceptsProgress(
  executor: Executor,
  tripId: number,
  tripStatus: typeof s.trips.$inferSelect.status,
): Promise<void> {
  if (tripStatus === TripStatus.COMPLETED) {
    throw new ApiError(409, 'Chuyến đã hoàn thành — không thể ghi mốc tiến độ.');
  }
  await assertTripShipmentAccountingUnlocked(executor, tripId);
}

export async function recordDriverFulfillmentProgress(args: {
  fulfillmentId: number;
  driverId: number;
  input: {
    eventType: DriverProgressEventType;
    occurredAt: string;
    note?: string;
    expectedVersion?: number;
  };
  recordedBy: number;
  idempotencyKey: string | undefined;
}): Promise<{ event: DriverProgressEvent; replayed: boolean }> {
  const eventType = args.input.eventType;
  if (!isDriverFulfillmentMilestone(eventType)) {
    throw new ApiError(400, 'Mốc thực hiện không hợp lệ.');
  }

  // SIL-817 (QA trip 539, 409 ×2 'Khóa giao dịch này thuộc về người thực hiện
  // khác' on key driver:task:702:milestone:order_received:version:2): the
  // milestone key is DETERMINISTIC per fulfillment+milestone+version and
  // shared by every actor, and runIdempotent's actor-mismatch guard fires
  // before any ownership check — a press from a driver who does not own the
  // fulfillment surfaced the idempotency 409 instead of the ownership error.
  // Cheap pre-check outside the idempotent tx: a non-owner never reaches the
  // key layer (and cannot poison a replay for the real owner). The in-tx
  // forUpdate re-check below stays the authoritative gate. SIL-1053: a
  // closed/locked trip refuses here with its own 409 as well.
  const preflight = await loadOwnedFulfillmentTrip(db, args.fulfillmentId, args.driverId, {
    canceledConflict: 'Chuyến đi đã hủy — không thể thực hiện thao tác này.',
  });
  await assertFulfillmentAcceptsProgress(db, preflight.tripId, preflight.tripStatus);

  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.DRIVER_PROGRESS,
    idempotencyKey: args.idempotencyKey,
    payload: {
      fulfillmentId: args.fulfillmentId,
      driverId: args.driverId,
      eventType: args.input.eventType,
      occurredAt: args.input.occurredAt,
      note: args.input.note ?? null,
      expectedVersion: args.input.expectedVersion ?? null,
    },
    createdBy: args.recordedBy,
    entityType: 'driver_progress_event',
    create: async (tx) => {
      // Shipment is the aggregate lock root. Acquire it before the trip so
      // driver acknowledgement follows the same lock order as dispatch/POD
      // review and cannot deadlock against those workflows.
      const [shipmentLock] = await tx.select({ id: s.shipments.id, tradeDirection: s.shipments.tradeDirection })
        .from(s.shipmentFulfillments)
        .innerJoin(s.shipments, eq(s.shipments.id, s.shipmentFulfillments.shipmentId))
        .where(eq(s.shipmentFulfillments.id, args.fulfillmentId))
        .for('update');
      const ownedTrip = await loadOwnedFulfillmentTrip(tx, args.fulfillmentId, args.driverId, { forUpdate: true, canceledConflict: 'Chuyến đi đã hủy — không thể thực hiện thao tác này.' });
      await assertFulfillmentAcceptsProgress(tx, ownedTrip.tripId, ownedTrip.tripStatus);
      if (args.input.expectedVersion != null && ownedTrip.tripVersion !== args.input.expectedVersion) {
        throw new ApiError(409, 'Tác vụ đã thay đổi. Vui lòng tải lại.');
      }
      const recorded = await listOrderedMilestoneTypesTx(tx, ownedTrip.tripId);
      const next = nextDriverFulfillmentMilestone(recorded);
      if (next == null || eventType !== next) {
        throw new ApiError(409, buildDriverFulfillmentSequenceError(recorded, eventType));
      }
      // SIL-1319: the card's SIL-1346 gate, enforced at the accept WRITE —
      // a deep-linking client cannot RECEIVE a directionless order around the
      // disabled CTA. Only the accept TRANSITION is gated: a RUNNING trip's
      // late ORDER_RECEIVED is bookkeeping and must never strand the flow.
      // Same wording the driver already sees on the card.
      if (eventType === DriverProgressEventType.ORDER_RECEIVED && ownedTrip.tripStatus === TripStatus.CREATED) {
        assertOrderAcceptDirection(shipmentLock?.tradeDirection ?? null);
      }
      if (
        config.driverOpsPaperOrderGateEnabled
        && eventType === DriverProgressEventType.ORDER_RECEIVED
        && (!ownedTrip.paperOrderCollectedAt || !ownedTrip.paperOrderCollectedBy)
      ) {
        throw new ApiError(409, 'Ops chưa xác nhận giao lệnh gốc cho chuyến này.');
      }
      await assertKetHopSequencingAllowedTx(tx, ownedTrip.tripId);
      const event = await recordMilestoneEventTx(tx, ownedTrip, args.driverId, eventType, args.input.occurredAt, args.recordedBy, { note: args.input.note });
      if (eventType === DriverProgressEventType.ORDER_RECEIVED && ownedTrip.tripStatus === TripStatus.CREATED) {
        await transitionTripStatus(
          ownedTrip.tripId,
          TripStatus.IN_TRANSIT,
          args.recordedBy,
          Role.DRIVER,
          false,
          false,
          {
            expectedVersion: ownedTrip.tripVersion,
            transaction: tx,
            // Ownership was verified and locked above. Receiving the assigned
            // order is the driver's explicit start action for this fulfillment.
            driverOwnedFulfillmentStart: {
              driverId: args.driverId,
              fulfillmentId: args.fulfillmentId,
            },
          },
        );
        const { recomputeShipmentCompletion } = await import('./shipment.service.js');
        await recomputeShipmentCompletion(ownedTrip.shipmentId, { changedBy: args.recordedBy }, tx);
      }
      return event;
    },
    load: async (id, tx) => loadDriverProgressEventTx(tx, id),
  });
  return { event: result, replayed };
}

function customerPublicationForDriverEvent(eventType: DriverProgressEventType, occurredAt: Date, inferredFromCompletion = false): { title: string; message: string } | null {
  // This is a deliberately closed allowlist. It must never interpolate notes,
  // evidence references, expense details, incident text, or internal IDs.
  const occurred = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' }).format(occurredAt);
  if (inferredFromCompletion) {
    const titles: Partial<Record<DriverProgressEventType, string>> = {
      [DriverProgressEventType.PICKED_UP]: 'Nhận hàng — suy ra từ hoàn thành chuyến',
      [DriverProgressEventType.LOADING_OR_RETURNING]: 'Thực hiện chặng — suy ra từ hoàn thành chuyến',
      [DriverProgressEventType.DELIVERED]: 'Giao hàng — suy ra từ hoàn thành chuyến',
    };
    const title = titles[eventType];
    return title ? { title, message: `Mốc được suy ra từ việc tài xế hoàn thành chuyến lúc ${occurred}. Đây là thời điểm ghi nhận, không phải thời điểm quan sát thực tế.${eventType === DriverProgressEventType.DELIVERED ? ' Đây chưa phải xác nhận chấp nhận giao hàng cuối cùng.' : ''}` } : null;
  }
  if (eventType === DriverProgressEventType.PICKED_UP) return { title: 'Đã nhận hàng để vận chuyển', message: `Tài xế đã báo nhận hàng lúc ${occurred}.` };
  if (eventType === DriverProgressEventType.LOADING_OR_RETURNING) return { title: 'Đang thực hiện chặng vận chuyển', message: `Tài xế đã báo đang thực hiện chặng vận chuyển lúc ${occurred}.` };
  if (eventType === DriverProgressEventType.DELIVERED) return { title: 'Tài xế báo đã giao hàng', message: `Tài xế đã báo giao hàng lúc ${occurred}. Đây chưa phải xác nhận chấp nhận giao hàng cuối cùng.` };
  return null;
}

export async function syncDriverFulfillmentStartSideEffects(
  args: {
    fulfillmentId: number;
    driverId: number;
    recordedBy: number;
  },
  invalidateReports: () => Promise<void> = () => invalidateReportCaches('tripStart'),
): Promise<void> {
    const [startedTrip] = await db.select({
      id: s.trips.id,
      driverId: s.trips.driverId,
      departureDate: s.trips.departureDate,
      status: s.trips.status,
    }).from(s.trips)
      .where(and(
        eq(s.trips.fulfillmentId, args.fulfillmentId),
        eq(s.trips.driverId, args.driverId),
        isNull(s.trips.deletedAt),
      ))
      .limit(1);
    if (!startedTrip || startedTrip.status !== TripStatus.IN_TRANSIT) return;
    await syncAttendanceAfterStatusChange(
      startedTrip.id,
      TripStatus.IN_TRANSIT,
      startedTrip.driverId,
      startedTrip.departureDate,
      null,
      args.recordedBy,
    );
    await invalidateReports();
}

export async function listDriverFulfillmentProgress(
  fulfillmentId: number,
  driverId: number,
): Promise<DriverProgressEvent[]> {
  const ownedTrip = await loadOwnedFulfillmentTrip(db, fulfillmentId, driverId, { includeCanceled: true });
  const rows = await db.select().from(s.driverProgressEvents)
    .where(and(
      eq(s.driverProgressEvents.tripId, ownedTrip.tripId),
      inArray(s.driverProgressEvents.eventType, [...DRIVER_FULFILLMENT_PROGRESS_SEQUENCE]),
    ))
    .orderBy(asc(s.driverProgressEvents.occurredAt), asc(s.driverProgressEvents.id));
  return rows as DriverProgressEvent[];
}

// ─── M8.4 slice 3: driver incidental costs ───────────────────────────────────
//
// Native driver claims feed accounting reconciliation. Explicit manual retries
// use the same command key; completed trips accept documentary additions until
// the shipment accounting lock is applied.

export interface DriverIncidentalCost {
  id: number;
  tripId: number;
  driverId: number;
  costType: DriverIncidentalCostType;
  amount: string;
  occurredAt: string;
  note: string | null;
  receiptStorageKey: string | null;
  /** SIL-1465 — the receipt lane's paper numbers and the converted invoice
   *  pair the read paths emit (listIncidentalCosts / create map them through;
   *  /my-trips renders "HĐ <số>" from invoiceNumber after [Đổi sang Hóa đơn]). */
  receiptNumber: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  recordedBy: number | null;
  createdAt: Date;
}

export async function assertTripAcceptsIncidentalCostTx(tx: Tx, tripId: number): Promise<void> {
  await assertTripShipmentAccountingUnlocked(tx, tripId);
  const [trip] = await tx.select({ status: s.trips.status })
    .from(s.trips).where(eq(s.trips.id, tripId)).limit(1);
  // O2C: costs stay editable after COMPLETED (no hard-freeze). Only CANCELED
  // trips reject new incidental costs. A cost on a completed trip flips
  // ar_snapshot_dirty via the caller.
  if (trip?.status === 'CANCELED') {
    throw new ApiError(409, 'Không thể thêm chi phí cho chuyến đã hủy');
  }
}

/** SIL-1132 — the write-path bucket fallback, extracted so the create write
 *  and the saved-row evidence-kind declaration resolve a legacy NULL
 *  `cost_group` identically (TOLL/PARKING/PER_DIEM are road money, everything
 *  else is a lot cost — the same reading the frontend `tableGroupOf` uses). */
export function driverCostFallbackGroup(
  costGroup: ExpenseCostGroup | null | undefined,
  costType: DriverIncidentalCostType,
): ExpenseCostGroup {
  return costGroup ?? (['TOLL', 'PARKING', 'PER_DIEM'].includes(costType) ? 'DRIVER_ROAD' : 'DRIVER_SHIPMENT');
}

/** SIL-769 scope — the "Phiếu thu" photo law as PURE logic so the create write
 *  and the SIL-1132 kind declaration cannot drift: a LOT row answers to the
 *  three-fee set above (the driver's default Phiếu-thu tick must never block a
 *  non-mandatory fee), so this guards only a ROAD-bucket row claiming a
 *  receipt kind — a cash road spend without its paper stays a refusal, whatever
 *  caller sent it. Returns the refusal message, or null when the declaration
 *  stands. */
export function receiptKindPhotoRefusal(input: {
  evidenceKind?: 'INVOICE' | 'RECEIPT' | null;
  receiptStorageKey?: string | null;
  costGroup: string | null;
}): string | null {
  return input.evidenceKind === 'RECEIPT' && !input.receiptStorageKey && input.costGroup === 'DRIVER_ROAD'
    ? 'Chọn Phiếu thu thì phải chụp biên lai trước khi lưu.'
    : null;
}

/** SIL-1132 — the saved-row kind declaration's refusable states, PURE so the
 *  unit tests pin one rule: system-recorded rows stay locked for the driver
 *  (card 20261005 — "Khoản này do hệ thống tự ghi nhận."; the LIFT_DROP_ZONE
 *  norm rows keep their legitimate path via feeNormCode), and the Phiếu-thu
 *  photo law above applies on the row's EFFECTIVE bucket (legacy rows fall
 *  back like the write path). Returns the refusal message, or null. */
export function evidenceKindDeclarationRefusal(row: {
  costType: DriverIncidentalCostType;
  costGroup?: ExpenseCostGroup | null;
  feeNormCode?: string | null;
  receiptStorageKey?: string | null;
}, evidenceKind: 'INVOICE' | 'RECEIPT'): string | null {
  if (row.costType === DriverIncidentalCostType.ROAD_ALLOWANCE
    || (row.costType === DriverIncidentalCostType.LIFT_DROP_ZONE && !row.feeNormCode)) {
    return 'Khoản này do hệ thống tự ghi nhận.';
  }
  return receiptKindPhotoRefusal({
    evidenceKind,
    receiptStorageKey: row.receiptStorageKey,
    costGroup: driverCostFallbackGroup(row.costGroup, row.costType),
  });
}

export async function insertDriverIncidentalCostTx(
  tx: Tx,
  tripId: number,
  driverId: number,
  input: DriverIncidentalCostInput & { expenseTypeCode?: string | null; feeNormCode?: string | null },
  recordedBy: number,
): Promise<DriverIncidentalCost> {
  // Card 20261005 — các dòng hệ thống tự ghi nhận lái xe không được tự tạo:
  // "Tiền đường" (ROAD_ALLOWANCE) được chụp từ bảng giá `road_allowances` vào
  // `trips.total_road_allowance` lúc tạo chuyến (trip-create.service /
  // trip-figure-updates.service), nên một dòng do tay lái gửi lên là trùng với
  // số hệ thống đã ghi.
  // Riêng LIFT_DROP_ZONE chỉ chặn khi KHÔNG kèm mã định mức: định mức
  // LIFT_DROP_ALLOWANCE ("Phụ cấp nâng/hạ Lạch Huyện, TIL, Hateco") bị ép
  // costType = LIFT_DROP_ZONE ngay dưới (nhánh `normClass`), nên chặn vô điều
  // kiện sẽ làm hỏng định mức hợp lệ đó — request mang feeNormCode được đi qua.
  // Kế toán vẫn sửa/ghi các dòng này qua createAccountingExpense; đường đó không
  // đi qua hàm này. Luật đặt ở đây (viết chung của cả lô đơn lẫn /batch) để một
  // rule set duy nhất cai quản mọi đường ghi chi phí lái xe.
  if (input.costType === DriverIncidentalCostType.ROAD_ALLOWANCE
    || (input.costType === DriverIncidentalCostType.LIFT_DROP_ZONE && !input.feeNormCode)) {
    throw new ApiError(400, 'Khoản này do hệ thống tự ghi nhận.');
  }
  const group = driverCostFallbackGroup(input.costGroup, input.costType);
  if (!['DRIVER_SHIPMENT', 'DRIVER_ROAD'].includes(group)) throw new ApiError(400, 'Nhóm chi phí lái xe không hợp lệ.');
  // SIL-1042 (K5.49) — the driver's own write path requires a POSITIVE amount:
  // a negative line is reconciliation-layer money (kế toán's bút toán điều
  // chỉnh), never a driver entry. The guard lives HERE (the shared write of
  // the single create and the batch) so one rule set governs every driver
  // cost path; the accounting-side adjustments keep their signed entries.
  if (input.amount < 0) {
    throw new ApiError(400, 'Số tiền phải là số dương — khoản hoàn lại (số âm) do kế toán ghi ở tầng đối soát, không phải ở màn nhập này.');
  }
  // Card 20260928_197 — the amount is signed (a correction), so the receivable
  // derived from it is clamped at 0 rather than following it negative. See
  // `receivableForDerivedCharge` for why the two sides differ.
  const customerChargeAmount = group === 'DRIVER_SHIPMENT' && input.invoiceNumber?.trim()
    ? receivableForDerivedCharge(input.amount) : 0;
  // Classification source is exclusive: a fee norm (road bucket) and a lot-cost
  // catalog ref can never both drive one entry.
  if (input.feeNormCode && input.expenseTypeCode) {
    throw new ApiError(400, 'Chỉ chọn một nguồn phân loại: định mức hoặc loại phí trong danh mục.');
  }
  // Card 20260921_6: when the entry carries a catalog ref, invoiced-vs-no-invoice
  // is DATA (requiresInvoice) — the classification still drives the
  // charge-the-customer side. Card 141026230700 removed the TYPED invoice pair
  // from the driver surface ("bỏ số hóa đơn và ngày hóa đơn"): the biên lai
  // photo is the paper and kế toán reads numbers off it at phơi phiếu, so the
  // driver path no longer demands an invoice number. Legacy callers (offline
  // queue) that still send one keep it stored.
  const [catalogType] = input.expenseTypeCode
    ? await tx.select({ name: s.forwarderExpenseTypes.name, requiresInvoice: s.forwarderExpenseTypes.requiresInvoice })
        .from(s.forwarderExpenseTypes)
        .where(and(
          eq(s.forwarderExpenseTypes.code, input.expenseTypeCode),
          eq(s.forwarderExpenseTypes.status, 'ACTIVE'),
          isNull(s.forwarderExpenseTypes.deletedAt),
        ))
        .limit(1)
    : [];
  if (input.expenseTypeCode && !catalogType) {
    throw new ApiError(400, `Loại phí "${input.expenseTypeCode}" không tồn tại hoặc đã ngừng hiệu lực — chọn lại loại phí trong danh sách.`);
  }
  const invoicedClass = catalogType?.requiresInvoice === true;
  // Card 20260928_165 — a fee whose supporting document is a hand-written
  // receipt cannot exist without that paper: the accountant files and settles
  // the phơi-phiếu row against it. Enforced HERE and not only in the driver
  // form, so the offline queue and any other caller obey one rule; the kind and
  // the code set come from the one shared map. Codes outside the map mandate no
  // paper kind.
  const requiredEvidenceType = input.expenseTypeCode
    ? RECEIPT_EVIDENCE_EXPENSE_TYPE_CODES[input.expenseTypeCode]
    : undefined;
  if (requiredEvidenceType && !input.receiptStorageKey) {
    throw new ApiError(400, `${catalogType?.name ?? input.expenseTypeCode} phải kèm ${NO_INVOICE_EVIDENCE_TYPE_LABELS[requiredEvidenceType]}.`);
  }
  // Card 20260921_7: a fee norm (định mức) pins the entry to the road bucket —
  // the norm's costType/costGroup apply and the entry never charges the customer
  // (AC1). Mutually exclusive with the lot-cost catalog ref by contract.
  // Card 182300 (chiphispec §1) SUPERSEDES AC3's "amount overridable": a norm
  // row IS a Tiền đường row (costType forced to the norm's ROAD_ALLOWANCE /
  // LIFT_DROP_ZONE below), and spec §1 says the system records that money —
  // the driver's "Thực chi" field is readonly showing the norm value, so a
  // divergent amount riding in the payload is IGNORED, never stored (see the
  // insert below). Ordinary non-norm rows keep the driver-reported actual.
  const [feeNorm] = input.feeNormCode
    ? await tx.select().from(s.driverFeeNorms)
        .where(and(
          eq(s.driverFeeNorms.code, input.feeNormCode),
          eq(s.driverFeeNorms.status, 'ACTIVE'),
        ))
        .limit(1)
    : [];
  if (input.feeNormCode && !feeNorm) {
    throw new ApiError(400, `Định mức "${input.feeNormCode}" không tồn tại hoặc đã ngừng hiệu lực.`);
  }
  const normClass = feeNorm != null;
  if (input.receiptStorageKey) {
    const [photo] = await tx.select({ id: s.tripPhotos.id }).from(s.tripPhotos).where(and(
      eq(s.tripPhotos.storageKey, input.receiptStorageKey), eq(s.tripPhotos.tripId, tripId), eq(s.tripPhotos.uploadedBy, recordedBy)));
    if (!photo) throw new ApiError(400, 'Ảnh biên lai phải do bạn tải lên cho chuyến này.');
  }
  // The bucket is the EFFECTIVE one: a fee norm pins its own costGroup (road),
  // so a norm row without an explicit costGroup never falls into the lot
  // bucket by the enum fallback.
  const effectiveGroup = normClass ? (feeNorm!.costGroup as typeof group) : group;
  // SIL-769 (09/11, customer CR-006 2B; Frank: "khách hàng bảo thế nào thì
  // làm thế") — the biên lai photo is MANDATORY for exactly THREE lot fees:
  // Phí Nâng (LIFTING), Phí Hạ (LOWERING), Lưu vỏ (YARD_STORAGE) — the one
  // shared set the driver form's gate reads, so form and server can never
  // disagree. Every other lot row (vệ sinh, lưu kho, công nhân, hàn cont, đảo
  // vỏ, "chi phí lô hàng khác"…) saves WITHOUT a photo; the refusal NAMES the
  // fee so the driver knows which row is missing its paper. SUPERSEDES the
  // CP700-03 group law ("MỌI dòng nhóm DRIVER_SHIPMENT phải có ảnh biên lai")
  // — the customer's answer to the KB's own "chưa chốt: bắt buộc với ai".
  // Norm rows keep their road bucket (below), so they never reach this clause.
  if (driverLotCostRequiresReceipt(input.expenseTypeCode) && !input.receiptStorageKey) {
    throw new ApiError(400, `${catalogType?.name ?? input.expenseTypeCode} phải kèm ảnh biên lai trước khi lưu.`);
  }
  // "Phiếu thu" (cash receipt) tick — SIL-769 scope: a LOT row now answers to
  // the three-fee set above (the driver's default Phiếu-thu tick must never
  // block a non-mandatory fee), so this clause guards only a ROAD-bucket row
  // claiming a receipt kind: a cash road spend without its paper stays a
  // refusal, whatever caller sent it. Placed right after the photo-ownership
  // lookup above so one rule covers every caller (form, batch, offline queue)
  // without an extra query. SIL-1132 — the rule is the SHARED pure
  // `receiptKindPhotoRefusal`, the same law the saved-row kind declaration
  // enforces.
  const receiptKindRefusal = receiptKindPhotoRefusal({ evidenceKind: input.evidenceKind, receiptStorageKey: input.receiptStorageKey, costGroup: effectiveGroup });
  if (receiptKindRefusal) throw new ApiError(400, receiptKindRefusal);
  // Card 182300 — chiphispec §1: a fee-norm row's money is the SYSTEM figure.
  // Both the payable and the driver-entered provenance column carry the norm
  // amount; a stale offline queue or hand-made API call sending a different
  // amount is ignored (ignore-field defense-in-depth under the readonly form
  // field). Non-norm rows keep the driver-reported actual untouched.
  const amount = normClass ? String(feeNorm!.amount) : String(input.amount);
  const [row] = await tx.insert(s.driverIncidentalCosts).values({
    tripId,
    driverId,
    costType: normClass ? (feeNorm!.costType as DriverIncidentalCostType) : input.costType,
    expenseTypeCode: normClass ? null : (input.expenseTypeCode ?? null),
    feeNormCode: input.feeNormCode ?? null,
    amount,
    driverEnteredAmount: amount,
    occurredAt: input.occurredAt,
    note: input.note ?? null,
    receiptStorageKey: input.receiptStorageKey ?? null,
    evidenceKind: input.evidenceKind ?? null,
    // SIL-1465 — the Phiếu-thu paper số rides the create body (the "Số phiếu
    // thu (tùy chọn)" the driver form offers when the tick is Phiếu thu) and
    // lands on the row the receipt-tracking sheet reads.
    receiptNumber: input.receiptNumber?.trim() || null,
    recordedBy,
    // Card 20261005 — "Người chi" is gone from driver costs: the driver records
    // what they actually paid, accounting decides the payer later. No payer
    // value is written here, so `payer_kind` stays NULL (the column survives for
    // `ops_expense_entries` and for the accounting write path).
    costGroup: normClass ? (feeNorm!.costGroup as ExpenseCostGroup) : group,
    feeName: normClass ? feeNorm!.label : (catalogType ? catalogType.name : (input.feeName ?? input.costType)),
    // Card 20260928_197 — `invoicedClass` charges the amount, so it needs the
    // same clamp as `customerChargeAmount` above; this second derivation is
    // the one that actually reaches the row when a catalog type decides the
    // group. Both go through `receivableForDerivedCharge` so neither can drift.
    customerChargeAmount: String(normClass ? 0 : (invoicedClass ? receivableForDerivedCharge(input.amount) : (catalogType ? 0 : customerChargeAmount))),
    invoiceNumber: normClass ? null : (invoicedClass ? (input.invoiceNumber?.trim() || null) : catalogType ? null : (input.invoiceNumber?.trim() || null)),
    invoiceDate: normClass ? null : (catalogType && !invoicedClass ? null : (input.invoiceDate || null)),
    photoStorageKeys: input.receiptStorageKey ? [input.receiptStorageKey] : [],
  }).returning();
  const [trip] = await tx.select({ shipmentId: s.trips.shipmentId, customerId: s.trips.customerId, truckId: s.trips.truckId }).from(s.trips).where(eq(s.trips.id, tripId));
  // Standalone trips retain their native claim. Accounting linkage starts only
  // when the real shipment exists; never manufacture a shipment for a fee.
  if (!trip?.shipmentId) {
    await tx.insert(s.auditLogs).values({ userId: recordedBy, message: 'DRIVER_INCIDENTAL_COST_RECORDED',
      entityType: 'driver_incidental_cost', entityId: row.id, payload: { paymentHistoryKnown: true, tripId } });
    return row as DriverIncidentalCost;
  }
  const source = await upsertExpenseAccountingSource(tx, { sourceKind: 'DRIVER', sourceId: row.id, shipmentId: trip.shipmentId,
    tripId, truckId: trip.truckId, customerId: trip.customerId, expenseTypeCode: row.expenseTypeCode ?? input.costType, costGroup: row.costGroup,
    feeName: row.feeName ?? input.costType, amount: Number(row.amount),
    customerChargeAmount: Number(row.customerChargeAmount),
    expenseDate: input.occurredAt, invoiceNumber: row.invoiceNumber, invoiceDate: row.invoiceDate,
    // Card 20261005 — the driver path records NO payer/payable: the accounting
    // source of a driver-recorded cost carries cleared payer fields until
    // accounting writes them through createAccountingExpense /
    // updateAccountingExpense. Never derive "the driver paid" here — that was
    // the old "Người chi = Tôi chi" default this card removes.
    payerKind: null, payerUserId: null, payableEntityType: null, payableEntityId: null,
    recordedById: recordedBy, note: input.note, photoStorageKeys: input.receiptStorageKey ? [input.receiptStorageKey] : [] });
  const [saved] = await tx.select().from(s.driverIncidentalCosts).where(eq(s.driverIncidentalCosts.id, row.id));
  return { ...saved, version: source.version } as DriverIncidentalCost;
}

async function loadDriverIncidentalCostTx(tx: Tx, id: number): Promise<DriverIncidentalCost> {
  const [row] = await tx.select().from(s.driverIncidentalCosts)
    .where(eq(s.driverIncidentalCosts.id, id)).limit(1);
  if (!row) throw new ApiError(404, 'Chi phí không tồn tại');
  return row as DriverIncidentalCost;
}

/** Card 20260921_7: ACTIVE fee norms for the driver cost-form auto-fill. */
export async function listActiveDriverFeeNorms() {
  return db.select({ code: s.driverFeeNorms.code, label: s.driverFeeNorms.label, amount: s.driverFeeNorms.amount })
    .from(s.driverFeeNorms)
    .where(eq(s.driverFeeNorms.status, 'ACTIVE'))
    .orderBy(asc(s.driverFeeNorms.code));
}

/**
 * Record a driver incidental cost. Server-side idempotent: same key + same
 * body → 201 first / 200 replay (no duplicate); same key + different body →
 * 409 (Q23). Canceled and accounting-locked trips reject new costs.
 */
export async function recordIncidentalCost(
  tripId: number,
  driverId: number,
  input: DriverIncidentalCostInput & { expenseTypeCode?: string | null; feeNormCode?: string | null },
  recordedBy: number,
  idempotencyKey: string | undefined,
): Promise<{ cost: DriverIncidentalCost; replayed: boolean }> {
  // Ownership check (reuses the progress-event helper).
  await assertTripOwnedByDriver(tripId, driverId);

  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.DRIVER_INCIDENTAL_COST,
    idempotencyKey,
    payload: { tripId, driverId, ...input },
    createdBy: recordedBy,
    entityType: 'driver_incidental_cost',
    create: async (tx) => {
      await lockTripFinancialAuthority(tx, [tripId]);
      await assertTripAcceptsIncidentalCostTx(tx, tripId);
      const [assigned] = await tx.select({ driverId: s.trips.driverId }).from(s.trips).where(eq(s.trips.id, tripId)).for('update');
      if (assigned?.driverId !== driverId) throw new ApiError(409, 'Công việc vừa thay đổi lái xe. Vui lòng tải lại.');
      return insertDriverIncidentalCostTx(tx, tripId, driverId, input, recordedBy);
    },
    load: async (id, tx) => loadDriverIncidentalCostTx(tx, id),
  });
  return { cost: result, replayed };
}

/**
 * SIL-1132 — declare the document kind (Hóa đơn / Phiếu thu) on a SAVED cost
 * row from the "Xem / bổ sung chứng từ" panel. The write is a convergent
 * single-field classification (`evidence_kind` becomes the chosen kind — no
 * money, cash or reconciliation figure moves), so it needs no durable command
 * boundary. One rule set governs it: `evidenceKindDeclarationRefusal` (the
 * system-row lock of card 20261005 and the ROAD Phiếu-thu photo law — the
 * latter the SAME pure rule the create write applies) plus the accounting
 * mirror's shared mutability law (`assertExpenseSourceMutable`): a confirmed,
 * paid or reconciled row keeps the kind it settled with — that classification
 * is kế toán's linked correction to change, never an overwrite.
 */
export async function declareDriverIncidentalCostEvidenceKindTx(
  tx: Tx,
  costId: number,
  driverId: number,
  evidenceKind: 'INVOICE' | 'RECEIPT',
): Promise<DriverIncidentalCost> {
  const row = await loadDriverIncidentalCostTx(tx, costId);
  await assertTripOwnedByDriver(row.tripId, driverId);
  const refusal = evidenceKindDeclarationRefusal(row, evidenceKind);
  if (refusal) throw new ApiError(400, refusal);
  const before = await lockExpenseSource(tx, 'DRIVER', costId);
  if (before) await assertExpenseSourceMutable(tx, before);
  const [updated] = await tx.update(s.driverIncidentalCosts)
    .set({ evidenceKind })
    .where(eq(s.driverIncidentalCosts.id, costId)).returning();
  return updated as DriverIncidentalCost;
}

/** Route seam: one transaction owns the source lock and the write. */
export async function declareDriverIncidentalCostEvidenceKind(
  costId: number,
  driverId: number,
  evidenceKind: 'INVOICE' | 'RECEIPT',
): Promise<DriverIncidentalCost> {
  return db.transaction((tx) => declareDriverIncidentalCostEvidenceKindTx(tx, costId, driverId, evidenceKind));
}

/** List a trip's incidental costs, newest-first. */
export async function listIncidentalCosts(tripId: number, driverId: number): Promise<DriverIncidentalCost[]> {
  await assertTripOwnedByDriver(tripId, driverId);
  const rows = await db.select().from(s.driverIncidentalCosts)
    .where(eq(s.driverIncidentalCosts.tripId, tripId))
    .orderBy(desc(s.driverIncidentalCosts.createdAt));
  const enriched = rows.length ? await db.select().from(s.expenseAccountingSources)
    .where(and(eq(s.expenseAccountingSources.sourceKind, 'DRIVER'), inArray(s.expenseAccountingSources.sourceId, rows.map(row => row.id)))) : [];
  return rows.filter(row => enriched.find(item => item.sourceId === row.id)?.status !== 'VOIDED').map(row => {
    const source = enriched.find(item => item.sourceId === row.id);
    return { ...row, version: source?.version ?? 1, costGroup: row.costGroup, feeName: row.feeName,
      invoiceNumber: row.invoiceNumber, invoiceDate: row.invoiceDate };
  }) as DriverIncidentalCost[];
}

/**
 * SIL-817 (id 946) — the acceptance-inference law: completing an ALREADY
 * RUNNING trip (IN_TRANSIT — ops "Điều phối" start, or a strand whose
 * ORDER_RECEIVED milestone was never recorded) infers the driver's
 * acceptance on completion. A CREATED trip is NOT running: its completion
 * still requires the explicit sticky-bar accept, so the evidence check
 * refuses it with "Còn thiếu: Nhận lệnh…" instead of completing an order
 * the driver never took. Wire consumer: the FE complete sticky bar renders
 * by trip status for the same reason (DriverTripDetailPage SIL-817 block).
 */
export function completionInfersAcceptance(tripStatus: typeof s.trips.$inferSelect.status): boolean {
  return tripStatus === TripStatus.IN_TRANSIT;
}

export interface DriverFulfillmentCompletionResult {
  tripId: number;
  fulfillmentId: number;
  status: typeof s.trips.$inferSelect.status;
  version: number;
  completedAt: string | null;
  evidenceStatus: DriverCompletionEvidenceStatus;
}

async function buildDriverFulfillmentCompletionResultTx(
  tx: Tx,
  tripId: number,
  driverId: number,
): Promise<DriverFulfillmentCompletionResult> {
  const [trip] = await tx.select({
    id: s.trips.id,
    fulfillmentId: s.trips.fulfillmentId,
    status: s.trips.status,
    version: s.trips.version,
    completedAt: s.trips.completedAt,
  }).from(s.trips)
    .where(and(
      eq(s.trips.id, tripId),
      eq(s.trips.driverId, driverId),
      isNull(s.trips.deletedAt),
    ))
    .limit(1);
  if (!trip || trip.fulfillmentId == null) {
    throw new ApiError(404, 'Không tìm thấy tác vụ được giao.');
  }
  const evidenceStatus = await getDriverCompletionEvidenceStatus(trip.id, tx);
  return {
    tripId: trip.id,
    fulfillmentId: trip.fulfillmentId,
    status: trip.status,
    version: trip.version,
    completedAt: trip.completedAt?.toISOString() ?? null,
    evidenceStatus,
  };
}

export async function completeOwnedFulfillmentTrip(args: {
  fulfillmentId: number;
  driverId: number;
  actorUserId: number;
  expectedVersion: number;
  idempotencyKey: string | undefined;
  /** Post-commit report-cache bust; injectable for tests. Defaults to the full trip-write group. */
  invalidateReports?: () => Promise<void>;
}): Promise<{ trip: DriverFulfillmentCompletionResult; replayed: boolean }> {
  const { result, replayed } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.DRIVER_FULFILLMENT_COMPLETE,
    idempotencyKey: args.idempotencyKey,
    payload: {
      fulfillmentId: args.fulfillmentId,
      driverId: args.driverId,
      actorUserId: args.actorUserId,
      expectedVersion: args.expectedVersion,
    },
    createdBy: args.actorUserId,
    entityType: 'trip',
    responseStatusCode: 200,
    create: async (tx) => {
      await tx.select({ id: s.shipments.id })
        .from(s.shipmentFulfillments)
        .innerJoin(s.shipments, eq(s.shipments.id, s.shipmentFulfillments.shipmentId))
        .where(eq(s.shipmentFulfillments.id, args.fulfillmentId))
        .for('update');
      const ownedTrip = await loadOwnedFulfillmentTrip(tx, args.fulfillmentId, args.driverId, { forUpdate: true, canceledConflict: 'Chuyến đi đã hủy — không thể thực hiện thao tác này.' });
      await assertTripShipmentAccountingUnlocked(tx, ownedTrip.tripId);
      if (ownedTrip.tripVersion !== args.expectedVersion) {
        throw new ApiError(409, 'Tác vụ đã thay đổi. Vui lòng tải lại.');
      }
      // Completing the trip means the cargo reached the drop point, so any
      // missing post-accept milestones are recorded here, in order, on the
      // driver's behalf. An ALREADY RUNNING trip (ops "Điều phối" pushed it
      // IN_TRANSIT, or the SIL-817 strand — PROD trip 13 TRP-202609-0011,
      // stranded 21/09→13/11) may carry no ORDER_RECEIVED while the driver is
      // physically on the road: completion of a running trip IS the
      // acceptance, so a handler-less UNSEEN dispatch handoff or a 409ing
      // accept path can never strand the completion.
      // SIL-817 law — pinned as completionInfersAcceptance (unit
      // sil817-completion-inference.test.ts): completion of a RUNNING trip
      // infers the acceptance; a CREATED trip still requires the explicit
      // driver accept, so the evidence check below refuses it with a clear
      // message instead of silently completing an unaccepted order.
      const inferOrderReceived = completionInfersAcceptance(ownedTrip.tripStatus);
      let autoRecorded = await listOrderedMilestoneTypesTx(tx, ownedTrip.tripId);
      // SIL-1053 (r28d) — the inference lane is the SIL-817 dispatch-started
      // escape hatch ONLY (RUNNING trip, ORDER_RECEIVED never recorded): the
      // acceptance and the post-accept stages are inferred so a handler-less
      // dispatch handoff can never strand a physically running trip. Once the
      // driver has self-recorded the acceptance (K2.42 strip — "nhận lệnh đã
      // ghi"), the remaining stages are the driver's own records and
      // completion must NOT synthesize them ("Hoàn tất chỉ mở khi đủ mốc trên
      // luồng lái xe tự ghi"): the evidence check below refuses with
      // "Còn thiếu: …" until the strip is complete.
      const driverSelfRecordedAcceptance = autoRecorded.includes(DriverProgressEventType.ORDER_RECEIVED);
      let nextMilestone = nextDriverFulfillmentMilestone(autoRecorded);
      while (!driverSelfRecordedAcceptance && nextMilestone != null && (nextMilestone !== DriverProgressEventType.ORDER_RECEIVED || inferOrderReceived)) {
        await recordMilestoneEventTx(
          tx,
          ownedTrip,
          args.driverId,
          nextMilestone,
          new Date().toISOString(),
          args.actorUserId,
          { inferredFromCompletion: true, note: 'Suy ra từ hoàn thành chuyến; thời điểm ghi nhận, không phải thời điểm quan sát thực tế.' },
        );
        autoRecorded = [...autoRecorded, nextMilestone];
        nextMilestone = nextDriverFulfillmentMilestone(autoRecorded);
      }
      const evidenceStatus = await getDriverCompletionEvidenceStatus(ownedTrip.tripId, tx);
      if (!evidenceStatus.ready) {
        throw new ApiError(409, `Chưa thể hoàn thành chuyến. Còn thiếu: ${evidenceStatus.missing.join(', ')}.`);
      }
      // CR12-05 (SIL-1466) — require_epod_on_complete (app_settings
      // `epod.require_on_complete`): OFF (UAT default) completion stays
      // milestone-only — photos stay optional server-side. ON (Go-live
      // law, KB §4.2.4/§4.2.6): the server re-arms the two-group e-POD
      // set on top of the milestone gate, so the block holds even when a
      // request bypasses the app buttons (no code change needed to flip).
      const epodConfig = await getEpodConfig(tx);
      if (epodConfig.requireEpodOnComplete) {
        const missingPodTypes = await getMissingRequiredPodTypesForCompletion(ownedTrip.tripId, args.fulfillmentId, tx);
        if (missingPodTypes.length > 0) {
          throw new ApiError(409, `Chưa thể hoàn thành chuyến. Còn thiếu ảnh e-POD: ${missingPodTypes.map((type) => TRIP_POD_FILE_LABELS[type]).join(', ')}.`);
        }
      }
      // Driver full-close: e-POD already proves delivery. Skip accountant
      // gates per user instruction ("skip kế toán for now").
      await transitionTripStatus(
        ownedTrip.tripId,
        TripStatus.COMPLETED,
        args.actorUserId,
        Role.DRIVER,
        true,
        true,
        {
          expectedVersion: ownedTrip.tripVersion,
          transaction: tx,
          driverOwnedFulfillmentClose: {
            driverId: args.driverId,
            fulfillmentId: args.fulfillmentId,
          },
        },
      );
      const { recomputeShipmentCompletion } = await import('./shipment.service.js');
      await recomputeShipmentCompletion(ownedTrip.shipmentId, { changedBy: args.actorUserId }, tx);

      // Sync attendance for completed trip within the same transaction so the
      // work-day records are atomically consistent with the trip status.
      const [tripForAttendance] = await tx.select({
        departureDate: s.trips.departureDate,
        completedAt: s.trips.completedAt,
      }).from(s.trips).where(eq(s.trips.id, ownedTrip.tripId)).limit(1);

      if (tripForAttendance && args.driverId) {
        const completionDate = toBusinessDateString(tripForAttendance.completedAt);
        await syncTripWorkDays(
          args.driverId,
          ownedTrip.tripId,
          tripForAttendance.departureDate,
          completionDate,
          args.actorUserId,
          tx,
        );
      }

      return buildDriverFulfillmentCompletionResultTx(tx, ownedTrip.tripId, args.driverId);
    },
    load: async (entityId, tx) => buildDriverFulfillmentCompletionResultTx(tx, entityId, args.driverId),
    getEntityId: (value) => value.tripId,
  });

  // Post-commit on BOTH the create and the replay path: the close posts
  // revenue/AP/AR/profitability, so every trip-write report cache must bust.
  await (args.invalidateReports ?? (() => invalidateReportCaches()))();
  return { trip: result, replayed };
}

// Advisory evidence-readiness before completion (M8.4 slice 4).
export type CompletionEvidenceStatus = DriverCompletionEvidenceStatus;
export async function getCompletionEvidenceStatus(tripId: number): Promise<CompletionEvidenceStatus> {
  return getDriverCompletionEvidenceStatus(tripId);
}
