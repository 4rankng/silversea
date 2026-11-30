// Chi phí - Quyết toán (Debit CUS) Lớp 2 — per-lot detail + editable rows.
//
// Companion read/edit service for the debit wave (BE1 lane, FE _18 contract):
//   GET  /api/shipments/:id/debit-detail — freightRows, chiHoRows (per-trip
//        cost bundles with an otherFees[] bucket and the O2C evidence status),
//        payables, thuKhachTotal. Money nullable — null = "chưa xác định",
//        never a silent 0.
//   PUT  /api/shipments/:id/debit-edits — the only editable cells: PS thực tế
//        (buy), thu khách (sell) and the note on chi-hộ rows, plus Phí khác
//        (OTHER) add/remove. Everything else stays read-only; the lot being
//        debit-locked rejects edits with the _19 lock message.
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db';
import { liveDebitOpsExpense, liveDebitTripExpense } from './live-debit-expense-scope';
import * as s from '../db/schema';
import { ApiError } from '../errors';
import { IDEMPOTENCY_ENDPOINTS } from './idempotency.service';
import { runIdempotent } from './idempotency.service';
import { assertShipmentCostUnlocked, SHIPMENT_COST_LOCKED_MESSAGE } from './shipment-cost-lock.service';
import { activeTripConditions } from './active-trip-scope';
import { billOrBookNumberFor } from './cus-workspace-mapping.service';
import { operationalName } from '../db/master-data-name';
import { pickLatestFreightSnapshotByTrip, type FreightSnapshotLeg } from './revenue-override-read.service';
import { resolveLotZoneSurcharge } from './zone-surcharge.service';
import { computeLotPayablesBreakdown, type LotPayablesBreakdown } from './lot-payables.service';
import { ExpenseTypeCategory, sumExcludingNegative, type DebitDetailChiHoRow, type DebitDetailFreightRow, type ShipmentDebitDetail } from '@tingting/shared';
import type { Tx } from './trip-shared';

const MANAGED_PROJECTION_KINDS = ['OPS', 'DRIVER', 'INVOICE'] as const;
const MANAGED_PROJECTION_MESSAGE = 'Khoản chi này được quản lý tại nguồn chi phí kế toán. Vui lòng điều chỉnh tại nguồn, không sửa hoặc xóa bản liên kết.';

async function assertDebitExpenseEditable(tx: Tx, expenseId: number) {
  const [source] = await tx.select({ id: s.expenseAccountingSources.id }).from(s.expenseAccountingSources)
    .where(and(eq(s.expenseAccountingSources.linkedTripExpenseId, expenseId),
      inArray(s.expenseAccountingSources.sourceKind, [...MANAGED_PROJECTION_KINDS])))
    .limit(1).for('update');
  if (source) throw new ApiError(409, MANAGED_PROJECTION_MESSAGE);
}

/** Chi hộ rows group O2C §7.1 evidence: READY = POD recovered on the trip. */
function opsDocsStatusOf(trip: { podRecoveredAt: Date | null }): 'READY' | 'PENDING' {
  return trip.podRecoveredAt != null ? 'READY' : 'PENDING';
}

export interface DebitDetailPayables {
  chiHoTotal: number | null;
  externalFreightCost: number | null;
  hqgsFee: number | null;
  phatSinhFee: number | null;
  /** Card _62 — container-NULL ops rows (phí chung lô). */
  hqgsCommonFee: number | null;
  phatSinhCommonFee: number | null;
  unclassifiedFee: number | null;
  opsExpenseTotal: number | null;
  payableTotal: number | null;
}

