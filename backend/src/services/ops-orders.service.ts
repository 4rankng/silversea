/**
 * Ops "Kế hoạch làm hàng" (docs/prd/OpsVanHanh.docx §3): company-wide shipment
 * list with per-user pins. SIL-843 (KH 15/11): "Ngày giao dự kiến" là bộ lọc
 * tùy chọn — date=null trả mọi lô đang hoạt động xuyên ngày; từ khóa tìm kiếm
 * luôn tra cứu xuyên ngày (bỏ điều kiện ngày khi có q).
 */
import { db } from '../db';
import * as s from '../db/schema';
import { operationalName } from '../db/master-data-name';
import { and, asc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { ApiError } from '../errors';

export interface OpsOrderItem {
  id: number;
  shipmentCode: string | null;
  status: string | null;
  tradeDirection: string | null;
  /** IMPORT → bl_number, EXPORT → booking_ref */
  billRef: string | null;
  customerName: string | null;
  routeName: string | null;
  pinned: boolean;
  pinnedAt: Date | null;
  containerCount: number;
  containerNumbers: string[];
  containerIds: number[];
  /** SIL-844 — EVERY container row of the lot (số đính kèm sau vẫn là cont):
   *  the expense picker hạch toán theo cont bằng id, không cần số đã cập nhật. */
  containers: Array<{ id: number; number: string | null }>;
}

export async function listOpsOrders(
  userId: number,
  date: string | null,
  search?: string,
): Promise<OpsOrderItem[]> {
  // SIL-843 — kính lúp tra cứu XUYÊN NGÀY (AC 15/11: tìm ra lô ngay, bất kể
  // ngày để trống hay đã chọn ngày khác): có từ khóa thì bỏ hẳn điều kiện
  // Ngày giao dự kiến. Không từ khóa: date=null ⇒ mọi lô đang hoạt động.
  const effectiveDate = search && search.trim() ? null : date;
  const conditions = [
    isNull(s.shipments.deletedAt),
    ne(s.shipments.status, 'CANCELED'),
    ...(effectiveDate ? [eq(s.shipments.expectedDeliveryDate, effectiveDate)] : []),
  ];

  if (search && search.trim()) {
    const needle = `%${search.trim()}%`;
    conditions.push(or(
      ilike(s.shipments.shipmentCode, needle),
      // SIL-495 — the column this page renders as "Bill / Booking" is
      // bl_number (IMPORT) / booking_ref (EXPORT); the search box
      // advertises "Bill/Booking · Khách hàng · Số cont", so both reference
      // columns must match (same shape as the dispatch planning search).
      ilike(s.shipments.blNumber, needle),
      ilike(s.shipments.bookingRef, needle),
      ilike(s.customers.name, needle),
      // SIL-1059 — the column now shows the operational SHORT name, so the
      // box that advertises "Khách hàng" must find the customer by the very
      // name the operator reads on screen ('Long Minh'), not only by the
      // legal name.
      ilike(s.customers.shortName, needle),
      // Container-number search through a correlated exists — avoids a join
      // that would fan out rows before the page is assembled.
      sql`exists (select 1 from ${s.shipmentContainers} sc
        where sc.shipment_id = ${s.shipments.id}
          and sc.container_number ilike ${needle})`,
    )!);
  }

  const rows = await db
    .select({
      id: s.shipments.id,
      shipmentCode: s.shipments.shipmentCode,
      status: s.shipments.status,
      cargoMode: s.shipments.cargoMode,
      packageCount: s.shipments.packageCount,
      tradeDirection: s.shipments.tradeDirection,
      billRef: sql<string | null>`case when ${s.shipments.tradeDirection} = 'IMPORT'
        then ${s.shipments.blNumber} else ${s.shipments.bookingRef} end`,
      // SIL-1059 — the KHÁCH HÀNG column reads the house short-name law
      // (customers.shortName over the legal name), the same projection SIL-877
      // gave the phơi-phiếu board and SIL-895 gave the accountant board. The
      // raw legal name printed whole ("CÔNG TY TNHH … LONG MINH") and squeezed
      // the Bill/Booking column off the plan list.
      customerName: operationalName(s.customers.shortName, s.customers.name),
      // CUS-semantics route display on a shipment-grained page: the lot's
      // DISTINCT container routes (joined ' · ') when any container is routed
      // — the common FCL case — falling back to the shipment route (LCL and
      // legacy). Container NULL routes contribute no empty token. Scalar
      // subquery: no join fan-out on the paginated ops list (same shape as
      // the container-number search above).
      routeName: sql<string | null>`coalesce(
        (select string_agg(distinct r.name, ' · ' order by r.name)
           from ${s.shipmentContainers} sc
           join ${s.routes} r on r.id = sc.route_id
          where sc.shipment_id = ${s.shipments.id}
            and sc.route_id is not null),
        ${s.routes.name}
      )`,
      pinnedAt: s.userShipmentPins.pinnedAt,
    })
    .from(s.shipments)
    .leftJoin(s.customers, eq(s.customers.id, s.shipments.customerId))
    .leftJoin(s.routes, eq(s.routes.id, s.shipments.routeId))
    .leftJoin(
      s.userShipmentPins,
      and(
        eq(s.userShipmentPins.shipmentId, s.shipments.id),
        eq(s.userShipmentPins.userId, userId),
      ),
    )
    .where(and(...conditions))
    // Pinned rows float to the top, newest pin first; NULLS LAST keeps unpinned
    // rows below without a separate sort key.
    .orderBy(sql`${s.userShipmentPins.pinnedAt} desc nulls last`, asc(s.shipments.shipmentCode));

  if (rows.length === 0) return [];

  const containers = await db
    .select({
      id: s.shipmentContainers.id,
      shipmentId: s.shipmentContainers.shipmentId,
      containerNumber: s.shipmentContainers.containerNumber,
    })
    .from(s.shipmentContainers)
    // Deterministic order: the picker's "Cont 1 (chưa có số)" ordinals and the
    // id↔number zip both read this list.
    .orderBy(asc(s.shipmentContainers.id))
    .where(inArray(
      s.shipmentContainers.shipmentId,
      rows.map((row) => row.id),
    ));

  const byShipment = new Map<number, Array<{ id: number; number: string | null }>>();
  for (const container of containers) {
    const bucket = byShipment.get(container.shipmentId) ?? [];
    bucket.push({ id: container.id, number: container.containerNumber });
    byShipment.set(container.shipmentId, bucket);
  }

  // SIL-1494 (UX-08) — the expense form must show the lock outcome BEFORE
  // entry: one grouped read of active accounting locks for the page's lots.
  const shipmentIds = rows.map((row) => row.id);
  const lockedShipmentIds = new Set<number>(
    shipmentIds.length === 0 ? [] : (await db
      .select({ shipmentId: s.shipmentAccountingLocks.shipmentId })
      .from(s.shipmentAccountingLocks)
      .where(and(
        inArray(s.shipmentAccountingLocks.shipmentId, shipmentIds),
        isNull(s.shipmentAccountingLocks.releasedAt),
      ))
    ).map((row) => row.shipmentId),
  );

  // SIL-1494 QA retest 02/12 — the accounting lock is not the only 409: an
  // active LOT cost lock rejects every ops expense write with the shared
  // message (assertShipmentCostUnlocked). Surface it on the same item so the
  // modal can gate banner + Save before entry, exactly like accountingLocked.
  const costLockedShipmentIds = new Set<number>(
    shipmentIds.length === 0 ? [] : (await db
      .select({ shipmentId: s.shipmentCostLocks.shipmentId })
      .from(s.shipmentCostLocks)
      .where(and(
        inArray(s.shipmentCostLocks.shipmentId, shipmentIds),
        isNull(s.shipmentCostLocks.unlockedAt),
      ))
    ).map((row) => row.shipmentId),
  );

  return rows.map((row) => {
    // id↔number pairs stay aligned; only numbered vỏ enter the two projected
    // arrays so the expense form's value/label zip can never mispair.
    const numbered = (byShipment.get(row.id) ?? []).filter(
      (pair): pair is { id: number; number: string } => pair.number != null,
    );
    return {
      id: row.id,
      shipmentCode: row.shipmentCode,
      status: row.status,
      tradeDirection: row.tradeDirection,
      billRef: row.billRef,
      customerName: row.customerName,
      routeName: row.routeName,
      pinned: row.pinnedAt != null,
      pinnedAt: row.pinnedAt,
      // SIL-601 (id 702): one LCL lot ≡ 1-cont lot — the count reads 1 (never
      // the 0 its empty numbered rows produce). FCL keeps the numbered count.
      containerCount: row.cargoMode === 'LCL' ? 1 : numbered.length,
      containerNumbers: numbered.map((pair) => pair.number),
      containerIds: numbered.map((pair) => pair.id),
      // SIL-844 (id 973) — picker data: EVERY container row, số hay chưa. The
      // old projection (containerIds/containerNumbers) stays numbered-only so
      // the "Cont" table cell keeps its SIL-601 display law.
      containers: (byShipment.get(row.id) ?? []).map(
        (pair) => ({ id: pair.id, number: pair.number }),
      ),
      cargoMode: row.cargoMode,
      packageCount: row.packageCount,
      accountingLocked: lockedShipmentIds.has(row.id),
      costLocked: costLockedShipmentIds.has(row.id),
    };
  });
}

/**
 * Set (or clear) the caller's personal pin on a shipment. PUT semantics — a
 * replayed request converges on the requested state instead of flipping it;
 * re-pinning refreshes pinned_at so the newest pin stays on top.
 */
export async function setShipmentPin(
  userId: number,
  shipmentId: number,
  pinned: boolean,
): Promise<{ pinned: boolean }> {
  const [shipment] = await db
    .select({ id: s.shipments.id })
    .from(s.shipments)
    .where(and(eq(s.shipments.id, shipmentId), isNull(s.shipments.deletedAt)))
    .limit(1);
  if (!shipment) throw new ApiError(404, 'Không tìm thấy lô hàng');

  if (!pinned) {
    await db.delete(s.userShipmentPins).where(and(
      eq(s.userShipmentPins.userId, userId),
      eq(s.userShipmentPins.shipmentId, shipmentId),
    ));
    return { pinned: false };
  }
  await db
    .insert(s.userShipmentPins)
    .values({ userId, shipmentId, pinnedAt: new Date() })
    .onConflictDoUpdate({
      target: [s.userShipmentPins.userId, s.userShipmentPins.shipmentId],
      set: { pinnedAt: new Date() },
    });
  return { pinned: true };
}
