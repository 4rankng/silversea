/**
 * CUS shipment workspace — write commands.
 *
 * The container-line update command (`updateCusShipmentContainerLine`) plus
 * its write-side helpers: workspace writer gate, catalog validity asserts,
 * inline external-carrier/vehicle creation, and operational-site/port record
 * loading. Read models, formatting helpers, and SQL fragment builders come
 * from `cus-shipment-workspace-reads.service.ts` — writes → reads only,
 * never the reverse.
 */
import {
  Role,
  ShipmentStatus,
  canonicalShipmentStatus,
  normalizeContainerNumber,
  validateContainerNumber,
  type ShipmentCusContainerLineUpdateInput,
  type ShipmentCusContainerLineUpdateResult,
  type ShipmentCusContainerAddInput,
  type ShipmentCusContainerAddResult,
  type ShipmentCusContainerRemoveInput,
  type ShipmentCusContainerRemoveResult,
  type ShipmentCusContainerAppointmentCopyInput,
  type ShipmentCusContainerAppointmentCopyResult,
  type ShipmentCusContainerDeclarationCopyInput,
  type ShipmentCusContainerDeclarationCopyResult,
} from '@tingting/shared';
import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';

import { runInTx } from '../lib/tx';
import { cacheInvalidate } from '../lib/redis';
import * as s from '../db/schema';
import { CARGO_MODE } from '../db/schema';
import { ApiError } from '../errors';
import type { AuthUser } from '../middleware/auth';
import type { Tx } from './trip-shared';
import { createFulfillmentForAddedContainer, ensureShipmentFulfillmentsInTx, operationalSiteSnapshot } from './shipment-fulfillment.service';
import { resolveAddedContainerCarrierPlan, type ResolvedCarrierPlan } from './added-container-carrier-plan';
import { ensureReadyShipmentHandoff } from './shipment-intake.service';
import { listShipmentDeclarations, syncDeclarationOntoEmptyContainers } from './shipment-documents.service';
import { lockApplicationOwnedUniqueness } from './application-owned-uniqueness.service';
import { assertShipmentAccountingUnlocked } from './shipment-accounting-lock.service';
import { assertShipmentDeclarationEditableByCostLock } from './shipment-cost-lock.service';
import { lockShipmentFreightRate } from './freight-rate-snapshot-lifecycle.service';
import { CUSTOMER_OPERATIONAL_NAME, buildWorkspaceDetail, deriveTransportDateFromContainerAppointments, formatPlate, loadShipmentRow, normalizeCarrierName, normalizePlate, trimOrNull, type ShipmentFulfillmentRow } from './cus-shipment-workspace-reads.service';
import { assertContainerDeclarationNumberAvailable, operationalSiteDisplayLabel } from './shipment-lifecycle-shared.service';
import { syncTripSnapshotIdentityFromShipmentContainer } from './shipment-containers.service';
import { upsertTripCarrierInfo } from './trip-composite.service';
import { driverChangesAfterAcknowledgement, tripHasDriverAcknowledgement } from './trip-lifecycle-ops.service';

function requireWorkspaceWriter(actor: AuthUser) {
  if (
    actor.role !== Role.ADMIN
    && actor.role !== Role.MANAGER
    && actor.role !== Role.CUS
    && actor.role !== Role.DISPATCHER
  ) {
    throw new ApiError(403, 'Chỉ Quản trị, Giám đốc, CUS hoặc Điều vận được cập nhật dòng container trong workspace này.');
  }
}

/** Per-container tờ khai writes (the container-line command) — SIL-551
 *  (id 624, accepted scope 28/10) opens the per-cont field to Điều vận:
 *  the ticket's Expected (dispatch-detail cell click-to-edit saves for the
 *  dispatcher) supersedes the role sentence of card 261013200312 for THIS
 *  command. The LOT-level declarationNumber field keeps its FB-005 law
 *  (CUS/Quản trị/Quản lý — `shipmentFieldAccess.declarationNumber`), so
 *  lot-level quick-edit stays where it was; DISPATCHER keeps the rest of the
 *  container-line command exactly as before. */
function requireContainerDeclarationWriter(actor: AuthUser) {
  if (
    actor.role !== Role.ADMIN
    && actor.role !== Role.MANAGER
    && actor.role !== Role.CUS
    && actor.role !== Role.DISPATCHER
  ) {
    throw new ApiError(403, 'Chỉ CUS, Quản trị, Quản lý hoặc Điều vận được cập nhật tờ khai.');
  }
}

async function assertActiveContainerType(containerTypeId: number, tx: Tx) {
  const [row] = await tx.select({ id: s.containerTypes.id }).from(s.containerTypes)
    .where(and(eq(s.containerTypes.id, containerTypeId), isNull(s.containerTypes.deletedAt)))
    .limit(1);
  if (!row) throw new ApiError(409, 'Loại container không còn hiệu lực.');
}

async function assertActiveContainerRoute(routeId: number, tx: Tx) {
  const [row] = await tx.select({ id: s.routes.id }).from(s.routes)
    .where(and(eq(s.routes.id, routeId), isNull(s.routes.deletedAt)))
    .limit(1);
  if (!row) throw new ApiError(409, 'Tuyến đường container không còn hiệu lực.');
}


async function loadExternalCarrier(
  carrierId: number,
  tx: Tx,
) {
  const [carrier] = await tx.select({
    id: s.customers.id,
    name: CUSTOMER_OPERATIONAL_NAME,
    isCarrier: s.customers.isCarrier,
    status: s.customers.status,
    deletedAt: s.customers.deletedAt,
  }).from(s.customers).where(eq(s.customers.id, carrierId)).limit(1);
  if (!carrier || carrier.deletedAt != null || carrier.status !== 'ACTIVE' || !carrier.isCarrier) {
    throw new ApiError(409, 'Nhà xe không còn hiệu lực.');
  }
  return carrier;
}

async function loadCarrierVehicle(
  carrierId: number,
  vehicleId: number,
  tx: Tx,
) {
  const [vehicle] = await tx.select({
    id: s.carrierFleetVehicles.id,
    carrierId: s.carrierFleetVehicles.carrierId,
    licensePlate: s.carrierFleetVehicles.licensePlate,
  }).from(s.carrierFleetVehicles)
    .where(and(
      eq(s.carrierFleetVehicles.id, vehicleId),
      eq(s.carrierFleetVehicles.carrierId, carrierId),
      eq(s.carrierFleetVehicles.isActive, true),
      isNull(s.carrierFleetVehicles.deletedAt),
    ))
    .limit(1)
    .for('update');
  if (!vehicle) throw new ApiError(409, 'Xe nhà xe không còn hiệu lực hoặc không thuộc nhà xe đã chọn.');
  return vehicle;
}