export async function getShipmentDebitDetail(shipmentId: number): Promise<ShipmentDebitDetail> {
  const [shipment] = await db.select({
    id: s.shipments.id,
    blNumber: s.shipments.blNumber,
    bookingRef: s.shipments.bookingRef,
    // SIL-1016 — the ngoài-chốt section's display key: Bill/Booking per the
    // house direction law, the customer short name as the second key.
    tradeDirection: s.shipments.tradeDirection,
    customerName: operationalName(s.customers.shortName, s.customers.name),
  })
    .from(s.shipments)
    .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
    .where(and(eq(s.shipments.id, shipmentId), isNull(s.shipments.deletedAt)))
    .limit(1);
  if (!shipment) {
    throw new ApiError(404, 'Lô hàng không tồn tại hoặc đã bị xóa.');
  }
  // Lot-level business keys for the wire (card _39): declaration numbers ride
  // comma-joined; an explicit read avoids raw-sql alias mapping surprises.
  const declarationRows = await db.select({ declarationNumber: s.shipmentDeclarations.declarationNumber })
    .from(s.shipmentDeclarations)
    .where(eq(s.shipmentDeclarations.shipmentId, shipmentId))
    .orderBy(s.shipmentDeclarations.id);
  const lotDeclarationNumber = declarationRows
    .map((row) => row.declarationNumber)
    .filter((value): value is string => value != null && value !== '')
    .join(', ') || null;
  // Frozen port labels (card 20260919_35): locked lots read their lift/drop
  // site labels from the snapshot; unlocked lots and old locks read null and
  // the client falls back to the live label.
  const [activeLabelLock] = await db.select({ snapshot: s.shipmentCostLocks.costSnapshot })
    .from(s.shipmentCostLocks)
    .where(and(
      eq(s.shipmentCostLocks.shipmentId, shipmentId),
      isNull(s.shipmentCostLocks.unlockedAt),
    ))
    .limit(1);
  const frozenByContainer = new Map<number, { lift: string | null; drop: string | null }>();
  const portLabels = (activeLabelLock?.snapshot as { portLabels?: { byContainer?: Array<{ containerId: number; liftSiteLabel: string | null; dropSiteLabel: string | null }> } } | null)?.portLabels;
  for (const entry of portLabels?.byContainer ?? []) {
    frozenByContainer.set(entry.containerId, { lift: entry.liftSiteLabel ?? null, drop: entry.dropSiteLabel ?? null });
  }

  // Lớp 2 renders ONE ROW PER CONTAINER (REWORK B, 20260918_18): the container
  // list is the row skeleton; trips/expenses/snapshots merge onto their
  // container where the data exists. A container without a trip yet still
  // renders — money null = Chưa xác định (O2C nulls rule), never an empty
  // table.
  const containers = await db.select({
    id: s.shipmentContainers.id,
    containerNumber: s.shipmentContainers.containerNumber,
    containerTypeId: s.shipmentContainers.containerTypeId,
    typeLabel: s.containerTypes.name,
    psActual: s.shipmentContainers.psActualAmount,
    psActualNote: s.shipmentContainers.psActualNote,
  })
    .from(s.shipmentContainers)
    .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.shipmentContainers.containerTypeId))
    .where(eq(s.shipmentContainers.shipmentId, shipmentId))
    .orderBy(s.shipmentContainers.id);

  const lotTrips = await db.select({
    id: s.trips.id,
    podRecoveredAt: s.trips.podRecoveredAt,
  })
    .from(s.trips)
    .leftJoin(s.shipmentFulfillments, eq(s.trips.fulfillmentId, s.shipmentFulfillments.id))
    .where(and(
      eq(s.shipmentFulfillments.shipmentId, shipmentId),
      ...activeTripConditions(),
    ));
  const tripIds = lotTrips.map((trip) => trip.id);
  const podByTrip = new Map(lotTrips.map((trip) => [trip.id, trip.podRecoveredAt]));

  // Container → trip linkage via trip_containers.sourceShipmentContainerId.
  const tripLinks = tripIds.length === 0 ? [] : await db.select({
    tripId: s.tripContainers.tripId,
    shipmentContainerId: s.tripContainers.sourceShipmentContainerId,
    containerNumber: s.tripContainers.containerNumber,
  })
    .from(s.tripContainers)
    .where(and(
      inArray(s.tripContainers.tripId, tripIds),
      eq(s.tripContainers.sourceShipmentId, shipmentId),
    ));
  const tripByContainerId = new Map<number, number>();
  for (const link of tripLinks) {
    if (link.shipmentContainerId != null && !tripByContainerId.has(link.shipmentContainerId)) {
      tripByContainerId.set(link.shipmentContainerId, link.tripId);
    }
  }
  // Trips with no container linkage (ad-hoc legs): keep them addressable by
  // trip id so their data still reaches a row.
  const linkedTripIds = new Set(tripByContainerId.values());
  const orphanTrips = lotTrips.filter((trip) => !linkedTripIds.has(trip.id));

  let freightByTrip: Map<number, FreightSnapshotLeg> = new Map();
  if (tripIds.length > 0) {
    const snapshots = await db.select({
      id: s.freightRateSnapshots.id,
      tripId: s.freightRateSnapshots.tripId,
      rateKey: s.pricingTables.rateKey,
      freightAmount: s.freightRateSnapshots.freightAmount,
      surchargeAmount: s.freightRateSnapshots.surchargeAmount,
      totalAmount: s.freightRateSnapshots.totalAmount,
      rateTermsId: s.freightRateSnapshots.rateTermsId,
      pricingTableId: s.freightRateSnapshots.pricingTableId,
      fuelNormId: s.freightRateSnapshots.fuelNormId,
      fuelPricePeriodId: s.freightRateSnapshots.fuelPricePeriodId,
    })
      .from(s.freightRateSnapshots)
      .leftJoin(s.pricingTables, eq(s.pricingTables.id, s.freightRateSnapshots.pricingTableId))
      .where(eq(s.freightRateSnapshots.shipmentId, shipmentId))
      .orderBy(s.freightRateSnapshots.id);
    // SIL-847 (id 976, quy tắc 24/10): the same "latest snapshot per trip
    // grain, then the unpriced-freeze guard" the summary's L1 channel runs
    // (pickLatestFreightSnapshotByTrip — one law, two readers). Before this
    // guard an unpriced dummy freeze (total 0, zeroed trace id — the R3N/R3M
    // repro pairs) rendered as a fake 0 on the lot's Cước thu / Cước hợp
    // đồng / Phụ phí xăng dầu cells instead of "Chưa xác định".
    freightByTrip = pickLatestFreightSnapshotByTrip(snapshots);
  }

  const expenses = tripIds.length === 0 ? [] : await db.select({
    id: s.tripExpenses.id,
    tripId: s.tripExpenses.tripId,
    expenseType: s.tripExpenses.expenseType,
    feeName: s.tripExpenses.feeName,
    buyAmount: s.tripExpenses.buyAmount,
    sellAmount: s.tripExpenses.sellAmount,
    note: s.tripExpenses.recoveryNote,
    invoiceNumber: s.tripExpenses.invoiceNumber,
    isReceipt: s.tripExpenses.isReceipt,
    receiptNumber: s.tripExpenses.receiptNumber,
    readOnly: sql<boolean>`${s.expenseAccountingSources.id} is not null`,
  })
    .from(s.tripExpenses)
    .leftJoin(s.expenseAccountingSources, and(eq(s.expenseAccountingSources.linkedTripExpenseId, s.tripExpenses.id),
      inArray(s.expenseAccountingSources.sourceKind, [...MANAGED_PROJECTION_KINDS])))
    .where(and(inArray(s.tripExpenses.tripId, tripIds), liveDebitTripExpense()));
  const expensesByTrip = new Map<number, typeof expenses>();
  for (const expense of expenses) {
    const bucket = expensesByTrip.get(expense.tripId) ?? [];
    bucket.push(expense);
    expensesByTrip.set(expense.tripId, bucket);
  }

  // Card _62 — Bảng 2.3 "Cước trả" per container: the trip's carrier-side
  // freight (trip_carrier_info), distinct from the 2.1 pricing snapshot.
  const carrierCostByTrip = new Map<number, number | null>();
  if (tripIds.length > 0) {
    const carrierRows = await db.select({
      tripId: s.tripCarrierInfo.tripId,
      cost: s.tripCarrierInfo.externalFreightCost,
    })
      .from(s.tripCarrierInfo)
      .where(inArray(s.tripCarrierInfo.tripId, tripIds));
    for (const row of carrierRows) {
      carrierCostByTrip.set(row.tripId, row.cost == null ? null : Number(row.cost));
    }
  }

  // Container-scoped HQGS: agreed customer charge feeds Bảng 2.1, actual
  // OPS spending feeds Bảng 2.3. Classify by category, never name matching.
  const opsRows = await db.select({
    containerId: s.opsExpenseEntries.shipmentContainerId,
    category: s.forwarderExpenseTypes.category,
    amount: s.opsExpenseEntries.amount,
    customerChargeAmount: s.opsExpenseEntries.customerChargeAmount,
  })
    .from(s.opsExpenseEntries)
    .leftJoin(s.forwarderExpenseTypes, eq(s.forwarderExpenseTypes.code, s.opsExpenseEntries.expenseTypeCode))
    .where(and(eq(s.opsExpenseEntries.shipmentId, shipmentId), liveDebitOpsExpense()));
  const hqgsByContainer = new Map<number, number>();
  const hqgsChargeByContainer = new Map<number, number>();
  const phatSinhByContainer = new Map<number, number>();
  const containersWithOps = new Set<number>();
  // Card _62: container-NULL ops rows (phí chung lô) bucketed separately so
  // the Bảng 2.3 common-fee row conserves: Σ container rows + common = lot.
  let hqgsCommonFee: number | null = null;
  let phatSinhCommonFee: number | null = null;
  let hasCommonRows = false;
  for (const opsRow of opsRows) {
    if (opsRow.containerId == null) {
      hasCommonRows = true;
      if (opsRow.category === ExpenseTypeCategory.HQGS) {
        hqgsCommonFee = (hqgsCommonFee ?? 0) + Number(opsRow.amount);
      }
      if (opsRow.category === ExpenseTypeCategory.PHAT_SINH) {
        phatSinhCommonFee = (phatSinhCommonFee ?? 0) + Number(opsRow.amount);
      }
      continue;
    }
    containersWithOps.add(opsRow.containerId);
    if (opsRow.category === ExpenseTypeCategory.HQGS) {
      hqgsByContainer.set(opsRow.containerId, (hqgsByContainer.get(opsRow.containerId) ?? 0) + Number(opsRow.amount));
      hqgsChargeByContainer.set(opsRow.containerId, (hqgsChargeByContainer.get(opsRow.containerId) ?? 0) + Number(opsRow.customerChargeAmount));
    }
    if (opsRow.category === ExpenseTypeCategory.PHAT_SINH) {
      phatSinhByContainer.set(opsRow.containerId, (phatSinhByContainer.get(opsRow.containerId) ?? 0) + Number(opsRow.amount));
    }
  }

  function buildRow(container: {
    id: number | null;
    containerNumber: string | null;
    typeLabel: string | null;
    tripId: number | null;
    psActual?: string | null;
    psActualNote?: string | null;
  }): { freightRow: DebitDetailFreightRow; chiHoRow: DebitDetailChiHoRow } {
    const tripId = container.tripId;
    const snapshot = tripId != null ? freightByTrip.get(tripId) : undefined;
    const tripExpenses = tripId != null ? (expensesByTrip.get(tripId) ?? []) : [];
    const otherFees = tripExpenses
      .filter((expense) => expense.expenseType === 'OTHER')
      .map((expense) => ({
        id: expense.id,
        name: expense.feeName ?? 'Phí khác',
        amount: Number(expense.buyAmount),
        readOnly: expense.readOnly,
        // Card _2 (2b): the SELL side rides beside the buy side — null when
        // not entered (default 0 = chưa nhập → '—', never a silent 0).
        thuKhach: expense.sellAmount == null || Number(expense.sellAmount) === 0
          ? null
          : Number(expense.sellAmount),
      }));
    const coreRows = tripExpenses.filter((expense) => expense.expenseType !== 'OTHER');
    const podRecoveredAt = tripId != null ? podByTrip.get(tripId) ?? null : null;
    const frozenLabels = container.id != null ? frozenByContainer.get(container.id) : undefined;
    const freightRow: DebitDetailFreightRow = {
      containerNumber: container.containerNumber,
      containerTypeLabel: container.typeLabel,
      psActual: container.psActual == null ? null : Number(container.psActual),
      psActualNote: container.psActualNote ?? null,
      tripId,
      rateKey: snapshot?.rateKey ?? null,
      freightCharge: snapshot?.freight != null ? Number(snapshot.freight) : null,
      fuelSurcharge: snapshot?.surcharge != null ? Number(snapshot.surcharge) : null,
      customsFee: container.id != null && containersWithOps.has(container.id)
        ? (hqgsByContainer.get(container.id) ?? 0)
        : null,
      customsCustomerCharge: container.id != null && containersWithOps.has(container.id)
        ? (hqgsChargeByContainer.get(container.id) ?? 0)
        : null,
      // Bảng 2.3 per-container payables (card _62): a container with ops rows
      // reads a known 0 for its empty buckets; a container with none stays
      // null = Chưa xác định (mirrors customsFee's semantics).
      payableFreight: tripId != null && carrierCostByTrip.has(tripId) ? carrierCostByTrip.get(tripId) ?? null : null,
      phatSinhFee: container.id != null && containersWithOps.has(container.id)
        ? (phatSinhByContainer.get(container.id) ?? 0)
        : null,
      contractFreightTotal: snapshot?.total != null ? Number(snapshot.total) : null,
      liftSiteLabel: frozenLabels?.lift ?? null,
      dropSiteLabel: frozenLabels?.drop ?? null,
    };
    const chiHoRow: DebitDetailChiHoRow = {
      containerNumber: container.containerNumber,
      containerTypeLabel: container.typeLabel,
      tripId,
      items: coreRows.map((expense) => ({
        id: expense.id,
        expenseType: expense.expenseType,
        feeName: expense.feeName,
        amount: Number(expense.buyAmount),
        // Ruling 2026-09-19: invoiced rows recharge at cost — the wire emits
        // the SAME derived (buy) quantity the summary L1 rolls up, never the
        // raw typed sell (CUS figures live on Phí khác rows only).
        thuKhach: Number(expense.buyAmount),
        note: expense.note,
        // Bảng 2.2 (fidelity card): the invoice number renders italic under
        // the fee amount — "HD: 00123". Null = no invoice on the source row.
        invoiceNumber: expense.invoiceNumber,
        // CR12-04 (SIL-1465) — the Phiếu-thu badge + paper số ride the line.
        isReceipt: expense.isReceipt,
        receiptNumber: expense.receiptNumber,
        readOnly: expense.readOnly,
      })),
      otherFees,
      // No dedicated detention/repair expense types exist yet — the OTHER
      // bucket carries user-added fees and these stay null until a type is
      // agreed (null = chưa xác định for FE).
      carrierDetention: null,
      repairAdvance: null,
      opsDocsStatus: opsDocsStatusOf({ podRecoveredAt }),
    };
    return { freightRow, chiHoRow };
  }

  const freightRows: DebitDetailFreightRow[] = [];
  const chiHoRows: DebitDetailChiHoRow[] = [];
  for (const container of containers) {
    const tripId = tripByContainerId.get(container.id) ?? null;
    const built = buildRow({
      id: container.id,
      containerNumber: container.containerNumber,
      typeLabel: container.typeLabel,
      tripId,
      psActual: container.psActual,
      psActualNote: container.psActualNote,
    });
    freightRows.push(built.freightRow);
    chiHoRows.push(built.chiHoRow);
  }
  // Orphan trips (no container linkage): emit their rows trip-addressed so
  // existing data never disappears from the screen.
  for (const trip of orphanTrips) {
    // Orphan trips render only when they carry data — a bare trip with no
    // container and no cost rows is nothing the Lớp-2 table needs to show.
    const hasData = (expensesByTrip.get(trip.id)?.length ?? 0) > 0 || freightByTrip.has(trip.id);
    if (!hasData) continue;
    const built = buildRow({ id: null, containerNumber: null, typeLabel: null, tripId: trip.id });
    freightRows.push(built.freightRow);
    chiHoRows.push(built.chiHoRow);
  }

  // Card 20260924_3 — fulfillment-unattached trips render their own section:
  // fees are visible but never chốt-able (L1 excludes their money from the
  // chốt totals by the same ruling; chốt stays scoped to fulfillment-linked
  // work — chotIncluded is false by construction).
  const unattachedTripRows = await db.select({
    id: s.trips.id,
    code: s.trips.tripCode,
    departureDate: s.trips.departureDate,
    status: s.trips.status,
  })
    .from(s.trips)
    .where(and(
      eq(s.trips.shipmentId, shipmentId),
      ...activeTripConditions(),
      isNull(s.trips.fulfillmentId),
    ));
  const unattachedExpenseRows = unattachedTripRows.length === 0 ? [] : await db.select({
    tripId: s.tripExpenses.tripId,
    id: s.tripExpenses.id,
    expenseType: s.tripExpenses.expenseType,
    feeName: s.tripExpenses.feeName,
    buyAmount: s.tripExpenses.buyAmount,
    sellAmount: s.tripExpenses.sellAmount,
    note: s.tripExpenses.recoveryNote,
    invoiceNumber: s.tripExpenses.invoiceNumber,
    isReceipt: s.tripExpenses.isReceipt,
    receiptNumber: s.tripExpenses.receiptNumber,
  })
    .from(s.tripExpenses)
    .where(and(
      inArray(s.tripExpenses.tripId, unattachedTripRows.map((trip) => trip.id)),
      liveDebitTripExpense(),
    ));
  const unattachedSections: ShipmentDebitDetail['unattachedTrips'] = unattachedTripRows.map((trip) => {
    const rows = unattachedExpenseRows.filter((row) => row.tripId === trip.id);
    return {
      tripId: trip.id,
      tripCode: trip.code,
      // SIL-1016 — CR-011 §2.5.1/§10.6.8 display key: the row identifies by
      // Số Bill/Booking, falls to tên khách + ngày, '—' only when both are
      // missing. Same bill-or-booking law as the merge board's Chứng từ cell.
      billOrBooking: billOrBookNumberFor(shipment.tradeDirection, shipment.blNumber, shipment.bookingRef),
      customerName: shipment.customerName ?? null,
      departureDate: trip.departureDate,
      status: trip.status,
      chotIncluded: false as const,
      items: rows.map((expense) => ({
        id: expense.id,
        expenseType: expense.expenseType,
        feeName: expense.feeName,
        amount: Number(expense.buyAmount),
        // The same recharge semantics as the linked chi-hộ rows: invoiced
        // rows recharge at cost; Phí khác carries the typed sell.
        thuKhach: expense.expenseType === 'OTHER'
          ? (expense.sellAmount == null ? null : Number(expense.sellAmount))
          : Number(expense.buyAmount),
        note: expense.note,
        invoiceNumber: expense.invoiceNumber,
        isReceipt: expense.isReceipt,
        receiptNumber: expense.receiptNumber,
      })),
      // Card 20260928_181 — a negative expense row behaves as if absent.
      feeTotal: sumExcludingNegative(rows, (expense) => expense.buyAmount),
    };
  });

  const hasChiHoData = chiHoRows.some((row) => row.items.length > 0 || row.otherFees.length > 0);
  // Card 20260928_181 — chi-hộ rows recharge at cost, so `amount` and
  // `thuKhach` are the same buy amount for every core row; both totals drop a
  // negative row (which keeps the two figures in step with each other).
  const chiHoItems = chiHoRows.flatMap((row) => row.items);
  const chiHoTotal = sumExcludingNegative(chiHoItems, (item) => item.amount ?? 0);
  const thuKhachTotal = sumExcludingNegative(chiHoItems, (item) => item.thuKhach ?? 0);

  // 2.3 payables (ruling 2026-09-19): locked lots read the FROZEN snapshot
  // composition (ruling hardening c) — a catalog rename must not rewrite a
  // locked lot's table. chiHoTotal stays live (existing QA-pinned
  // semantics). Old snapshots lack the new keys — null = Chưa xác định,
  // never a fabricated 0.
  const [activeLock] = await db.select({ snapshot: s.shipmentCostLocks.costSnapshot })
    .from(s.shipmentCostLocks)
    .where(and(
      eq(s.shipmentCostLocks.shipmentId, shipmentId),
      isNull(s.shipmentCostLocks.unlockedAt),
    ))
    .limit(1);
  const breakdown = await computeLotPayablesBreakdown(shipmentId);
  // Card _62: with chung-lô rows present, an EMPTY bucket reads a known 0
  // (the same convention as the lot-level breakdown); no chung-lô rows at
  // all stays null = the common row hides.
  const commonBuckets = hasCommonRows
    ? { hqgsCommonFee: hqgsCommonFee ?? 0, phatSinhCommonFee: phatSinhCommonFee ?? 0 }
    : { hqgsCommonFee, phatSinhCommonFee };
  const payables: DebitDetailPayables = activeLock
    ? { chiHoTotal: hasChiHoData ? chiHoTotal : null, ...payablesFromSnapshot(activeLock.snapshot), ...commonBuckets }
    : { chiHoTotal: hasChiHoData ? chiHoTotal : null, ...breakdown, ...commonBuckets };

  // Frozen lots (card _35 family): the snapshot captured the zone surcharge
  // at lock time — renames/config changes after the lock never rewrite it.
  const snapshotZone = (activeLabelLock?.snapshot as { zoneSurcharge?: { label: string; amount: number; source: 'OVERRIDE' | 'INCIDENTAL' | 'CONFIG' } | null } | null)?.zoneSurcharge;
  const zoneSurcharge = snapshotZone ?? await resolveLotZoneSurcharge(shipmentId);
  return {
    freightRows,
    chiHoRows,
    unattachedTrips: unattachedSections,
    payables,
    thuKhachTotal: hasChiHoData ? thuKhachTotal : null,
    bookingRef: shipment.bookingRef ?? null,
    billNumber: shipment.blNumber ?? null,
    declarationNumber: lotDeclarationNumber,
    zoneSurcharge,
  };
}

