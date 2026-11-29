import { and, desc, eq, inArray, isNull, aliasedTable, sql } from 'drizzle-orm';
import { ApiError } from '../errors';
import { db } from '../db';
import * as s from '../db/schema';
import { operationalName } from '../db/master-data-name';
import { listDispatchTaskTags } from './dispatch-task-tags.service';
import { readSnapshotDeliverySiteAddress, readSnapshotDeliverySiteName, readSnapshotPickupWarehouseName, resolveDeliveryStage } from './delivery-stage';
import { driverBoardPairLocked } from './trip-pair-rules.service';
import { getDriverCompletionEvidenceStatus } from './trip-pod.service';

// Driver-app spec (260827) "Hành trình" screen: unlike work-inbox.service's
// driverWorkInbox (one row per trip, state-keyed for the shared RoleWorkInbox
// component used by driver/ops/customer alike), this is a driver-only,
// purpose-built board with exactly the Layer-1 summary-card fields the spec
// calls for, bucketed into the spec's three literal tabs. Deliberately
// separate from driverWorkInbox — zero risk to that shared query or its
// existing callers/tests.
export type DriverJourneyBucket = 'NEW' | 'RUNNING' | 'HISTORY';
// Spec tags are ĐƠN/KẸP/KẾT HỢP (+LCL's LẺ, and LCL_PICKUP's LẤY LẺ): the raw fulfillment-owned
// dispatchClassification carries that label; `linked` carries the pairing
// signal (kẹp/kết-hợp cards stick together), derived below from the shipment.
export type DriverJourneyClassification = 'SINGLE' | 'DOUBLE' | 'COMBINED' | 'LCL' | 'LCL_PICKUP';

export interface DriverJourneyCardContainer {
  containerNumber: string | null;
  containerTypeName: string | null;
  sealNumber: string | null;
  /** Display-ready payload ("15000"), null when unentered. */
  cargoWeightKg: string | null;
}

export interface DriverJourneyCard {
  fulfillmentId: number;
  tripId: number;
  shipmentId: number;
  tripCode: string | null;
  shipmentCode: string | null;
  /** Lệnh chạy ngoài (MDN §4.4) — drives the "Chạy ngoài" label on the card. */
  isAdHoc: boolean;
  bucket: DriverJourneyBucket;
  classification: DriverJourneyClassification;
  linked: boolean;
  /** ACTIVE trip-pair this card's trip belongs to (kẹp/kết-hợp grouping). */
  pairId: number | null;
  pairKind: 'KEP' | 'KET_HOP' | null;
  pairOrder: 1 | 2 | null;
  /**
   * KẾT HỢP sequencing lock (TC-GHEP-010): true on the second card while the
   * first order is still unfinished — the app shows it locked and the progress
   * endpoint rejects with a Vietnamese explanation until Lệnh 1 completes.
   */
  pairLocked: boolean;
  scheduledAt: string | null;
  /** Completion date for history; legacy records fall back to their trip date. */
  historyAt: string | null;
  factoryName: string | null;
  factoryShortName: string | null;
  // 3a0bd5af: factory site street address, kept for detail; the card uses routeName.
  factoryAddress: string | null;
  loadingPortName: string | null;
  routeName: string | null;
  dropPortName: string | null;
  /** Canonical container dropoff port for IMPORT, including same-place delivery;
   *  for other directions only a distinct return stage is exposed. */
  returnDepotName: string | null;
  containerNumber: string | null;
  containerTypeName: string | null;
  sealNumber: string | null;
  /** Container payload (shipments_containers.cargo_weight_kg) — the driver
   *  card and detail render it as "· 15.000 kg" (card 20261004_356). */
  cargoWeightKg: string | null;
  /**
   * SIL-815 (id 943, UAT 12/11) — the trip's OWN containers (trip_containers,
   * id order), the exact grain the Chi tiết lệnh screen renders. The
   * fulfillment-bound singular fields above were the only container source and
   * showed 1 cont on R3P-677-R while the trip (and the detail) carried 2 —
   * list and detail must match 100%. First entry mirrors the singular fields;
   * a trip with no trip_containers rows falls back to the fulfillment-bound
   * declared container so a not-yet-typed card keeps its strip.
   */
  containers: DriverJourneyCardContainer[];
  // 3a0bd5af: loại hình cell — the trip's LAST leg ĐÓNG/TRẢ (destination
  // semantics, same rule the billing draft applies); null when no legs.
  loadingType: string | null;
  // shipments.trade_direction — drives the card's container-row 3rd column
  // (EXPORT → ĐÓNG, IMPORT → TRẢ, null → '—'). The handling-type loadingType
  // (HANG/VO) is a different axis and must not drive that pill.
  tradeDirection: string | null;
  contactName: string | null;
  contactPhone: string | null;
  truckPlate: string | null;
  trailerPlate: string | null;
  operationalNotes: string | null;
}