async function resolveInlineExternalCarrier(
  input: { name: string; plateNumber: string },
  actor: AuthUser,
  tx: Tx,
) {
  const normalizedCarrierName = normalizeCarrierName(input.name);
  const displayCarrierName = trimOrNull(input.name);
  if (displayCarrierName == null) {
    throw new ApiError(400, 'Tên nhà xe là bắt buộc.');
  }
  const licensePlate = formatPlate(input.plateNumber);
  const normalizedPlate = normalizePlate(input.plateNumber);
  if (normalizedPlate.length < 5) {
    throw new ApiError(400, 'Biển số xe không hợp lệ.');
  }

  await lockApplicationOwnedUniqueness(tx, 'cus-inline-carrier', [normalizedCarrierName]);

  const [matchedCarrier] = await tx.select({
    id: s.customers.id,
    name: CUSTOMER_OPERATIONAL_NAME,
    status: s.customers.status,
    isCarrier: s.customers.isCarrier,
    deletedAt: s.customers.deletedAt,
  }).from(s.customers)
    .where(or(
      sql`lower(btrim(${CUSTOMER_OPERATIONAL_NAME})) = ${normalizedCarrierName}`,
      sql`lower(btrim(${s.customers.name})) = ${normalizedCarrierName}`,
    ))
    .limit(1)
    .for('update');

  if (matchedCarrier && (matchedCarrier.deletedAt != null || matchedCarrier.status !== 'ACTIVE' || !matchedCarrier.isCarrier)) {
    throw new ApiError(409, 'Tên nhà xe đã tồn tại nhưng không ở trạng thái nhà xe hoạt động.');
  }

  let carrier = matchedCarrier ?? null;
  // True when this call minted a brand-new carrier row — the caller busts the
  // bootstrap catalog cache post-commit so carrier dropdowns see it without a
  // page reload (2026-09-09 customer report: the carrier showed in the lists
  // but never appeared in the "Chọn nhà xe" dropdown).
  const createdNewCarrier = carrier == null;
  if (carrier == null) {
    [carrier] = await tx.insert(s.customers).values({
      name: displayCarrierName,
      shortName: displayCarrierName,
      status: 'ACTIVE',
      isCarrier: true,
    }).onConflictDoNothing().returning({
      id: s.customers.id,
      name: CUSTOMER_OPERATIONAL_NAME,
      status: s.customers.status,
      isCarrier: s.customers.isCarrier,
      deletedAt: s.customers.deletedAt,
    });
    if (!carrier) {
      [carrier] = await tx.select({
        id: s.customers.id,
        name: CUSTOMER_OPERATIONAL_NAME,
        status: s.customers.status,
        isCarrier: s.customers.isCarrier,
        deletedAt: s.customers.deletedAt,
      }).from(s.customers)
        .where(or(
          sql`lower(btrim(${CUSTOMER_OPERATIONAL_NAME})) = ${normalizedCarrierName}`,
          sql`lower(btrim(${s.customers.name})) = ${normalizedCarrierName}`,
        ))
        .limit(1)
        .for('update');
      if (!carrier || carrier.deletedAt != null || carrier.status !== 'ACTIVE' || !carrier.isCarrier) {
        throw new ApiError(409, 'Tên nhà xe vừa được dùng bởi bản ghi không hợp lệ cho workspace.');
      }
    }
  }

  await lockApplicationOwnedUniqueness(tx, 'cus-inline-carrier-vehicle', [carrier.id, normalizedPlate]);

  const matchingVehicles = await tx.select({
    id: s.carrierFleetVehicles.id,
    licensePlate: s.carrierFleetVehicles.licensePlate,
    isActive: s.carrierFleetVehicles.isActive,
    deletedAt: s.carrierFleetVehicles.deletedAt,
  }).from(s.carrierFleetVehicles)
    .where(and(
      eq(s.carrierFleetVehicles.carrierId, carrier.id),
      eq(s.carrierFleetVehicles.normalizedPlate, normalizedPlate),
    ))
    .for('update');

  const blockedVehicle = matchingVehicles.find((vehicle) => (
    vehicle.deletedAt != null || vehicle.isActive !== true
  ));
  if (blockedVehicle) {
    throw new ApiError(
      409,
      'Biển số nhà xe đã tồn tại nhưng không còn hiệu lực. Vui lòng liên hệ ADMIN hoặc Quản lý để xử lý danh mục xe.',
    );
  }

  const activeVehicles = matchingVehicles.filter((vehicle) => (
    vehicle.deletedAt == null && vehicle.isActive === true
  ));
  if (activeVehicles.length > 1) {
    throw new ApiError(
      409,
      'Biển số nhà xe đang có dữ liệu trùng lặp trong danh mục. Vui lòng liên hệ ADMIN hoặc Quản lý để xử lý trước khi tiếp tục.',
    );
  }

  const existingVehicle = activeVehicles[0] ?? null;
  if (existingVehicle) {
    if (existingVehicle.licensePlate !== licensePlate) {
      throw new ApiError(
        409,
        'Biển số nhà xe đã tồn tại với định dạng khác trong danh mục hoạt động. Vui lòng chọn xe hiện có hoặc liên hệ ADMIN hoặc Quản lý để cập nhật.',
      );
    }
    return {
      carrierId: carrier.id,
      carrierVehicleId: existingVehicle.id,
      plateNumber: licensePlate,
      createdNewCarrier,
    };
  }

  let [vehicle] = await tx.insert(s.carrierFleetVehicles).values({
    carrierId: carrier.id,
    licensePlate,
    normalizedPlate,
    isActive: true,
    createdBy: actor.userId,
    updatedBy: actor.userId,
  }).onConflictDoNothing().returning({
    id: s.carrierFleetVehicles.id,
  });
  if (!vehicle) {
    const rows = await tx.select({
      id: s.carrierFleetVehicles.id,
      licensePlate: s.carrierFleetVehicles.licensePlate,
      isActive: s.carrierFleetVehicles.isActive,
      deletedAt: s.carrierFleetVehicles.deletedAt,
    }).from(s.carrierFleetVehicles)
      .where(and(
        eq(s.carrierFleetVehicles.carrierId, carrier.id),
        eq(s.carrierFleetVehicles.normalizedPlate, normalizedPlate),
      ))
      .limit(2)
      .for('update');

    const blocked = rows.find((row) => row.deletedAt != null || row.isActive !== true);
    if (blocked) {
      throw new ApiError(
        409,
        'Biển số nhà xe đã tồn tại nhưng không còn hiệu lực. Vui lòng liên hệ ADMIN hoặc Quản lý để xử lý danh mục xe.',
      );
    }
    const active = rows.filter((row) => row.deletedAt == null && row.isActive === true);
    if (active.length === 1 && active[0]!.licensePlate === licensePlate) {
      vehicle = { id: active[0]!.id };
    } else {
      throw new ApiError(
        409,
        'Biển số nhà xe đã tồn tại trong danh mục hoạt động. Vui lòng chọn xe hiện có hoặc liên hệ ADMIN hoặc Quản lý để xử lý.',
      );
    }
  }

  return {
    carrierId: carrier.id,
    carrierVehicleId: vehicle.id,
    plateNumber: licensePlate,
    createdNewCarrier,
  };
}