/** Card _2 — the 2.3 zone-surcharge column's single source ladder. The
 *  dispatcher override (ops expense rows of the structural zone kind, entered
 *  through the audited ops intake) wins; then driver-reported incidental
 *  actuals (LIFT_DROP_ZONE rows on the lot's trips); then the configured
 *  amount when the lot's ports carry a zone-surcharge config row ("tự nhảy
 *  khi cài đặt"); otherwise null — the column shows '—', never a fabricated 0.
 *  Place names live in the config ROW (label), never in code. */
/** Frozen 2.3 reads for locked lots: missing snapshot keys read null —
 *  Chưa xác định, never a fabricated 0. */
function payablesFromSnapshot(snapshot: unknown): LotPayablesBreakdown {
  const data = (snapshot ?? {}) as Record<string, unknown>;
  const num = (value: unknown): number | null => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value !== '' && Number.isFinite(Number(value))) return Number(value);
    return null;
  };
  return {
    externalFreightCost: num(data['externalFreightCost']),
    hqgsFee: num(data['hqgsFee']),
    phatSinhFee: num(data['phatSinhFee']),
    unclassifiedFee: num(data['unclassifiedFee']),
    opsExpenseTotal: num(data['opsExpenseTotal']),
    payableTotal: num(data['payableTotal']),
  };
}