/**
 * Lịch sử means completed or cancelled (DRV-LIST-02) and a card may only
 * reach it once the trip IS completed (TC-LX-TIENDO-022: the card leaves Đã
 * nhận for Lịch sử on HOÀN THÀNH CHUYẾN, not on an upload). Complete e-POD
 * evidence on a still-running trip keeps the card inside Đã nhận — it is a
 * readiness signal the driver sees on the card, not a status the trip has
 * reached. Finance readiness is independent from the driver's evidence
 * workflow and never moves the card either.
 */
export function bucketForStatus(
  status: typeof s.trips.$inferSelect.status,
  _acknowledged: boolean,
): DriverJourneyBucket {
  // DRV-LIST-02 (card 347): Lịch sử means completed OR cancelled. The
  // cancelled half was missing — CANCELED fell through to the 'NEW' default
  // and a user saw a cancelled order under "Lệnh mới".
  if (status === 'COMPLETED' || status === 'CANCELED') return 'HISTORY';
  if (status === 'IN_TRANSIT') {
    // SIL-817: IN_TRANSIT is PHYSICALLY RUNNING — its truck is
    // busy-blocked and the completion flow must stay reachable. The old
    // `acknowledged ? RUNNING : NEW` (Docx4 BUG2) hid ops-started trips
    // (no ORDER_RECEIVED milestone) under "Lệnh mới", where a stale one
    // stranded the driver: truck busy, nothing completable, nothing
    // obviously running (nhvuong / 15E-019.80, stranded from 21 Sep
    // 2026). The missing acknowledgment stays display nuance on the
    // RUNNING card (accept bar remains reachable there); it must never
    // demote a running trip to NEW.
    return 'RUNNING';
  }
  return 'NEW';
}

/**
 * One card per driver-owned fulfillment (CREATED/IN_TRANSIT/COMPLETED,
 * non-canceled). A shipment marked `isCombined` with 2+ of the driver's own
 * fulfillments sharing it (the "kẹp" case — this system models multiple
 * containers on a combined order as sibling fulfillments/trips sharing one
 * shipment, not multiple trip_containers rows on a single trip) sets
 * `linked` so the frontend renders its cards stuck together; the tag itself
 * is the fulfillment's own dispatchClassification (ĐƠN/KẸP/KẾT HỢP/LẺ).
 */
/**
 * The board response embeds the operation-tag pool the driver page needs to
 * resolve shipments.operationalNotes into chips — one round-trip instead of
 * a second tag-pool fetch (ticket 53a536f9), which also lets the driver
 * portal drop its pages→detailed-plan imports (the M1 coupling).
 */
export interface DriverJourneyBoard {
  items: DriverJourneyCard[];
  knownTagLabels: string[];
}

/**
 * SIL-1346 (audit 28/11): the topbar "Tháng" chip scopes the board SERVER-side
 * so out-of-month trips never load (the Tháng 11 board used to ship lô dated
 * 30/10/2026 and 22/01/2027 because the filter ran client-side only). One
 * month scope on the wire: `?month=11&year=2026`. Absent/invalid handling
 * lives here so the route stays a thin parser caller and the rule is
 * unit-testable without a DB.
 */