export async function updateCusShipmentContainerLine(args: {
  shipmentId: number;
  containerId: number;
  input: ShipmentCusContainerLineUpdateInput;
  actor: AuthUser;
  transaction?: Tx;
}): Promise<ShipmentCusContainerLineUpdateResult> {
  requireWorkspaceWriter(args.actor);

  // Set inside `execute` when the inline "Thêm nhà xe" path minted a new
  // carrier row; the bootstrap cache bust below runs after the transaction
  // resolves. Plain `let` (not state) — the closure writes it, the outer
  // scope reads it once runInTx settles.
  let createdInlineCarrier = false;

  const execute = async (tx: Tx) => {
    const shipment = await assertShipmentAccountingUnlocked(tx, args.shipmentId);
    // Terminal lots refuse workspace container edits, matching the dispatch
    // plan-save guard ("Lô hàng đã kết thúc"): a COMPLETED/CANCELED lot is
    // closed for business edits everywhere, not just on the dispatch side.
    if (canonicalShipmentStatus(shipment.status) === 'COMPLETED' || canonicalShipmentStatus(shipment.status) === 'CANCELED') {
      throw new ApiError(409, 'Lô hàng đã kết thúc, không thể cập nhật dòng container.');
    }
    if (shipment.version !== args.input.expectedShipmentVersion) {
      throw new ApiError(409, 'Lô hàng vừa thay đổi. Vui lòng tải lại trước khi cập nhật dòng container.');
    }

    const [container] = await tx.select().from(s.shipmentContainers)
      .where(and(
        eq(s.shipmentContainers.id, args.containerId),
        eq(s.shipmentContainers.shipmentId, args.shipmentId),
      ))
      .limit(1)
      .for('update');
    if (!container) throw new ApiError(404, 'Không tìm thấy container của lô hàng.');

    // Historical intake rows can predate the explicit shipment cargo-mode
    // field while already owning real container records. A container-scoped
    // write is unambiguously FCL (LCL is forbidden from owning containers), so
    // repair only that legacy null case inside this locked transaction before
    // creating its canonical fulfillment. Explicit FCL/LCL values still flow
    // through the strict decomposition checks unchanged.
    const repairedLegacyCargoMode = shipment.cargoMode == null;
    if (repairedLegacyCargoMode) {
      await tx.update(s.shipments).set({ cargoMode: 'FCL' })
        .where(eq(s.shipments.id, shipment.id));
      shipment.cargoMode = 'FCL';
    }

    let fulfillment: ShipmentFulfillmentRow | null = (await tx.select().from(s.shipmentFulfillments)
      .where(and(
        eq(s.shipmentFulfillments.shipmentId, args.shipmentId),
        eq(s.shipmentFulfillments.shipmentContainerId, args.containerId),
        isNull(s.shipmentFulfillments.canceledAt),
      ))
      .limit(1)
      .for('update'))[0] ?? null;
    if (!fulfillment) {
      const ensured = await ensureShipmentFulfillmentsInTx(tx, {
        shipmentId: args.shipmentId,
        actorId: args.actor.userId,
        allowClerkIntake: true,
      });
      fulfillment = ensured.find((row) => row.shipmentContainerId === args.containerId) ?? null;
    }
    if (!fulfillment) {
      throw new ApiError(409, 'Container chưa có tác vụ thực hiện chuẩn hóa để cập nhật từ workspace.');
    }

    const [trip] = await tx.select().from(s.trips)
      .where(and(
        eq(s.trips.fulfillmentId, fulfillment.id),
        isNull(s.trips.deletedAt),
        ne(s.trips.status, 'CANCELED'),
      ))
      .limit(1)
      .for('update');

    // Linked-trip guard is VALUE-aware: it fires only when a guarded
    // operational field would actually change. Presence alone must not block
    // — the CUS container dialog submits the full spec set on every save, so
    // a number-only edit rides alongside unchanged type/weight echoes, and
    // the container NUMBER itself is identity, not an operational parameter
    // a trip schedules around (it stays writable with format + in-lot
    // duplicate validation). Each comparison mirrors the write-block below
    // so the guard blocks exactly the writes that would land.
    const appointmentChanged = args.input.customerAppointmentAt !== undefined && (
      (args.input.customerAppointmentAt == null) !== (container.customerAppointmentAt == null)
      || (
        args.input.customerAppointmentAt != null
        && container.customerAppointmentAt != null
        && new Date(args.input.customerAppointmentAt).getTime() !== container.customerAppointmentAt.getTime()
      )
    );
    const currentFactoryId = container.operationalSiteId ?? shipment.operationalSiteId ?? null;
    // Clearing an override restores the shipment factory, matching the read
    // projection; it does not hide an inherited factory behind a null value.
    const nextFactoryId = args.input.operationalSiteId ?? shipment.operationalSiteId ?? null;
    const factoryChanged = args.input.operationalSiteId !== undefined && nextFactoryId !== currentFactoryId;
    const requestedOperationalMutation = (
      factoryChanged
      || (args.input.containerTypeId !== undefined && args.input.containerTypeId !== container.containerTypeId)
      // SIL-644 (id 749): cargo measures do not invalidate the trip plan —
      // they are the exact input the Phát lệnh price computation needs, and
      // the assignment window (trip still CREATED) is where they are entered.
      // Only an ISSUED trip (left CREATED) locks them, same law as the
      // container reconcile guard.
      || (trip != null && trip.status !== 'CREATED'
        && args.input.cargoWeightKg !== undefined && args.input.cargoWeightKg !== container.cargoWeightKg)
      || (trip != null && trip.status !== 'CREATED'
        && args.input.cargoVolumeCbm !== undefined && args.input.cargoVolumeCbm !== container.cargoVolumeCbm)
      || (args.input.routeId !== undefined && args.input.routeId !== container.routeId)
      // Card 20261005_358 decision (a): lift/dropoff PORTS are backfillable
      // after dispatch — the Kẹp pair validation needs them and the ports
      // firm up closer to pickup — so they no longer trip this denial. The
      // port write path below already validates against the active catalog
      // and realigns the fulfillment snapshot. routeId stays gated: the
      // trip's legs and pricing derive from it.
      || appointmentChanged
      || (args.input.carrierType !== undefined && args.input.carrierType !== fulfillment.plannedCarrierType)
      || (args.input.externalCarrierId !== undefined && args.input.externalCarrierId !== fulfillment.plannedExternalCarrierId)
      || (args.input.externalCarrierVehicleId !== undefined && args.input.externalCarrierVehicleId !== fulfillment.plannedExternalCarrierVehicleId)
      || (args.input.plateNumber !== undefined && trimOrNull(args.input.plateNumber) !== fulfillment.plannedVehiclePlateNumber)
      || args.input.newExternalCarrier != null
    );
    if (trip && requestedOperationalMutation) {
      // Business keys only — never fabricate an id-derived label.
      const tripLabel = trip.tripCode || '—';
      throw new ApiError(409, `Container đã gắn chuyến xe (${tripLabel}). Vui lòng đổi lịch trên chuyến xe hoặc gỡ phân xe trước khi sửa.`);
    }
    // Approval workflow parked (customer undecided 2026-09-08): container
    // edits apply directly after handoff. The live-trip denial above stays
    // the strictest gate — schedule changes for a tripped container belong
    // to its trip. Reinstate governed routing here when the customer signs
    // off on an approval process.

    let touched = repairedLegacyCargoMode;
    const now = new Date();

    if (factoryChanged) {
      const [factory] = nextFactoryId == null ? [] : await tx.select().from(s.operationalSites)
        .where(and(
          eq(s.operationalSites.id, nextFactoryId),
          ...(shipment.customerId != null ? [eq(s.operationalSites.customerId, shipment.customerId)] : []),
          eq(s.operationalSites.siteType, 'FACTORY'),
          eq(s.operationalSites.isActive, true),
          isNull(s.operationalSites.deletedAt),
        )).limit(1).for('share');
      if (nextFactoryId != null && !factory) {
        throw new ApiError(409, 'Nhà máy không còn hoạt động hoặc không thuộc khách hàng của lô hàng.');
      }
      const factoryRouteId = factory?.routeId;
      if (factoryRouteId != null) {
        await assertActiveContainerRoute(factoryRouteId, tx);
        if (args.input.routeId !== undefined && args.input.routeId !== factoryRouteId) {
          throw new ApiError(409, 'Tuyến đường phải khớp với nhà máy vừa chọn. Vui lòng tải lại lựa chọn nhà máy.');
        }
      }
      await tx.update(s.shipmentContainers).set({
        operationalSiteId: args.input.operationalSiteId ?? null,
        // SIL-1091 (K3.103): freeze the label with the reference — the lot
        // keeps this name when the master row is renamed later.
        factoryNameSnapshot: factory ? operationalSiteDisplayLabel(factory) : null,
        ...(factoryRouteId != null ? { routeId: factoryRouteId } : {}),
        updatedAt: now,
      }).where(eq(s.shipmentContainers.id, container.id));
      if (factoryRouteId != null) container.routeId = factoryRouteId;
      // A planned fulfillment must carry the newly selected factory into the
      // dispatch/driver projections. Running trips remain protected above.
      fulfillment.siteSnapshot = {
        ...((fulfillment.siteSnapshot ?? {}) as Record<string, unknown>),
        deliverySite: factory ? operationalSiteSnapshot(factory) : null,
      };
      fulfillment.version += 1;
      await tx.update(s.shipmentFulfillments).set({
        siteSnapshot: fulfillment.siteSnapshot,
        version: fulfillment.version,
        sourceShipmentVersion: shipment.version + 1,
        updatedAt: now,
      }).where(eq(s.shipmentFulfillments.id, fulfillment.id));
      touched = true;
    }

    if (!factoryChanged && args.input.operationalSiteId === null && container.operationalSiteId != null) {
      // The explicit override can equal today's parent factory. Still clear
      // it so a future parent change is inherited — and clear the frozen
      // label with it: the snapshot always follows the reference (SIL-1091).
      await tx.update(s.shipmentContainers).set({ operationalSiteId: null, factoryNameSnapshot: null, updatedAt: now })
        .where(eq(s.shipmentContainers.id, container.id));
      touched = true;
    }

    if (args.input.containerNumber !== undefined) {
      const requestedContainerNumber = trimOrNull(args.input.containerNumber);
      const nextContainerNumber = requestedContainerNumber == null
        ? null
        : normalizeContainerNumber(requestedContainerNumber);
      if (nextContainerNumber !== container.containerNumber) {
        if (nextContainerNumber != null) {
          const [valid, message] = validateContainerNumber(nextContainerNumber);
          if (!valid) throw new ApiError(400, `Số container "${nextContainerNumber}" không hợp lệ: ${message}`);
          const shipmentContainers = await tx.select({
            id: s.shipmentContainers.id,
            containerNumber: s.shipmentContainers.containerNumber,
          }).from(s.shipmentContainers)
            .where(eq(s.shipmentContainers.shipmentId, args.shipmentId))
            .for('update');
          const duplicate = shipmentContainers.some((candidate) => (
            candidate.id !== container.id
            && candidate.containerNumber != null
            && normalizeContainerNumber(candidate.containerNumber) === nextContainerNumber
          ));
          if (duplicate) {
            throw new ApiError(400, `Số container "${nextContainerNumber}" đã tồn tại trong lô hàng.`);
          }
        }
        await tx.update(s.shipmentContainers).set({
          containerNumber: nextContainerNumber,
          updatedAt: now,
        }).where(eq(s.shipmentContainers.id, container.id));
        touched = true;
        // SIL-653 (id 760) — identity bridge (ĐV/CUS → lái xe): the number
        // the office saves must reach the trip snapshot the driver app
        // reads, or the driver stays on "CHƯA CÓ SỐ CONT" after Phát lệnh.
        // Diff-guarded upstream (this block only runs on an actual change);
        // a no-op when the container has no trip snapshot rows yet.
        await syncTripSnapshotIdentityFromShipmentContainer(tx, container.id, {
          containerNumber: nextContainerNumber,
        });
      }
    }

    // Card 261013200312: per-container tờ khai. A document reference, not an
    // operational parameter a trip schedules around (customs numbers routinely
    // finalize after dispatch), so it deliberately stays OUT of
    // requestedOperationalMutation above — same reasoning as the container
    // number identity exemption. Role gate mirrors the fieldAccess rule.
    // Card 171026122100 (FB-109) auto-copy law — Owner ruling 26/10
    // (SIL-498 QA fail, lot 257): a NON-EMPTY save auto-copies the number
    // onto the lot's STILL-EMPTY containers inside this same transaction and
    // reports the written siblings for the save's toast. The fan-out covers
    // EMPTY siblings ONLY: a sibling holding ANY number — including the
    // number this save replaces — keeps it. After the creation fan-out every
    // row is a copy of the first number, so the retired "số-cũ đi theo"
    // drag (SIL-184, card 261022095235a) normalized the WHOLE lot on every
    // edit and made per-cont divergence unreachable (QA: lot 257 sửa dòng
    // 3 = TK3 → cả 3 dòng thành TK3; mong muốn: 2 dòng khác tờ khai → sửa 1
    // dòng không đụng dòng kia). A clear stays local — one backspace must
    // never wipe the lot's document numbers wholesale.
    let declarationSyncedContainerIds: number[] | null = null;
    if (args.input.declarationNumber !== undefined) {
      requireContainerDeclarationWriter(args.actor);
      // SIL-789 (KB Ch3 §3.4.3): the Chốt-giá-bán accounting lock freezes
      // tờ khai — the QA 10/11 repro (lot locked, save 200, DECL written)
      // rode exactly this gap. Blocked AT THE SOURCE, never UI-only.
      await assertShipmentDeclarationEditableByCostLock(tx, args.shipmentId);
      const nextDeclarationNumber = trimOrNull(args.input.declarationNumber);
      if (nextDeclarationNumber !== container.declarationNumber) {
        if (nextDeclarationNumber != null) {
          await assertContainerDeclarationNumberAvailable(tx, args.shipmentId, nextDeclarationNumber);
        }
        await tx.update(s.shipmentContainers).set({
          declarationNumber: nextDeclarationNumber,
          updatedAt: now,
        }).where(eq(s.shipmentContainers.id, container.id));
        touched = true;
        if (nextDeclarationNumber != null) {
          // Same-lot repeats are legal (the copy affordance's whole point), so
          // the siblings need no cross-lot availability re-check — the number
          // was just validated for THIS lot. The sibling predicate is the
          // FB-109 empty-only lane: divergence (any non-empty sibling value)
          // is never overwritten and a clear never fans out.
          const syncedSiblings = await tx.update(s.shipmentContainers).set({
            declarationNumber: nextDeclarationNumber,
            updatedAt: now,
          }).where(and(
            eq(s.shipmentContainers.shipmentId, args.shipmentId),
            ne(s.shipmentContainers.id, container.id),
            sql`(${s.shipmentContainers.declarationNumber} IS NULL OR btrim(${s.shipmentContainers.declarationNumber}) = '')`,
          )).returning({ id: s.shipmentContainers.id });
          declarationSyncedContainerIds = syncedSiblings.map((row) => row.id);
        }
      }
    }

    if (
      args.input.cargoWeightKg !== undefined
      || args.input.cargoVolumeCbm !== undefined
    ) {
      const nextCargoWeightKg = args.input.cargoWeightKg === undefined
        ? container.cargoWeightKg
        : args.input.cargoWeightKg;
      const nextCargoVolumeCbm = args.input.cargoVolumeCbm === undefined
        ? container.cargoVolumeCbm
        : args.input.cargoVolumeCbm;
      if (nextCargoWeightKg !== container.cargoWeightKg || nextCargoVolumeCbm !== container.cargoVolumeCbm) {
        await tx.update(s.shipmentContainers).set({
          cargoWeightKg: nextCargoWeightKg,
          cargoVolumeCbm: nextCargoVolumeCbm,
          updatedAt: now,
        }).where(eq(s.shipmentContainers.id, container.id));
        touched = true;
      }
    }

    if (args.input.containerTypeId !== undefined && args.input.containerTypeId !== container.containerTypeId) {
      if (args.input.containerTypeId != null) await assertActiveContainerType(args.input.containerTypeId, tx);
      await tx.update(s.shipmentContainers).set({
        containerTypeId: args.input.containerTypeId ?? null,
        updatedAt: now,
      }).where(eq(s.shipmentContainers.id, container.id));
      touched = true;
    }

    if (args.input.routeId !== undefined && args.input.routeId !== container.routeId) {
      if (args.input.routeId == null && shipment.cargoMode === CARGO_MODE.FCL) {
        throw new ApiError(409, 'Mỗi container FCL phải có tuyến đường riêng trước khi điều xe.');
      }
      if (args.input.routeId != null) await assertActiveContainerRoute(args.input.routeId, tx);
      await tx.update(s.shipmentContainers).set({
        routeId: args.input.routeId ?? null,
        updatedAt: now,
      }).where(eq(s.shipmentContainers.id, container.id));
      touched = true;
    }

    if (args.input.liftSiteId !== undefined || args.input.dropoffSiteId !== undefined) {
      // Lift/drop editors pick from the Master-Data port catalog: validate the
      // ids against active ports and persist them on the per-container port
      // columns — the same authority the create form writes. Only persist
      // when the value actually changed; an identical no-op save must not
      // bump `shipment.version` (which would 409-conflict the user's next
      // identical save through the CUS route editor).
      const portIds = [...new Set(
        [args.input.liftSiteId, args.input.dropoffSiteId]
          .filter((value): value is number => value != null),
      )];
      const portsByIdIn = portIds.length === 0
        ? new Map<number, { id: number; code: string | null; name: string; shortName: string | null }>()
        : new Map((await tx.select({
          id: s.ports.id,
          code: s.ports.code,
          name: s.ports.name,
          shortName: s.ports.shortName,
        }).from(s.ports)
          .where(and(inArray(s.ports.id, portIds), isNull(s.ports.deletedAt))))
          .map((port) => [port.id, port]));
      if (portsByIdIn.size !== portIds.length) {
        throw new ApiError(409, 'Cảng nâng/hạ không còn hiệu lực trong danh mục cảng, bãi.');
      }
      const nextContainerPortUpdate: Record<string, unknown> = {};
      if (args.input.liftSiteId !== undefined && args.input.liftSiteId !== container.pickupPortId) {
        nextContainerPortUpdate.pickupPortId = args.input.liftSiteId;
        const p = args.input.liftSiteId != null ? portsByIdIn.get(args.input.liftSiteId) : null;
        nextContainerPortUpdate.pickupPortNameSnapshot = p ? (p.shortName?.trim() || p.name) : null;
      }
      if (args.input.dropoffSiteId !== undefined && args.input.dropoffSiteId !== container.dropoffPortId) {
        nextContainerPortUpdate.dropoffPortId = args.input.dropoffSiteId;
        const p = args.input.dropoffSiteId != null ? portsByIdIn.get(args.input.dropoffSiteId) : null;
        nextContainerPortUpdate.dropoffPortNameSnapshot = p ? (p.shortName?.trim() || p.name) : null;
      }
      const portValueChanged = Object.keys(nextContainerPortUpdate).length > 0;
      if (portValueChanged) {
        await tx.update(s.shipmentContainers).set({
          ...nextContainerPortUpdate,
          updatedAt: now,
        }).where(eq(s.shipmentContainers.id, container.id));
        // Keep the fulfillment site-snapshot aligned for legacy projections
        // (dispatch drawer, driver app) that still read the snapshot halves.
        const snapshotPort = (portId: number | null) => portId == null ? null : ({
          id: portsByIdIn.get(portId)!.id,
          code: portsByIdIn.get(portId)!.code,
          name: portsByIdIn.get(portId)!.name,
          siteType: 'PORT',
        });
        const nextSnapshot = { ...((fulfillment.siteSnapshot ?? {}) as Record<string, unknown>) };
        if (args.input.liftSiteId !== undefined) {
          nextSnapshot.pickupWarehouse = snapshotPort(args.input.liftSiteId);
        }
        // FCL deliverySite is the factory snapshot when present. Drop-off
        // ports already have their canonical container column; do not turn
        // a factory into a port when both fields are edited in one command.
        const deliverySnapshot = nextSnapshot.deliverySite as { siteType?: string } | null | undefined;
        if (args.input.dropoffSiteId !== undefined && deliverySnapshot?.siteType !== 'FACTORY') {
          nextSnapshot.deliverySite = snapshotPort(args.input.dropoffSiteId);
        }
        await tx.update(s.shipmentFulfillments).set({
          siteSnapshot: nextSnapshot,
          version: fulfillment.version + 1,
          updatedAt: now,
        }).where(eq(s.shipmentFulfillments.id, fulfillment.id));
        touched = true;
      }
    }

    if (args.input.customerAppointmentAt !== undefined) {
      await tx.update(s.shipmentContainers).set({
        customerAppointmentAt: args.input.customerAppointmentAt == null
          ? null
          : new Date(args.input.customerAppointmentAt),
        updatedAt: now,
      }).where(eq(s.shipmentContainers.id, container.id));
      touched = true;
    }

    if (
      args.input.carrierType !== undefined
      || args.input.externalCarrierId !== undefined
      || args.input.externalCarrierVehicleId !== undefined
      || args.input.plateNumber !== undefined
      || args.input.newExternalCarrier !== undefined
    ) {
      const nextCarrierType = args.input.carrierType ?? fulfillment.plannedCarrierType ?? null;
      if (nextCarrierType === 'EXTERNAL') {
        const inlineCarrier = args.input.newExternalCarrier == null
          ? null
          : await resolveInlineExternalCarrier(args.input.newExternalCarrier, args.actor, tx);
        if (inlineCarrier?.createdNewCarrier) createdInlineCarrier = true;
        const nextCarrierId = inlineCarrier?.carrierId
          ?? args.input.externalCarrierId
          ?? fulfillment.plannedExternalCarrierId
          ?? null;
        if (nextCarrierId == null) throw new ApiError(400, 'Cần chọn hoặc nhập nhà xe ngoài hợp lệ.');
        await loadExternalCarrier(nextCarrierId, tx);
        // An explicit clear must win over the stored-vehicle fallback: with a
        // carrier vehicle still selected, an empty plate used to resurrect the
        // vehicle's license plate instead of clearing the plan (QA: no UI
        // affordance could remove an assigned plate on EXTERNAL rows).
        if (args.input.clearVehicle === true) {
          await tx.update(s.shipmentFulfillments).set({
            plannedCarrierType: 'EXTERNAL',
            plannedExternalCarrierId: nextCarrierId,
            plannedExternalCarrierVehicleId: null,
            plannedVehiclePlateNumber: null,
            version: fulfillment.version + 1,
            updatedAt: now,
          }).where(eq(s.shipmentFulfillments.id, fulfillment.id));
        } else {
        const nextCarrierVehicleId = inlineCarrier?.carrierVehicleId
          ?? (args.input.externalCarrierVehicleId !== undefined
            ? args.input.externalCarrierVehicleId
            : fulfillment.plannedExternalCarrierVehicleId);
        const requestedPlate = inlineCarrier?.plateNumber
          ?? (args.input.plateNumber !== undefined
            ? trimOrNull(args.input.plateNumber)
            : fulfillment.plannedVehiclePlateNumber);
        const carrierVehicle = nextCarrierVehicleId == null
          ? null
          : await loadCarrierVehicle(nextCarrierId, nextCarrierVehicleId, tx);
        const nextPlateNumber = requestedPlate ?? carrierVehicle?.licensePlate ?? null;
        // REQ-07 / card 20261004_359 ("Bổ sung sau"): an external carrier may be
        // planned before its plate is known — CUS adds it later. This branch
        // used to refuse a plateless save with a 400, which contradicted the
        // issue path (already null-tolerant, pinned by trip-factory-snapshot
        // "issue external carrier without a plate") and the OWN branch right
        // below (already stores null). The refusal made the CUS container-line
        // editor unsavable whenever the plate combobox was simply empty, and a
        // row that never had a plate had no clearVehicle flag to send either,
        // so there was no way through — card 071026205330. Only the plate is
        // deferred here; the carrier itself stays mandatory (guarded above).
        await tx.update(s.shipmentFulfillments).set({
          plannedCarrierType: 'EXTERNAL',
          plannedExternalCarrierId: nextCarrierId,
          plannedExternalCarrierVehicleId: nextCarrierVehicleId ?? null,
          plannedVehiclePlateNumber: nextPlateNumber,
          version: fulfillment.version + 1,
          updatedAt: now,
        }).where(eq(s.shipmentFulfillments.id, fulfillment.id));
        }
      } else if (nextCarrierType === 'OWN') {
        // CUS may plan an internal-fleet plate (customer ask, Cap_nhat_UI_va_logic
        // 1.3). It is a plan only — the official dispatch trip remains the
        // confirming source once assigned.
        const nextPlateNumber = args.input.plateNumber !== undefined
          ? trimOrNull(args.input.plateNumber)
          : fulfillment.plannedVehiclePlateNumber;
        await tx.update(s.shipmentFulfillments).set({
          plannedCarrierType: 'OWN',
          plannedExternalCarrierId: null,
          plannedExternalCarrierVehicleId: null,
          plannedVehiclePlateNumber: nextPlateNumber,
          version: fulfillment.version + 1,
          updatedAt: now,
        }).where(eq(s.shipmentFulfillments.id, fulfillment.id));
      } else if (nextCarrierType != null) {
        throw new ApiError(400, 'Loại nhà xe không hợp lệ.');
      } else if (args.input.plateNumber !== undefined) {
        // A plate plan must attach to a carrier type. A carrier-less row used
        // to fall through every branch and drop the plate while reporting
        // success (2026-09-16 QA finding: 200 + version bump, plate null).
        throw new ApiError(400, 'Cần chọn nhà xe trước khi cập nhật biển số.');
      }
      touched = true;
    }

    // SIL-1508 (DIS-09) — 'Tên/SĐT tài xế (nhà xe ngoài)': the CUS vehicle
    // editor's contact pair lands in the SAME two stores the dispatch plan
    // PATCH writes (SIL-1138 — shipment_fulfillments.planned* plus the live
    // trip's trip_carrier_info), under that path's touch-gating law: an
    // omitted field stays untouched, ''/null clears it. Contact is not an
    // operational mutation — like the ports carve-out (card 20261005_358) it
    // stays recordable after dispatch, which is exactly when the pair goes
    // missing (DIS-09). SIL-1236 still holds: once the driver acknowledged
    // the order the driver identity is frozen ('tài xế giữ nguyên').
    const contactProvided = args.input.externalDriverName !== undefined
      || args.input.externalDriverPhone !== undefined;
    if (contactProvided) {
      const [tripCarrier] = trip == null ? [] : await tx.select({
        carrierType: s.tripCarrierInfo.carrierType,
        externalDriverName: s.tripCarrierInfo.externalDriverName,
        externalDriverPhone: s.tripCarrierInfo.externalDriverPhone,
      }).from(s.tripCarrierInfo)
        .where(eq(s.tripCarrierInfo.tripId, trip.id))
        .limit(1);
      if (trip != null) {
        const tripCarrierType: 'OWN' | 'EXTERNAL' = (tripCarrier?.carrierType ?? 'OWN') === 'EXTERNAL' ? 'EXTERNAL' : 'OWN';
        if (await tripHasDriverAcknowledgement(tx, trip.id) && driverChangesAfterAcknowledgement(
          {
            carrierType: tripCarrierType,
            driverId: trip.driverId,
            externalDriverName: tripCarrier?.externalDriverName ?? null,
            externalDriverPhone: tripCarrier?.externalDriverPhone ?? null,
          },
          {
            carrierType: tripCarrierType,
            externalDriverName: args.input.externalDriverName ?? undefined,
            externalDriverPhone: args.input.externalDriverPhone ?? undefined,
          },
        )) {
          throw new ApiError(409, 'Lái xe đã nhận việc — chỉ được đổi xe, giữ lái xe.');
        }
      }
      await tx.update(s.shipmentFulfillments).set({
        ...(args.input.externalDriverName !== undefined
          ? { plannedExternalDriverName: args.input.externalDriverName === '' ? null : args.input.externalDriverName }
          : {}),
        ...(args.input.externalDriverPhone !== undefined
          ? { plannedExternalDriverPhone: args.input.externalDriverPhone === '' ? null : args.input.externalDriverPhone }
          : {}),
        version: fulfillment.version + 1,
        updatedAt: now,
      }).where(eq(s.shipmentFulfillments.id, fulfillment.id));
      if (trip != null) {
        await upsertTripCarrierInfo(tx, trip.id, {
          // Keep the sidecar's carrierType on every write — the upsert's
          // insert-default is 'OWN' and must never relabel an external trip.
          ...(tripCarrier?.carrierType != null ? { carrierType: tripCarrier.carrierType } : {}),
          ...(args.input.externalDriverName !== undefined
            ? { externalDriverName: args.input.externalDriverName === '' ? null : args.input.externalDriverName }
            : {}),
          ...(args.input.externalDriverPhone !== undefined
            ? { externalDriverPhone: args.input.externalDriverPhone === '' ? null : args.input.externalDriverPhone }
            : {}),
        });
      }
      touched = true;
    }

    const currentContainerAppointments = await tx.select({
      customerAppointmentAt: s.shipmentContainers.customerAppointmentAt,
    }).from(s.shipmentContainers)
      .where(eq(s.shipmentContainers.shipmentId, args.shipmentId));
    const containerAppointmentDates = currentContainerAppointments.map((row) => row.customerAppointmentAt);
    const derivedTransportDate = args.input.customerAppointmentAt === undefined
      ? undefined
      : deriveTransportDateFromContainerAppointments(containerAppointmentDates);
    const canonicalStatus = canonicalShipmentStatus(shipment.status);
    // SIL-1103 (K2.128): the READY 409 is about dispatched dependence, not
    // the status label — card 091026091510 law. A row riding a live trip
    // already lost every appointment change (clear included) to the
    // value-aware trip guard above, so `trip != null` is the formal boundary:
    // a real dispatched trip depends on this appointment, otherwise the clear
    // is lawful and the save reverts the lot to PENDING_DATE below.
    const clearsLastAppointment = shipment.cargoMode === CARGO_MODE.FCL
      // Strict null: derivedTransportDate is `undefined` whenever the input
      // did not touch appointments (vehicle/container-only writes). The loose
      // `== null` used to treat that as a removal and 409'd every non-schedule
      // edit on an appointment-bearing READY lot.
      && derivedTransportDate === null
      && canonicalStatus === ShipmentStatus.READY_FOR_DISPATCH
      && container.customerAppointmentAt != null;
    if (clearsLastAppointment && trip != null) {
      throw new ApiError(409, 'Không thể xóa lịch hẹn cuối cùng của container khi lô đã sẵn sàng điều xe.');
    }
    const allContainersDated = containerAppointmentDates.length > 0
      && containerAppointmentDates.every((appt) => appt != null);
    const becomesReady = shipment.cargoMode === CARGO_MODE.FCL
      && derivedTransportDate != null
      && allContainersDated
      && canonicalStatus === ShipmentStatus.PENDING_DATE;
    const becomesUnscheduled = clearsLastAppointment;

    if (touched) {
      const [updatedShipment] = await tx.update(s.shipments).set({
        ...(derivedTransportDate !== undefined ? { expectedDeliveryDate: derivedTransportDate } : {}),
        ...(becomesReady ? { status: ShipmentStatus.READY_FOR_DISPATCH } : {}),
        ...(becomesUnscheduled ? { status: ShipmentStatus.PENDING_DATE } : {}),
        version: shipment.version + 1,
        updatedAt: now,
        updatedBy: args.actor.userId,
      }).where(and(
        eq(s.shipments.id, shipment.id),
        eq(s.shipments.version, shipment.version),
      )).returning();
      if (!updatedShipment) {
        throw new ApiError(409, 'Lô hàng vừa thay đổi. Vui lòng tải lại và thử lại.');
      }
      if (becomesReady) {
        await tx.insert(s.shipmentStatusHistory).values({
          shipmentId: shipment.id,
          fromStatus: ShipmentStatus.PENDING_DATE,
          toStatus: ShipmentStatus.READY_FOR_DISPATCH,
          reason: 'Đã cập nhật lịch theo container và sẵn sàng điều xe.',
          changedBy: args.actor.userId,
        });
        await ensureReadyShipmentHandoff(tx, updatedShipment, args.actor.userId);
      }
      if (becomesUnscheduled) {
        // SIL-1103 (K2.128): mirror of becomesReady — the lawful clear
        // returns the lot to Chờ chốt lịch and leaves the dispatch plan
        // exactly like a lot that never had a date (same cleanup the
        // lot-level revert in shipment-update.service applies). No live trip
        // exists here — the guard above refused precisely that case.
        await tx.insert(s.shipmentStatusHistory).values({
          shipmentId: shipment.id,
          fromStatus: ShipmentStatus.READY_FOR_DISPATCH,
          toStatus: ShipmentStatus.PENDING_DATE,
          reason: 'Đã xóa lịch hẹn đóng/trả cuối cùng — lô quay lại chờ chốt lịch.',
          changedBy: args.actor.userId,
        });
        await tx.update(s.shipmentFulfillments).set({
          canceledAt: now,
          canceledBy: args.actor.userId,
          cancellationReason: 'Shipment schedule cleared',
          updatedAt: now,
        }).where(and(
          eq(s.shipmentFulfillments.shipmentId, shipment.id),
          isNull(s.shipmentFulfillments.canceledAt),
        ));
      }
    }

    // Auto freight pricing: an appointment change re-anchors Ngày vận chuyển —
    // insert a fresh snapshot (supersede, frozen rows untouched). Non-appointment
    // edits skip the re-lock entirely.
    if (args.input.customerAppointmentAt !== undefined) {
      await lockShipmentFreightRate(tx, { shipmentId: args.shipmentId });
    }

    const detail = await buildWorkspaceDetail(await loadShipmentRow(args.shipmentId, args.actor, tx), args.actor, tx);
    const line = detail.containers.find((item) => item.id === args.containerId);
    if (!line) throw new ApiError(500, 'Không thể tải lại dòng container vừa cập nhật.');
    // Card 171026122100 (FB-109): report the auto-copy only when at least one
    // still-empty sibling actually received the number — a single-container
    // lot or a lot with no empty sibling keeps the plain { line } shape.
    if (declarationSyncedContainerIds != null && declarationSyncedContainerIds.length > 0) {
      return { line, declarationSync: { updatedContainerIds: declarationSyncedContainerIds } };
    }
    return { line };
  };

  const outcome = await runInTx(args.transaction, execute);
  // Carrier dropdowns on the master plan, shipment create, and trip dialogs
  // read the cached `/catalogs/bootstrap` blob; a carrier minted by the inline
  // create must appear there without a page reload. Fires only when a new
  // carrier row was actually inserted, not on every container-line save.
  if (createdInlineCarrier) {
    await cacheInvalidate('catalogs:bootstrap');
  }
  return outcome;
}