export interface DebitEditPayload {
  edits?: Array<{ expenseId: number; buyAmount?: number; sellAmount?: number; note?: string }>;
  addOtherFees?: Array<{ tripId: number; name: string; amount: number; /** SIL-790 — the seed row's Thu khách hàng rides the create. */ sellAmount?: number }>;
  removeExpenseIds?: number[];
  /** Q10 (card 20260922_78): mandatory whenever removeExpenseIds is non-empty. */
  removalReason?: string;
  freightEdits?: Array<{ containerNumber: string; psActual?: number; note?: string }>;
}

/** Editable surface for PUT /debit-edits — strict on unknown keys. */
export function debitEditSchemaGuard(payload: Record<string, unknown>): DebitEditPayload {
  const allowed = ['edits', 'addOtherFees', 'removeExpenseIds', 'removalReason', 'freightEdits'];
  for (const key of Object.keys(payload)) {
    if (!allowed.includes(key)) {
      throw new ApiError(400, `Trường "${key}" không được sửa — chỉ chấp nhận: ${allowed.join(', ')}.`);
    }
  }
  const edits = Array.isArray(payload.edits) ? payload.edits : [];
  for (const edit of edits as Array<Record<string, unknown>>) {
    for (const key of Object.keys(edit)) {
      if (!['expenseId', 'buyAmount', 'sellAmount', 'note'].includes(key)) {
        throw new ApiError(400, `Trường "${key}" trong edits không hợp lệ.`);
      }
    }
    if (typeof edit.expenseId !== 'number') {
      throw new ApiError(400, 'edits.expenseId là bắt buộc.');
    }
  }
  const addOtherFees = Array.isArray(payload.addOtherFees) ? payload.addOtherFees : [];
  for (const fee of addOtherFees as Array<Record<string, unknown>>) {
    for (const key of Object.keys(fee)) {
      if (!['tripId', 'name', 'amount', 'sellAmount'].includes(key)) {
        throw new ApiError(400, `Trường "${key}" trong addOtherFees không hợp lệ.`);
      }
    }
    if (typeof fee.tripId !== 'number' || typeof fee.name !== 'string' || !fee.name.trim()) {
      throw new ApiError(400, 'addOtherFees cần tripId và tên phí có nội dung.');
    }
    if (fee.sellAmount !== undefined && (typeof fee.sellAmount !== 'number' || fee.sellAmount < 0)) {
      throw new ApiError(400, 'addOtherFees.sellAmount phải là số không âm.');
    }
  }
  const removeExpenseIds = Array.isArray(payload.removeExpenseIds) ? payload.removeExpenseIds : [];
  for (const id of removeExpenseIds) {
    if (typeof id !== 'number') throw new ApiError(400, 'removeExpenseIds phải là mảng số.');
  }
  // Q10 (card 20260922_78): a removal batch without a free-text reason is
  // rejected before anything is written.
  const removalReason = typeof payload.removalReason === 'string' ? payload.removalReason.trim() : '';
  if (removeExpenseIds.length > 0 && !removalReason) {
    throw new ApiError(400, 'Lý do xóa là bắt buộc khi có dòng phí bị bỏ.');
  }
  const freightEdits = Array.isArray(payload.freightEdits) ? payload.freightEdits : [];
  for (const edit of freightEdits as Array<Record<string, unknown>>) {
    for (const key of Object.keys(edit)) {
      if (!['containerNumber', 'psActual', 'note'].includes(key)) {
        throw new ApiError(400, `Trường "${key}" trong freightEdits không hợp lệ.`);
      }
    }
    if (typeof edit.containerNumber !== 'string' || !edit.containerNumber.trim()) {
      throw new ApiError(400, 'freightEdits cần containerNumber.');
    }
  }
  return { edits, addOtherFees, removeExpenseIds, removalReason, freightEdits } as DebitEditPayload;
}