export function parseDriverJourneyMonthScope(
  month: unknown,
  year: unknown,
): { month: number; year: number } | null {
  if (month === undefined && year === undefined) return null;
  const m = Number(month);
  const y = Number(year);
  if (!Number.isInteger(m) || !Number.isInteger(y) || m < 1 || m > 12 || y < 2000 || y > 2100) {
    throw new ApiError(400, 'Tham số month (1-12) và year của bảng hành trình không hợp lệ');
  }
  return { month: m, year: y };
}

export async function getDriverJourneyBoard(
  driverId: number,
  monthScope?: { month: number; year: number } | null,
): Promise<DriverJourneyBoard> {
  const pickupPort = aliasedTable(s.ports, 'journey_pickup_port');
  const dropoffPort = aliasedTable(s.ports, 'journey_dropoff_port');
  const containerFactory = aliasedTable(s.operationalSites, 'journey_container_factory');
  const lotFactory = aliasedTable(s.operationalSites, 'journey_lot_factory');

  // SIL-1346 — the month key the scope compares on, pinned to Vietnam local
  // time with the house `at time zone 'UTC' at time zone 'Asia/Ho_Chi_Minh'`
  // chain (same convention as tripCompletionBusinessDateTextSql): the same
  // instant the FE formatter (formatVietnamDateInput) reads. Key order
  // mirrors the wire's historyAt exactly (completedAt ?? plannedStartAt ??
  // departureDate) so server and client filters agree row by row: a
  // COMPLETED trip scopes by its completion month (the pinned history
  // ruling), a never-completed CREATED trip scopes by its planned date —
  // the 22/01/2027 lệnh the Tháng 11 board used to ship.
  const scopeMonth = monthScope ? `${monthScope.year}-${String(monthScope.month).padStart(2, '0')}` : null;
  const tripMonthSql = sql<string>`to_char(coalesce(
    ${s.trips.completedAt} at time zone 'UTC' at time zone 'Asia/Ho_Chi_Minh',
    ${s.trips.plannedStartAt} at time zone 'UTC' at time zone 'Asia/Ho_Chi_Minh',
    ${s.trips.departureDate}
  ), 'YYYY-MM')`;

  // Tags ride along in parallel with the card query; same source query the
  // composer uses, so the canonical display_order ordering comes free.
  const tagsPromise = listDispatchTaskTags();
  const rows = await db.select({
    fulfillmentId: s.trips.fulfillmentId,
    tripId: s.trips.id,
    tripCode: s.trips.tripCode,
    tripStatus: s.trips.status,
    activeTripPairId: s.trips.activeTripPairId,
    activeTripPairOrder: s.trips.activeTripPairOrder,
    plannedStartAt: s.trips.plannedStartAt,
    completedAt: s.trips.completedAt,
    departureDate: s.trips.departureDate,
    shipmentId: s.shipments.id,
    shipmentCode: s.shipments.shipmentCode,
    blNumber: s.shipments.blNumber,
    bookingRef: s.shipments.bookingRef,
    isAdHoc: s.shipments.isAdHoc,
    isCombined: s.shipments.isCombined,
    dispatchClassification: s.shipmentFulfillments.dispatchClassification,
    siteSnapshot: s.shipmentFulfillments.siteSnapshot,
    factoryName: s.shipments.factoryName,
    // SIL-1091 (K3.103): the frozen label from the same source.
    factoryNameSnapshot: s.shipments.factoryNameSnapshot,
    operationalNotes: s.shipments.operationalNotes,
    // Per-card GHI CHÚ law (QA-R13): the card's own container note wins; the
    // lot note is only this card's note when the lot carries a single
    // container (or none — LCL), so one container's note naming its own code
    // never lands on a sibling card.
    containerNotes: s.shipmentContainers.notes,
    lotContainerCount: sql<number>`(select count(*)::int from ${s.shipmentContainers} where ${s.shipmentContainers.shipmentId} = ${s.shipments.id})`,
    pickupLocation: s.shipments.pickupLocation,
    deliveryLocation: s.shipments.deliveryLocation,
    // SIL-946 (KB Ch.10 §10.4.2): the card's TUYẾN line is the route NAME the
    // owner configured — routes.short_name ("KCN QUẾ VÕ, BẮC NINH"), the same
    // label the trip payload already returns (driver.service.ts
    // ROUTE_OPERATIONAL_NAME). The long routes.name ("KCN Quế Võ, Nam Sơn,
    // Bắc Ninh") is the address-shaped label — reading it as the route made
    // the card's line under the factory name repeat the site address.
    routeName: operationalName(s.routes.shortName, s.routes.name),
    containerNumber: s.shipmentContainers.containerNumber,
    containerTypeName: s.containerTypes.name,
    sealNumber: s.shipmentContainers.sealNumber,
    cargoWeightKg: s.shipmentContainers.cargoWeightKg,
    // SIL-815 — the trip's own containers (trip_containers, id order), the
    // ONE grain the Chi tiết lệnh screen renders (listTripContainers). The
    // fulfillment-bound columns above stay as the not-yet-typed fallback +
    // the declared-payload mirror for single-cont trips.
    // SIL-818 — a trip container row typed with its NUMBER only (type left
    // unentered) still displays the lot's declared type/weight: the
    // shipment container matched by container_number is the same physical
    // box, the data is already stored, and coalesce keeps every typed
    // trip-local value authoritative. The detail screen (driver.service.ts,
    // getDriverTripDetail) applies the identical fill, so the card and the
    // detail match 100%.
    tripContainerList: sql<Array<{
      containerNumber: string | null;
      containerTypeName: string | null;
      sealNumber: string | null;
      cargoWeightKg: string | number | null;
    }>>`coalesce((
      select json_agg(json_build_object(
        'containerNumber', tc.container_number,
        'containerTypeName', coalesce(ct.name, ctd.name),
        'sealNumber', tc.seal_number,
        'cargoWeightKg', coalesce(tc.cargo_weight_kg, scd.cargo_weight_kg)
      ) order by tc.id)
      from ${s.tripContainers} tc
      left join ${s.containerTypes} ct on ct.id = tc.container_type_id
      left join ${s.shipmentContainers} scd on scd.shipment_id = ${s.shipments.id} and scd.container_number = tc.container_number
      left join ${s.containerTypes} ctd on ctd.id = scd.container_type_id
      where tc.trip_id = ${s.trips.id}
    ), '[]'::json)`,
    // 3a0bd5af: HÀNG ĐÓNG/TRẢ badge source — the trip's last leg loadingType.
    // Scalar subquery keeps one row per fulfillment (a trip_legs join would
    // fan out multi-leg trips into duplicate cards).
    loadingType: sql<string | null>`(
      select tl.loading_type
      from ${s.tripLegs} tl
      where tl.trip_id = ${s.trips.id}
      order by tl.sequence desc
      limit 1
    )`,
    tradeDirection: s.shipments.tradeDirection,
    contactName: s.shipments.contactName,
    contactPhone: s.shipments.contactPhone,
    truckPlate: s.trucks.licensePlate,
    trailerPlate: s.trailers.licensePlate,
    containerPickupPortName: pickupPort.name,
    containerDropoffPortName: dropoffPort.name,
    containerFactoryName: containerFactory.name,
    // SIL-1091 (K3.103): the frozen label from the same source.
    containerFactoryNameSnapshot: s.shipmentContainers.factoryNameSnapshot,
    // Factory address is retained separately from the configured route name.
    containerFactoryAddress: containerFactory.address,
    // Blank-safe site label: operational_sites.short_name is notNull with ''
    // default, so a raw ?? fallback would never fire on unfilled rows.
    containerFactoryShortName: operationalName(containerFactory.shortName, containerFactory.name),
    // SIL-1319 — the lot-level live factory site and the trip's dispatch-frozen
    // label (MDN-13) close the last gaps of the name chain: the same live
    // catalog fallback resolveEffectiveFactoryName carries (Long Minh case
    // 2026-09-07: the site assigned while the frozen label columns stayed
    // empty). Frozen label leads the live join — a master-data rename never
    // leaks into a running trip.
    tripFactorySiteName: s.trips.factorySiteName,
    lotFactoryName: lotFactory.name,
    lotFactoryShortName: operationalName(lotFactory.shortName, lotFactory.name),
  }).from(s.trips)
    .innerJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.trips.fulfillmentId))
    .innerJoin(s.shipments, eq(s.shipments.id, s.shipmentFulfillments.shipmentId))
    .leftJoin(s.routes, eq(s.routes.id, s.trips.routeId))
    .leftJoin(s.shipmentContainers, eq(s.shipmentContainers.id, s.shipmentFulfillments.shipmentContainerId))
    .leftJoin(s.containerTypes, eq(s.containerTypes.id, s.shipmentContainers.containerTypeId))
    .leftJoin(s.trucks, eq(s.trucks.id, s.trips.truckId))
    .leftJoin(s.trailers, eq(s.trailers.id, s.trucks.currentTrailerId))
    .leftJoin(pickupPort, eq(pickupPort.id, s.shipmentContainers.pickupPortId))
    .leftJoin(dropoffPort, eq(dropoffPort.id, s.shipmentContainers.dropoffPortId))
    .leftJoin(containerFactory, eq(containerFactory.id, s.shipmentContainers.operationalSiteId))
    .leftJoin(lotFactory, eq(lotFactory.id, s.shipments.operationalSiteId))
    .where(and(
      eq(s.trips.driverId, driverId),
      isNull(s.trips.deletedAt),
      isNull(s.shipmentFulfillments.canceledAt),
      // Soft-deleted lots are purged from every other list surface; without
      // this the board still served cards for tombstoned shipments (staging:
      // 4 of a driver's 5 cards came from the QA-fixture purge, so the driver
      // saw purged lots they can no longer act on).
      isNull(s.shipments.deletedAt),
      // DRV-LIST-02 (card 347): cancelled trips belong in Lịch sử — they are
      // bucketed HISTORY below. The old filter dropped them from EVERY tab,
      // so the driver lost the record entirely.
      inArray(s.trips.status, ['CREATED', 'IN_TRANSIT', 'COMPLETED', 'CANCELED']),
      // SIL-1346/1320 — with a month scope on the wire, out-of-month rows die
      // in the query instead of after the payload loads. The scope is strict
      // for EVERY status: the chip claims one date range ("01/11 – 30/11"),
      // so no card from another month may ride along — not even a RUNNING
      // one (an earlier IN_TRANSIT exemption cited "SIL-822", which is an
      // unrelated /shipments-detail word-break bug; no rule keeps running
      // trips out of month scope — the month chip itself is the reachability
      // surface for an out-of-month trip).
      ...(scopeMonth ? [sql`${tripMonthSql} = ${scopeMonth}`] : []),
    ))
    .orderBy(desc(s.trips.plannedStartAt));

  const shipmentCardCounts = new Map<number, number>();
  for (const row of rows) {
    shipmentCardCounts.set(row.shipmentId, (shipmentCardCounts.get(row.shipmentId) ?? 0) + 1);
  }

  // Only IN_TRANSIT trips can possibly need the readiness check (CREATED
  // hasn't started; COMPLETED is already HISTORY) — skip the extra query for
  // everything else. The acknowledgement lookup shares the same filter: only
  // an IN_TRANSIT trip can carry an ORDER_RECEIVED milestone (recording it
  // is what flips CREATED → IN_TRANSIT on the driver path, and the
  // reassignment guard keeps accepted trips from changing drivers).
  const inTransitRows = rows.filter((row) => row.tripStatus === 'IN_TRANSIT');
  const evidenceByTripId = new Map<number, boolean>();
  await Promise.all(
    inTransitRows.map(async (row) => {
      const status = await getDriverCompletionEvidenceStatus(row.tripId);
      evidenceByTripId.set(row.tripId, status.ready);
    }),
  );
  const acknowledgedTripIds = new Set(
    inTransitRows.length === 0 ? [] : (await db.select({ tripId: s.driverProgressEvents.tripId })
      .from(s.driverProgressEvents)
      .where(and(
        inArray(s.driverProgressEvents.tripId, inTransitRows.map((row) => row.tripId)),
        eq(s.driverProgressEvents.eventType, 'ORDER_RECEIVED'),
      ))).map((row) => row.tripId),
  );

  // Ghép chuyến pairs (kẹp/kết-hợp): ACTIVE pairs drive grouping + tags. KẾT
  // HỢP additionally locks the second card until the first order is finished
  // (COMPLETED or evidence-ready). That signal is deliberately NOT the bucket:
  // an evidence-ready order is finished enough to start the next leg, while
  // its own card still belongs to Đã nhận until the trip is completed.
  const pairIds = [...new Set(rows.flatMap((row) => (row.activeTripPairId != null ? [row.activeTripPairId] : [])))];
  const pairById = new Map<number, { pairKind: string; status: string; firstTripId: number; secondTripId: number }>();
  if (pairIds.length > 0) {
    const pairRows = await db.select({
      id: s.tripPairs.id,
      pairKind: s.tripPairs.pairKind,
      status: s.tripPairs.status,
      firstTripId: s.tripPairs.firstTripId,
      secondTripId: s.tripPairs.secondTripId,
    }).from(s.tripPairs).where(inArray(s.tripPairs.id, pairIds));
    for (const pair of pairRows) pairById.set(pair.id, pair);
  }
  const statusByTripId = new Map(rows.map((row) => [row.tripId, row.tripStatus]));

  const cards: DriverJourneyCard[] = rows
    .filter((row): row is typeof row & { fulfillmentId: number } => row.fulfillmentId != null)
    .map((row) => {
      const pair = row.activeTripPairId != null ? pairById.get(row.activeTripPairId) : undefined;
      const pairActive = pair?.status === 'ACTIVE';
      const pairOrder = pairActive && row.activeTripPairOrder === 2 ? 2
        : pairActive && row.activeTripPairOrder === 1 ? 1
        : null;
      const firstTripId = pair?.firstTripId ?? null;
      // One delivery-stage chain shared with the driver detail and the CUS
      // ledger cell (delivery-stage.ts); stage 2 names the empty-container
      // return depot when it differs from the delivery point.
      // SIL-1399: the stored return-point address rides the snapshot so the
      // card's Hạ chip matches the detail row ('NEWEB, KCN ĐỒNG VĂN, HÀ
      // NAM') when the snapshot closes the chain.
      const deliverySiteName = readSnapshotDeliverySiteName(row.siteSnapshot);
      const pickupWarehouseName = readSnapshotPickupWarehouseName(row.siteSnapshot);
      const deliveryStage = resolveDeliveryStage(
        deliverySiteName,
        row.deliveryLocation,
        row.containerDropoffPortName,
        row.tradeDirection,
        readSnapshotDeliverySiteAddress(row.siteSnapshot),
      );
      // SIL-815 — the card's container strip = the trip's own containers, the
      // exact list the Chi tiết lệnh screen renders (listTripContainers grain:
      // id order, trip-local seal + weight + type). A trip with no typed
      // trip_containers rows falls back to the fulfillment-bound declared
      // container (the pre-OCR card's only source). Card 091026164520's
      // declared-payload law mirrors getDriverTripDetail: a single-cont trip
      // displays the declared weight; multi-cont trips show the trip-local
      // weights on BOTH surfaces, so list and detail match 100%.
      const tripContainers = (row.tripContainerList ?? []).map((entry) => ({
        containerNumber: entry.containerNumber,
        containerTypeName: entry.containerTypeName,
        sealNumber: entry.sealNumber,
        cargoWeightKg: entry.cargoWeightKg == null || entry.cargoWeightKg === ''
          ? null
          : String(Number(entry.cargoWeightKg)),
      }));
      const cardContainers: DriverJourneyCardContainer[] = tripContainers.length > 0
        ? tripContainers
        : [{
          containerNumber: row.containerNumber,
          containerTypeName: row.containerTypeName,
          sealNumber: row.sealNumber,
          cargoWeightKg: row.cargoWeightKg == null || row.cargoWeightKg === '' ? null : String(Number(row.cargoWeightKg)),
        }];
      const declaredPayload = row.cargoWeightKg == null || row.cargoWeightKg === '' ? null : String(Number(row.cargoWeightKg));
      if (cardContainers.length === 1 && declaredPayload != null) {
        cardContainers[0] = { ...cardContainers[0], cargoWeightKg: declaredPayload };
      }
      const leadContainer = cardContainers[0]!;
      return {
      fulfillmentId: row.fulfillmentId,
      tripId: row.tripId,
      shipmentId: row.shipmentId,
      tripCode: row.tripCode,
      shipmentCode: row.shipmentCode,
      blNumber: row.blNumber,
      bookingRef: row.bookingRef,
      isAdHoc: row.isAdHoc,
      bucket: bucketForStatus(
        row.tripStatus,
        acknowledgedTripIds.has(row.tripId),
      ),
      classification: row.dispatchClassification,
      linked: pairActive || (row.isCombined && (shipmentCardCounts.get(row.shipmentId) ?? 0) >= 2),
      pairId: pairActive && row.activeTripPairId != null ? row.activeTripPairId : null,
      pairKind: pairActive ? (pair!.pairKind as 'KEP' | 'KET_HOP') : null,
      pairOrder,
      // SIL-638 TC8 — the law is unit-pinned as driverBoardPairLocked
      // (trip-pair-rules.service); this site only assembles its facts.
      pairLocked: driverBoardPairLocked({
        pairStatus: pairActive ? pair!.status : null,
        pairKind: pairActive ? pair!.pairKind : null,
        pairOrder,
        hasFirstTrip: pairActive && firstTripId != null,
        firstTripStatus: pairActive && firstTripId != null
          ? statusByTripId.get(firstTripId) ?? null
          : null,
        firstEvidenceReady: pairActive && firstTripId != null
          && (evidenceByTripId.get(firstTripId) ?? false),
      }),
      scheduledAt: row.plannedStartAt?.toISOString() ?? null,
      historyAt: row.completedAt?.toISOString() ?? row.plannedStartAt?.toISOString() ?? `${row.departureDate}T00:00:00+07:00`,
      // SIL-1091 (K3.103): the frozen snapshot leads its live join — a
      // master-data rename never leaks into a running trip's card.
      // SIL-1319: the card runs the trip detail's FULL site-snapshot fallback
      // chain (delivery-stage.ts readers) — a factory or pickup known only
      // through the CUS site snapshot must not read as a name-less card while
      // the detail screen names it (wire parity law, SIL-815 lineage).
      factoryName: row.factoryName ?? (row.factoryNameSnapshot?.trim() || null) ?? deliverySiteName ?? row.containerFactoryName ?? row.tripFactorySiteName ?? row.lotFactoryName,
      factoryShortName: (row.containerFactoryNameSnapshot?.trim() || null) ?? row.containerFactoryShortName ?? row.factoryName ?? (row.factoryNameSnapshot?.trim() || null) ?? deliverySiteName ?? row.tripFactorySiteName ?? row.lotFactoryShortName,
      factoryAddress: row.containerFactoryAddress,
      loadingPortName: row.pickupLocation ?? pickupWarehouseName ?? row.containerPickupPortName,
      routeName: row.routeName,
      dropPortName: deliveryStage.deliveryName,
      // Trả-rỗng row is dead (ruling 2026-09-18): HẠ is the port itself, so
      // a second row naming the same place is the redundancy the user
      // already rejected.
      returnDepotName: deliveryStage.returnDepotName,
      containerNumber: leadContainer.containerNumber,
      containerTypeName: leadContainer.containerTypeName,
      sealNumber: leadContainer.sealNumber,
      // PG numeric arrives "15000.00" — display-ready form (Number → "15000");
      // null/blank passthrough stays null so the FE segment omits cleanly.
      cargoWeightKg: leadContainer.cargoWeightKg,
      containers: cardContainers,
      loadingType: row.loadingType,
      tradeDirection: row.tradeDirection,
      contactName: row.contactName,
      contactPhone: row.contactPhone,
      truckPlate: row.truckPlate,
      trailerPlate: row.trailerPlate,
      operationalNotes: row.containerNotes ?? (row.lotContainerCount <= 1 ? row.operationalNotes : null),
    };
  });

  const { items: tagRows } = await tagsPromise;
  return { items: cards, knownTagLabels: tagRows.map((tag) => tag.label) };
}