// ─── Card 20260921_2: add / remove a container row after intake ────────────
//
// The locked business contract: CUS mutates the container set until dispatch;
// a container on a non-CANCELED trip blocks ITS OWN row (never the whole lot)
// with the same message vocabulary the row editor uses; schedule follows the
// container — a new row is a new row awaiting its appointment, a removed row
// loses its appointment with it; no re-confirmation step, no new audit.

/** Guard block shared by both commands: role gate → accounting lock →
 *  terminal status → optimistic version, on a row-locked shipment. Legacy
 *  null cargoMode repairs to FCL (a container-scoped write is unambiguously
 *  FCL), mirroring the line-update path. Returns the locked row. */
async function lockShipmentForContainerSetWrite(tx: Tx, shipmentId: number, expectedVersion: number) {
  const shipment = await assertShipmentAccountingUnlocked(tx, shipmentId);
  if (canonicalShipmentStatus(shipment.status) === 'COMPLETED' || canonicalShipmentStatus(shipment.status) === 'CANCELED') {
    throw new ApiError(409, 'Lô hàng đã kết thúc, không thể thay đổi dòng container.');
  }
  if (shipment.version !== expectedVersion) {
    throw new ApiError(409, 'Lô hàng vừa thay đổi. Vui lòng tải lại trước khi đổi dòng container.');
  }
  if (shipment.cargoMode == null) {
    await tx.update(s.shipments).set({ cargoMode: 'FCL' })
      .where(eq(s.shipments.id, shipment.id));
    shipment.cargoMode = 'FCL';
  }
  return shipment;
}