export async function saveDebitEdits(input: {
  shipmentId: number;
  actorId: number;
  idempotencyKey: string;
  payload: Record<string, unknown>;
}): Promise<{ id: number }> {
  const payload = debitEditSchemaGuard(input.payload);
  await assertShipmentCostUnlocked(db as never, input.shipmentId);

  const { result } = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.SHIPMENT_DEBIT_EDITS,
    idempotencyKey: input.idempotencyKey,
    payload: { shipmentId: input.shipmentId, payload },
    createdBy: input.actorId,
    entityType: 'shipment',
    load: async () => ({ id: input.shipmentId }),
    create: async (tx) => {
      const lotTrips = await tx.select({ id: s.trips.id })
        .from(s.trips)
        .leftJoin(s.shipmentFulfillments, eq(s.trips.fulfillmentId, s.shipmentFulfillments.id))
        .where(and(
          eq(s.shipmentFulfillments.shipmentId, input.shipmentId),
          ...activeTripConditions(),
        ));
      const tripIds = new Set(lotTrips.map((trip) => trip.id));
      for (const edit of payload.edits ?? []) {
        const [expense] = await tx.select().from(s.tripExpenses)
          .where(eq(s.tripExpenses.id, edit.expenseId)).limit(1);
        if (!expense || !tripIds.has(expense.tripId)) {
          throw new ApiError(404, 'Không tìm thấy dòng chi hộ trên lô hàng này.');
        }
        // SIL-782 (r21): the Thu khách hàng sell is CUS-typed on EVERY Phí
        // khác row — accounting-projected copies included (REV2 dual-input:
        // Thực chi Ops chỉ xem, sell editable). The projection guard keeps
        // protecting the projected BUY side and note; the 2026-09-19 law
        // below still limits the sell itself to OTHER rows.
        if (edit.buyAmount !== undefined || edit.note !== undefined) {
          await assertDebitExpenseEditable(tx, expense.id);
        }
        // Ruling 2026-09-19: the customer figure is CUS-typed only on Phí
        // khác rows — invoiced/pass-through rows recharge from the expense-
        // type rule (cost pass-through today) and stay read-only here.
        if (edit.sellAmount !== undefined && expense.expenseType !== 'OTHER') {
          throw new ApiError(400, 'Chỉ dòng Phí khác (không hóa đơn) được nhập số phải thu khách. Dòng có hóa đơn tự tính lại theo quy tắc loại chi phí.');
        }
        await tx.update(s.tripExpenses).set({
          buyAmount: edit.buyAmount != null ? String(edit.buyAmount) : undefined,
          sellAmount: edit.sellAmount != undefined ? String(edit.sellAmount) : undefined,
          recoveryNote: edit.note,
        }).where(eq(s.tripExpenses.id, edit.expenseId));
      }
      // SIL-910 r2 (KB §5.4.2, audit 24/11 mục 5.7) — QA bypassed f3271b2d
      // here: addOtherFees persisted 'Phí không hóa đơn' rows for trips whose
      // lot scope carries NO container number (R3N-T10-40, 21:50 24/11 on
      // df7b2a73). tripExpenses OTHER rows are the no-invoice family on this
      // surface (ruling 2026-09-19: "Phí khác (không hóa đơn)"), and the
      // drawer's add entry is lot-wide (SIL-837 falls back to the lot's first
      // trip), so a numberless trip can host the declaration. The trip's
      // scope must name at least ONE container OF THIS LOT (tripContainers
      // rows sourced from the lot with a non-blank number — synced from
      // shipmentContainers by the identity law). No chung-lô exception
      // exists on this endpoint: addOtherFees only creates no-invoice rows;
      // the invoice group's legal chung-lô stays on the ops-expense
      // endpoints. Whole save refuses before anything persists.
      const feeTripIds = [...new Set((payload.addOtherFees ?? []).map((fee) => fee.tripId))];
      const lotContainerNumbersByTrip = new Map<number, number>();
      if (feeTripIds.length > 0) {
        const scopeRows = await tx.select({
          tripId: s.tripContainers.tripId,
          containerNumber: s.tripContainers.containerNumber,
        })
          .from(s.tripContainers)
          .where(and(
            inArray(s.tripContainers.tripId, feeTripIds),
            eq(s.tripContainers.sourceShipmentId, input.shipmentId),
          ));
        for (const row of scopeRows) {
          if (row.containerNumber != null && row.containerNumber.trim() !== '') {
            lotContainerNumbersByTrip.set(row.tripId, (lotContainerNumbersByTrip.get(row.tripId) ?? 0) + 1);
          }
        }
      }
      for (const fee of payload.addOtherFees ?? []) {
        if (!tripIds.has(fee.tripId)) {
          throw new ApiError(404, 'Không tìm thấy chuyến trên lô hàng này.');
        }
        if ((lotContainerNumbersByTrip.get(fee.tripId) ?? 0) === 0) {
          throw new ApiError(400, 'Phí không hóa đơn bắt buộc chọn số container.');
        }
        await tx.insert(s.tripExpenses).values({
          tripId: fee.tripId,
          expenseType: 'OTHER',
          feeName: fee.name.trim(),
          buyAmount: String(fee.amount),
          // SIL-790 — the seed row's Thu khách hàng rides the create (0 default).
          sellAmount: typeof fee.sellAmount === 'number' ? String(fee.sellAmount) : '0',
        });
      }
      for (const freightEdit of payload.freightEdits ?? []) {
        const [container] = await tx.select({ id: s.shipmentContainers.id })
          .from(s.shipmentContainers)
          .where(and(
            eq(s.shipmentContainers.shipmentId, input.shipmentId),
            eq(s.shipmentContainers.containerNumber, freightEdit.containerNumber.trim()),
          )).limit(1);
        if (!container) {
          throw new ApiError(404, 'Không tìm thấy container trên lô hàng này.');
        }
        await tx.update(s.shipmentContainers).set({
          psActualAmount: freightEdit.psActual != null ? String(freightEdit.psActual) : null,
          psActualNote: freightEdit.note ?? null,
        }).where(eq(s.shipmentContainers.id, container.id));
      }
      for (const expenseId of payload.removeExpenseIds ?? []) {
        const [expense] = await tx.select().from(s.tripExpenses)
          .where(eq(s.tripExpenses.id, expenseId)).limit(1);
        if (!expense || !tripIds.has(expense.tripId)) {
          throw new ApiError(404, 'Không tìm thấy dòng chi hộ trên lô hàng này.');
        }
        // SIL-782 (r21): the × delete works on every Phí khác row the drawer
        // renders — accounting-projected copies included (QA FAIL 5080).
        // The Q10 soft-void below keeps the governed trail; the accounting
        // truth stays in its own source tables, which never read this copy.
        // Q10 (card 20260922_78): the removal soft-voids the row — it stays
        // with its reason, actor and timestamp for the governed trail.
        await tx.update(s.tripExpenses).set({
          approvalStatus: 'VOIDED',
          deletionReason: payload.removalReason ?? '',
          deletedBy: input.actorId,
          deletedAt: new Date(),
          updatedAt: new Date(),
        }).where(eq(s.tripExpenses.id, expenseId));
      }
      return { id: input.shipmentId };
    },
  });
  return result;
}

void SHIPMENT_COST_LOCKED_MESSAGE;