/** The container's active (non-canceled) trip, if any — the per-ROW removal
 *  guard. Tripped rows never delete; free rows always do. */
async function findActiveTripForContainer(tx: Tx, containerId: number) {
  const [trip] = await tx.select({
    id: s.trips.id,
    tripCode: s.trips.tripCode,
  }).from(s.trips)
    .innerJoin(s.shipmentFulfillments, and(
      eq(s.shipmentFulfillments.id, s.trips.fulfillmentId),
      eq(s.shipmentFulfillments.shipmentContainerId, containerId),
      isNull(s.shipmentFulfillments.canceledAt),
    ))
    .where(and(
      isNull(s.trips.deletedAt),
      ne(s.trips.status, 'CANCELED'),
    ))
    .limit(1)
    .for('update');
  return trip ?? null;
}

/** SIL-1091 (K3.103): best-effort frozen label for a CUS-added container's
 *  factory pick. The add path has never hardened the site id (no 409), so
 *  the lookup stays read-only — an invalid pick keeps today's behavior and
 *  simply freezes no label (display falls back to the live join). */
async function addedContainerFactorySiteLabel(tx: Tx, customerId: number | null, siteId: number): Promise<string | null> {
  const [site] = await tx.select({
    shortName: s.operationalSites.shortName,
    name: s.operationalSites.name,
  })
    .from(s.operationalSites)
    .where(and(
      eq(s.operationalSites.id, siteId),
      ...(customerId != null ? [eq(s.operationalSites.customerId, customerId)] : []),
      eq(s.operationalSites.siteType, 'FACTORY'),
      eq(s.operationalSites.isActive, true),
      isNull(s.operationalSites.deletedAt),
    )).limit(1);
  return site ? operationalSiteDisplayLabel(site) : null;
}

/** Recompute the lot's expected delivery date from every container's
 *  appointment (earliest Vietnam business day wins) and flip
 *  PENDING_DATE → READY_FOR_DISPATCH when FCL and every row is dated.
 *  Returns the post-write shipment version. */
async function projectShipmentScheduleAndVersion(tx: Tx, shipmentId: number, actorId: number): Promise<number> {
  const [shipment] = await tx.select().from(s.shipments)
    .where(eq(s.shipments.id, shipmentId))
    .limit(1);
  const appointments = await tx.select({ appointment: s.shipmentContainers.customerAppointmentAt })
    .from(s.shipmentContainers)
    .where(eq(s.shipmentContainers.shipmentId, shipmentId));
  const appointmentDates = appointments.map((row) => row.appointment);
  const derivedDate = deriveTransportDateFromContainerAppointments(appointmentDates);
  const allDated = appointmentDates.length > 0 && appointmentDates.every((appointment) => appointment != null);
  const canonicalStatus = canonicalShipmentStatus(shipment!.status);
  const becomesReady = shipment!.cargoMode === CARGO_MODE.FCL
    && derivedDate != null
    && allDated
    && canonicalStatus === 'PENDING_DATE';
  // SIL-1103 (K2.128): mirror of becomesReady — the trip-free clear (the
  // caller fenced live trips before deleting the last dated row) demotes the
  // lot back to Chờ chốt lịch instead of leaving it READY without a date.
  const becomesUnscheduled = shipment!.cargoMode === CARGO_MODE.FCL
    && derivedDate == null
    && canonicalStatus === 'READY_FOR_DISPATCH';
  const [updated] = await tx.update(s.shipments).set({
    expectedDeliveryDate: derivedDate,
    ...(becomesReady ? { status: ShipmentStatus.READY_FOR_DISPATCH } : {}),
    ...(becomesUnscheduled ? { status: ShipmentStatus.PENDING_DATE } : {}),
    version: shipment!.version + 1,
    updatedAt: new Date(),
    updatedBy: actorId,
  }).where(and(
    eq(s.shipments.id, shipmentId),
    eq(s.shipments.version, shipment!.version),
  )).returning({ version: s.shipments.version });
  if (!updated) {
    throw new ApiError(409, 'Lô hàng vừa thay đổi. Vui lòng tải lại và thử lại.');
  }
  if (becomesReady) {
    await tx.insert(s.shipmentStatusHistory).values({
      shipmentId,
      fromStatus: ShipmentStatus.PENDING_DATE,
      toStatus: ShipmentStatus.READY_FOR_DISPATCH,
      reason: 'Đã cập nhật danh sách container và sẵn sàng điều xe.',
      changedBy: actorId,
    });
    const [fresh] = await tx.select().from(s.shipments)
      .where(eq(s.shipments.id, shipmentId))
      .limit(1);
    await ensureReadyShipmentHandoff(tx, fresh!, actorId);
  }
  if (becomesUnscheduled) {
    await tx.insert(s.shipmentStatusHistory).values({
      shipmentId,
      fromStatus: ShipmentStatus.READY_FOR_DISPATCH,
      toStatus: ShipmentStatus.PENDING_DATE,
      reason: 'Đã xóa lịch hẹn đóng/trả cuối cùng — lô quay lại chờ chốt lịch.',
      changedBy: actorId,
    });
    await tx.update(s.shipmentFulfillments).set({
      canceledAt: new Date(),
      canceledBy: actorId,
      cancellationReason: 'Shipment schedule cleared',
      updatedAt: new Date(),
    }).where(and(
      eq(s.shipmentFulfillments.shipmentId, shipmentId),
      isNull(s.shipmentFulfillments.canceledAt),
    ));
  }
  return updated.version;
}

export async function addCusShipmentContainer(args: {
  shipmentId: number;
  input: ShipmentCusContainerAddInput;
  actor: AuthUser;
  transaction?: Tx;
}): Promise<ShipmentCusContainerAddResult> {
  requireWorkspaceWriter(args.actor);
  const execute = async (tx: Tx) => {
    const shipment = await lockShipmentForContainerSetWrite(tx, args.shipmentId, args.input.expectedShipmentVersion);

    // Cards _75/_76: validate the NEW input ALONE and name it as the sole
    // culprit on failure. The old merged-set re-validation blamed seeded
    // legacy rows (wrong ISO 6346 check digits) for a valid new entry —
    // legacy rows were accepted at their creation and are tracked as fixture
    // debt (card _71 ledger), so they no longer block quick-add. Duplicates
    // within the lot are still rejected.
    const requestedNumber = args.input.containerNumber.trim();
    const [inputValid, inputMessage] = validateContainerNumber(requestedNumber);
    if (!inputValid) {
      throw new ApiError(400, `Số container "${requestedNumber}" không hợp lệ: ${inputMessage}`);
    }
    const existingRows = await tx.select({
      containerNumber: s.shipmentContainers.containerNumber,
      // FB-086 (round 19): the lot's own values default the added row —
      // an added container rides the lot like a create-time row rides the
      // previous row (createContainerFromPrevious). Read them here so the
      // insert below can fall back per column.
      containerTypeId: s.shipmentContainers.containerTypeId,
      routeId: s.shipmentContainers.routeId,
      pickupPortId: s.shipmentContainers.pickupPortId,
      dropoffPortId: s.shipmentContainers.dropoffPortId,
      pickupPortNameSnapshot: s.shipmentContainers.pickupPortNameSnapshot,
      dropoffPortNameSnapshot: s.shipmentContainers.dropoffPortNameSnapshot,
      operationalSiteId: s.shipmentContainers.operationalSiteId,
      customerAppointmentAt: s.shipmentContainers.customerAppointmentAt,
      // Card 181026185900 (A.1+A.6): the copy law extends to the workboard's
      // remaining inheritable columns — the per-container tờ khai (same
      // never-overwrite spirit as the declarationSync fan-out: the added row
      // is born empty, so the lot's number rides), the container-level hãng
      // tàu fallback, and the ad-hoc free-text ports/factory/route. Số
      // container and loại container stay the operator's own entry; cargo
      // metrics stay per-container facts (pinned by the FB-086 suite).
      declarationNumber: s.shipmentContainers.declarationNumber,
      shippingLineName: s.shipmentContainers.shippingLineName,
      rawPickupPortName: s.shipmentContainers.rawPickupPortName,
      rawDropoffPortName: s.shipmentContainers.rawDropoffPortName,
      rawFactoryName: s.shipmentContainers.rawFactoryName,
      factoryNameSnapshot: s.shipmentContainers.factoryNameSnapshot,
      rawRouteName: s.shipmentContainers.rawRouteName,
    })
      .from(s.shipmentContainers)
      .where(eq(s.shipmentContainers.shipmentId, args.shipmentId))
      .orderBy(asc(s.shipmentContainers.id));
    const duplicate = existingRows.some((candidate) => (
      candidate.containerNumber != null
      && normalizeContainerNumber(candidate.containerNumber) === normalizeContainerNumber(requestedNumber)
    ));
    if (duplicate) {
      throw new ApiError(400, `Số container "${requestedNumber}" đã tồn tại trong lô hàng.`);
    }
    // First non-null sibling value per column — deterministic (id order) and
    // each column falls back independently, so a lot whose rows disagree
    // still inherits the oldest row's authority for the columns it owns.
    const inheritLotDefault = <T>(pick: (row: (typeof existingRows)[number]) => T | null): T | null => {
      for (const row of existingRows) {
        const value = pick(row);
        if (value != null) return value;
      }
      return null;
    };
    // Wire contract (round-19 review m1): UNDEFINED = "not provided" → the
    // lot's default rides; EXPLICIT NULL = a deliberate clear and inserts
    // null, exactly like the pre-inheritance wire behaved (the shared schema
    // accepts .nullable() on every column, so both are reachable).
    const inheritable = <T>(provided: T | null | undefined, fallback: () => T | null): T | null => (
      provided !== undefined ? provided : fallback()
    );

    // Card 201026124500 (181026185900 A.1): the added row copies Nhà xe like
    // it copies Tuyến/Nâng/Hạ — first non-null sibling FULFILLMENT's planned
    // carrier (the plan lives on the fulfillment, not the container: this is
    // the exact gap whose every added row arrived "Nhà xe trống"). The wire's
    // provided pair wins under the same contract as the columns above;
    // Biển số/xe never ride the copy.
    const providedCarrier = args.input.carrierType !== undefined
      ? { carrierType: args.input.carrierType, externalCarrierId: args.input.externalCarrierId ?? null }
      : undefined;
    // The lot's default only needs reading when the wire provided nothing —
    // a provided pair always wins, so the sibling query is skipped entirely.
    const siblingFulfillmentPlans = providedCarrier === undefined
      ? await tx.select({
        plannedCarrierType: s.shipmentFulfillments.plannedCarrierType,
        plannedExternalCarrierId: s.shipmentFulfillments.plannedExternalCarrierId,
      }).from(s.shipmentFulfillments)
        .where(and(
          eq(s.shipmentFulfillments.shipmentId, args.shipmentId),
          isNull(s.shipmentFulfillments.canceledAt),
        ))
        .orderBy(asc(s.shipmentFulfillments.id))
      : [];
    const carrierPlan: ResolvedCarrierPlan | null = resolveAddedContainerCarrierPlan(
      providedCarrier,
      siblingFulfillmentPlans,
    );
    // Only the OPERATOR's pick is validated (the wire's pairing rules plus
    // this existence check); the inherited plan stamps as-is exactly like the
    // container-column inherit — an archived sibling carrier must not dead-end
    // every add on the lot with a 409 the add row offers no way out of (the
    // sibling rows keep the same plan untouched).
    if (providedCarrier !== undefined && carrierPlan?.plannedCarrierType === 'EXTERNAL') {
      await loadExternalCarrier(carrierPlan.plannedExternalCarrierId, tx);
    }

    const [inserted] = await tx.insert(s.shipmentContainers).values({
      shipmentId: args.shipmentId,
      containerNumber: requestedNumber,
      containerTypeId: inheritable(args.input.containerTypeId, () => inheritLotDefault((row) => row.containerTypeId)),
      cargoWeightKg: args.input.cargoWeightKg ?? null,
      cargoVolumeCbm: args.input.cargoVolumeCbm ?? null,
      routeId: inheritable(args.input.routeId, () => inheritLotDefault((row) => row.routeId) ?? shipment.routeId),
      pickupPortId: inheritable(args.input.liftSiteId, () => inheritLotDefault((row) => row.pickupPortId)),
      dropoffPortId: inheritable(args.input.dropoffSiteId, () => inheritLotDefault((row) => row.dropoffPortId)),
      pickupPortNameSnapshot: args.input.liftSiteId !== undefined
        ? args.input.liftSiteId != null
          ? await tx.select({ shortName: s.ports.shortName, name: s.ports.name }).from(s.ports).where(eq(s.ports.id, args.input.liftSiteId)).limit(1).then(([p]) => p ? (p.shortName?.trim() || p.name) : null)
          : null
        : inheritLotDefault((row) => row.pickupPortNameSnapshot),
      dropoffPortNameSnapshot: args.input.dropoffSiteId !== undefined
        ? args.input.dropoffSiteId != null
          ? await tx.select({ shortName: s.ports.shortName, name: s.ports.name }).from(s.ports).where(eq(s.ports.id, args.input.dropoffSiteId)).limit(1).then(([p]) => p ? (p.shortName?.trim() || p.name) : null)
          : null
        : inheritLotDefault((row) => row.dropoffPortNameSnapshot),
      operationalSiteId: inheritable(args.input.operationalSiteId, () => inheritLotDefault((row) => row.operationalSiteId) ?? shipment.operationalSiteId),
      // SIL-1091 (K3.103): the frozen label follows the reference — the wire's
      // pick freezes its own label (best-effort lookup, this path never
      // hardened the id), the inherited pick rides the sibling/lot snapshot.
      factoryNameSnapshot: args.input.operationalSiteId !== undefined
        ? args.input.operationalSiteId != null
          ? await addedContainerFactorySiteLabel(tx, shipment.customerId, args.input.operationalSiteId)
          : null
        : inheritLotDefault((row) => row.factoryNameSnapshot) ?? shipment.factoryNameSnapshot,
      // Card 181026185900 (A.1+A.6): the add API carries no document fields,
      // so these always inherit — an added row reads like the lot's existing
      // rows on the Chi tiết workboard instead of arriving half-blank.
      declarationNumber: inheritLotDefault((row) => row.declarationNumber),
      shippingLineName: inheritLotDefault((row) => row.shippingLineName),
      rawPickupPortName: inheritLotDefault((row) => row.rawPickupPortName),
      rawDropoffPortName: inheritLotDefault((row) => row.rawDropoffPortName),
      rawFactoryName: inheritLotDefault((row) => row.rawFactoryName),
      rawRouteName: inheritLotDefault((row) => row.rawRouteName) ?? shipment.rawRouteName,
      customerAppointmentAt: args.input.customerAppointmentAt != null
        ? new Date(args.input.customerAppointmentAt)
        : args.input.customerAppointmentAt === undefined
          ? inheritLotDefault((row) => row.customerAppointmentAt)
          : null,
      createdBy: args.actor.userId,
      updatedAt: new Date(),
    }).returning({ id: s.shipmentContainers.id });

    // Decompose the new row into its own fulfillment so dispatch sees it
    // without waiting for a re-decompose trigger. Narrow helper: ensure()
    // requires the active set to already equal the container list and cannot
    // extend a partial set.
    await createFulfillmentForAddedContainer(tx, args.shipmentId, inserted!.id, args.actor.userId, carrierPlan);

    // SIL-173 (CUS-05 theo SIL-166 da2eb512): tờ khai CẤP LÔ copy vào MỌI
    // dòng container trống — kể cả dòng thêm sau. Sibling-inherit ở insert đã
    // lấy số per-cont của lô (nếu sibling mang số); fan-out này kéo số tờ khai
    // mức lô (shipment_declarations) xuống mọi dòng còn trống bằng đúng
    // predicate FB-109 của SIL-166 (NULL/blank mới nhận — never-overwrite).
    // Cùng tx với add: version bump một lần bởi projectShipmentScheduleAndVersion
    // bên dưới, và dòng cũ được điền sẽ về kèm response qua declarationSync.
    const lotDeclarations = await listShipmentDeclarations(args.shipmentId, tx);
    const lotDeclarationNumber = lotDeclarations.find((row) => row.declarationNumber?.trim())?.declarationNumber ?? null;
    const declarationSynced = await syncDeclarationOntoEmptyContainers(tx, args.shipmentId, lotDeclarationNumber);

    await projectShipmentScheduleAndVersion(tx, args.shipmentId, args.actor.userId);
    await lockShipmentFreightRate(tx, { shipmentId: args.shipmentId });

    const detail = await buildWorkspaceDetail(await loadShipmentRow(args.shipmentId, args.actor, tx), args.actor, tx);
    const line = detail.containers.find((item) => item.id === inserted!.id);
    if (!line) throw new ApiError(500, 'Không thể tải lại dòng container vừa thêm.');
    return {
      line,
      ...(declarationSynced.length > 0
        ? { declarationSync: { updatedContainerIds: declarationSynced.map((row) => row.id) } }
        : {}),
    };
  };
  return runInTx(args.transaction, execute);
}

export async function removeCusShipmentContainer(args: {
  shipmentId: number;
  containerId: number;
  input: ShipmentCusContainerRemoveInput;
  actor: AuthUser;
  transaction?: Tx;
}): Promise<ShipmentCusContainerRemoveResult> {
  requireWorkspaceWriter(args.actor);
  const execute = async (tx: Tx) => {
    const shipment = await lockShipmentForContainerSetWrite(tx, args.shipmentId, args.input.expectedShipmentVersion);

    const [container] = await tx.select({
      id: s.shipmentContainers.id,
      containerNumber: s.shipmentContainers.containerNumber,
      customerAppointmentAt: s.shipmentContainers.customerAppointmentAt,
      declarationNumber: s.shipmentContainers.declarationNumber,
    })
      .from(s.shipmentContainers)
      .where(and(
        eq(s.shipmentContainers.id, args.containerId),
        eq(s.shipmentContainers.shipmentId, args.shipmentId),
      ))
      .limit(1)
      .for('update');
    if (!container) throw new ApiError(404, 'Không tìm thấy container của lô hàng.');

    // Card 211026094500 (SIL-177, QA R42): a row carrying a customs
    // declaration number is document-bearing state — the number anchors the
    // shared shipment_declarations entity to this lot, so deleting the row
    // silently dropped a declared document (QA: MSKU1234586 + Q1-DECL-177
    // vanished). Same recovery-first contract as the trip guard below: refuse
    // with the exact number and the gỡ-tờ-khai step, for every writer role —
    // the ruling blocks "cont có chứng từ" without an admin bypass.
    const declaredNumber = container.declarationNumber?.trim() ?? '';
    if (declaredNumber !== '') {
      throw new ApiError(409, `Cont có tờ khai ${declaredNumber} — gỡ tờ khai trước khi xóa dòng container.`);
    }

    if (shipment.cargoMode === CARGO_MODE.FCL) {
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` })
        .from(s.shipmentContainers)
        .where(eq(s.shipmentContainers.shipmentId, args.shipmentId));
      if (total <= 1) {
        throw new ApiError(409, 'Lô hàng phải có ít nhất một container.');
      }
      // SIL-1103 (K2.128): the same card 091026091510 law the line edit and
      // the batch reconcile apply — a READY lot MAY lose its last dated row
      // when no live trip rides the lot (projectShipmentScheduleAndVersion
      // below then demotes it to PENDING_DATE); a live trip keeps the
      // refusal, because a dispatched dependence still needs its schedule.
      if (canonicalShipmentStatus(shipment.status) === 'READY_FOR_DISPATCH' && container.customerAppointmentAt != null) {
        const remainingRows = await tx.select({ appointment: s.shipmentContainers.customerAppointmentAt })
          .from(s.shipmentContainers)
          .where(and(
            eq(s.shipmentContainers.shipmentId, args.shipmentId),
            ne(s.shipmentContainers.id, args.containerId),
          ));
        if (remainingRows.every((row) => row.appointment == null)) {
          const [liveTrip] = await tx.select({ id: s.trips.id })
            .from(s.trips)
            .leftJoin(s.shipmentFulfillments, eq(s.trips.fulfillmentId, s.shipmentFulfillments.id))
            .where(and(
              isNull(s.trips.deletedAt),
              ne(s.trips.status, 'CANCELED'),
              or(
                eq(s.trips.shipmentId, args.shipmentId),
                eq(s.shipmentFulfillments.shipmentId, args.shipmentId),
              ),
            ))
            .limit(1);
          if (liveTrip) {
            throw new ApiError(409, 'Không thể xóa lịch hẹn cuối cùng của container khi lô đã sẵn sàng điều xe.');
          }
        }
      }
    }

    // Per-ROW guard: the trip of THIS container blocks only this row. The
    // message mirrors the row editor's so users see one consistent contract.
    const trip = await findActiveTripForContainer(tx, args.containerId);
    if (trip) {
      const tripLabel = trip.tripCode || '—';
      throw new ApiError(409, `Container đã gắn chuyến xe (${tripLabel}). Hủy hoặc thay thế lệnh điều xe trước khi xóa dòng.`);
    }

    // Cancel the row's own fulfillment (never the neighbors'), then drop the
    // row — the same hard-delete the reconcile uses for removed rows.
    await tx.update(s.shipmentFulfillments).set({
      canceledAt: new Date(),
      canceledBy: args.actor.userId,
      cancellationReason: 'Container được CUS xóa khỏi lô hàng sau khi nhập.',
      cancellationDisposition: 'NOT_REQUIRED',
      version: sql`${s.shipmentFulfillments.version} + 1`,
      updatedAt: new Date(),
    }).where(and(
      eq(s.shipmentFulfillments.shipmentContainerId, args.containerId),
      eq(s.shipmentFulfillments.shipmentId, args.shipmentId),
      isNull(s.shipmentFulfillments.canceledAt),
    ));
    await tx.delete(s.shipmentContainers).where(eq(s.shipmentContainers.id, args.containerId));

    const shipmentVersion = await projectShipmentScheduleAndVersion(tx, args.shipmentId, args.actor.userId);
    await lockShipmentFreightRate(tx, { shipmentId: args.shipmentId });

    return { removedId: args.containerId, shipmentVersion };
  };
  return runInTx(args.transaction, execute);
}


// ─── Bulk appointment copy ────────────────────────────────────────────────
//
// A lot whose containers deliver together forced one popover per container.
// The CUS ledger answers that with a DRAFT copy the user reviews before
// saving; the Chi Tiết ledger edits one row at a time, so its copy has to be
// a write. One call keeps the lot's two invariants intact: a version that
// moves ONCE (not once per row), and a lot that is either copied or not —
// never half-copied.

/** Copy `customerAppointmentAt` from `containerId` onto every container line
 *  of the lot still without one. Lines that already carry an appointment are
 *  never touched — the "never overwriting a set one" contract the CUS ledger
 *  already holds. Returns exactly the lines written. */
export async function copyCusShipmentContainerAppointment(args: {
  shipmentId: number;
  containerId: number;
  input: ShipmentCusContainerAppointmentCopyInput;
  actor: AuthUser;
  transaction?: Tx;
}): Promise<ShipmentCusContainerAppointmentCopyResult> {
  requireWorkspaceWriter(args.actor);
  const execute = async (tx: Tx) => {
    // Role gate → accounting lock → terminal status → optimistic version,
    // the same guard block every container-set write passes.
    await lockShipmentForContainerSetWrite(tx, args.shipmentId, args.input.expectedShipmentVersion);

    const [source] = await tx.select({
      id: s.shipmentContainers.id,
      appointment: s.shipmentContainers.customerAppointmentAt,
    })
      .from(s.shipmentContainers)
      .where(and(
        eq(s.shipmentContainers.id, args.containerId),
        eq(s.shipmentContainers.shipmentId, args.shipmentId),
      ))
      .limit(1)
      .for('update');
    if (!source) throw new ApiError(404, 'Không tìm thấy container của lô hàng.');
    if (source.appointment == null) {
      throw new ApiError(400, 'Container nguồn chưa có lịch hẹn để copy sang các container khác.');
    }

    const targetIds = await tx.select({ id: s.shipmentContainers.id })
      .from(s.shipmentContainers)
      .where(and(
        eq(s.shipmentContainers.shipmentId, args.shipmentId),
        ne(s.shipmentContainers.id, args.containerId),
        isNull(s.shipmentContainers.customerAppointmentAt),
      ))
      .for('update');
    if (targetIds.length === 0) {
      throw new ApiError(409, 'Mọi container trong lô đã có lịch hẹn.');
    }

    const now = new Date();
    // ONE statement, same predicate the target read used: a row that gains an
    // appointment between the read and the write drops out of the set instead
    // of being overwritten.
    await tx.update(s.shipmentContainers).set({
      customerAppointmentAt: source.appointment,
      updatedAt: now,
    }).where(and(
      eq(s.shipmentContainers.shipmentId, args.shipmentId),
      ne(s.shipmentContainers.id, args.containerId),
      isNull(s.shipmentContainers.customerAppointmentAt),
    ));

    // Re-derives expectedDeliveryDate from every appointment and moves the lot
    // version once; may flip PENDING_DATE → READY_FOR_DISPATCH when the copy
    // just dated the last FCL row.
    const shipmentVersion = await projectShipmentScheduleAndVersion(tx, args.shipmentId, args.actor.userId);
    // An appointment change re-anchors Ngày vận chuyển — same re-lock the
    // single-line schedule save performs.
    await lockShipmentFreightRate(tx, { shipmentId: args.shipmentId });

    return { updatedContainerIds: targetIds.map((row) => row.id), shipmentVersion };
  };
  return runInTx(args.transaction, execute);
}

/** Card 261013200312 — copy one container's tờ khai number onto every
 * still-empty sibling container of the lot (dev-lead ruling: "(hoặc nút copy)"
 * — the explicit-affordance option, mirroring the appointment copy contract).
 * Never overwrites a container that already carries a number, so per-cont
 * divergence stays possible after the copy. The source number already belongs
 * to THIS lot, so no cross-lot availability re-check fires — same-lot repeats
 * are the copy's whole point. */
export async function copyCusShipmentContainerDeclaration(args: {
  shipmentId: number;
  containerId: number;
  input: ShipmentCusContainerDeclarationCopyInput;
  actor: AuthUser;
  transaction?: Tx;
}): Promise<ShipmentCusContainerDeclarationCopyResult> {
  requireWorkspaceWriter(args.actor);
  requireContainerDeclarationWriter(args.actor);
  const execute = async (tx: Tx) => {
    const shipment = await lockShipmentForContainerSetWrite(tx, args.shipmentId, args.input.expectedShipmentVersion);
    // SIL-789 — copy fans a tờ khai number across containers: the same
    // accounting-lock freeze applies to the whole fan-out.
    await assertShipmentDeclarationEditableByCostLock(tx, args.shipmentId);

    const [source] = await tx.select({
      id: s.shipmentContainers.id,
      declarationNumber: s.shipmentContainers.declarationNumber,
    })
      .from(s.shipmentContainers)
      .where(and(
        eq(s.shipmentContainers.id, args.containerId),
        eq(s.shipmentContainers.shipmentId, args.shipmentId),
      ))
      .limit(1)
      .for('update');
    if (!source) throw new ApiError(404, 'Không tìm thấy container của lô hàng.');
    const sourceNumber = trimOrNull(source.declarationNumber);
    if (sourceNumber == null) {
      throw new ApiError(400, 'Container nguồn chưa có số tờ khai để copy sang các container khác.');
    }

    const emptyDeclaration = sql`(${s.shipmentContainers.declarationNumber} IS NULL OR btrim(${s.shipmentContainers.declarationNumber}) = '')`;
    const targetIds = await tx.select({ id: s.shipmentContainers.id })
      .from(s.shipmentContainers)
      .where(and(
        eq(s.shipmentContainers.shipmentId, args.shipmentId),
        ne(s.shipmentContainers.id, args.containerId),
        emptyDeclaration,
      ))
      .for('update');
    if (targetIds.length === 0) {
      throw new ApiError(409, 'Mọi container trong lô đã có số tờ khai.');
    }

    const now = new Date();
    // ONE statement, same predicate the target read used: a row that gains a
    // number between the read and the write drops out of the set instead of
    // being overwritten.
    await tx.update(s.shipmentContainers).set({
      declarationNumber: sourceNumber,
      updatedAt: now,
    }).where(and(
      eq(s.shipmentContainers.shipmentId, args.shipmentId),
      ne(s.shipmentContainers.id, args.containerId),
      emptyDeclaration,
    ));

    // A document attribute never re-anchors scheduling or freight pricing —
    // only the lot version advances once so concurrent editors reconcile.
    // The returning-check mirrors projectShipmentScheduleAndVersion: the
    // version predicate can only miss if the row changed under us, which the
    // shipment FOR UPDATE held since lockShipmentForContainerSetWrite makes
    // unreachable — checked anyway so a future refactor cannot silent-drop
    // the bump.
    const shipmentVersion = shipment.version + 1;
    const [versionedShipment] = await tx.update(s.shipments).set({
      version: shipmentVersion,
      updatedAt: now,
      updatedBy: args.actor.userId,
    }).where(and(
      eq(s.shipments.id, shipment.id),
      eq(s.shipments.version, shipment.version),
    )).returning({ id: s.shipments.id });
    if (!versionedShipment) {
      throw new ApiError(409, 'Lô hàng vừa thay đổi. Vui lòng tải lại và thử lại.');
    }

    return { updatedContainerIds: targetIds.map((row) => row.id), shipmentVersion };
  };
  return runInTx(args.transaction, execute);
}
