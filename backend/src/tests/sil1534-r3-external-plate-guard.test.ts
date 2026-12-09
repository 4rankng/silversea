// SIL-1534 R3 (C2) — the external-plate PATCH rides the same plate law as the
// issue gate: PATCHing a live EXTERNAL trip's plate onto a plate an active
// LCL/LCL_PICKUP holder still claims in an overlapping window warns once
// (409 RIG_OVERLAP_COMPLETED 'Vẫn lưu?') and the confirmed retry saves.
// A COMPLETED holder released the vehicle, a non-overlapping window is no
// duplicate, and the ghép-trả-ĐV cost-group carve still shares one plate.
// Harness: throwaway schema-only DB (sil1534-lcl-plate-double-book pattern)
// behind the REAL route pair on the /api/shipments mount.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import postgres from 'postgres';
import { ApiError } from '../errors';
import { Role } from '@tingting/shared';

const TMP_DB = `sil1534_r3_plate_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let server: Server;
let baseUrl: string;
let carrierId: number;
let routeId: number;

const DAY = '2026-12-16';

async function issue(args: {
  shipmentId: number;
  fulfillmentId: number;
  plannedStartAt: string;
  plannedEndAt: string;
  plate: string;
  idempotencyKey: string;
}): Promise<{ status: number; body: { error?: string; code?: string; trip?: { id: number; status: string }; autoIssuedSiblings?: { shipmentId: number; tripId: number }[] } }> {
  const response = await fetch(`${baseUrl}/api/shipments/${args.shipmentId}/dispatch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': args.idempotencyKey },
    body: JSON.stringify({
      fulfillmentId: args.fulfillmentId,
      expectedVersion: 1,
      plannedStartAt: args.plannedStartAt,
      plannedEndAt: args.plannedEndAt,
      endTimeConfirmed: true,
      carrierType: 'EXTERNAL',
      externalCarrierId: carrierId,
      externalPlateNumber: args.plate,
    }),
  });
  return { status: response.status, body: await response.json() as { error?: string; code?: string; trip?: { id: number; status: string } } };
}

async function getPlateContext(tripId: number): Promise<{ status: number; body: { tripId: number; version: number; externalPlateNumber: string | null } }> {
  const response = await fetch(`${baseUrl}/api/shipments/trips/${tripId}/external-plate`);
  return { status: response.status, body: await response.json() as { tripId: number; version: number; externalPlateNumber: string | null } };
}

async function patchPlate(args: {
  tripId: number;
  plate: string;
  expectedVersion: number;
  idempotencyKey: string;
  confirmed?: boolean;
}): Promise<{ status: number; body: { error?: string; code?: string; externalPlateNumber?: string; version?: number } }> {
  const response = await fetch(`${baseUrl}/api/shipments/trips/${args.tripId}/external-plate`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': args.idempotencyKey },
    body: JSON.stringify({
      externalPlateNumber: args.plate,
      expectedVersion: args.expectedVersion,
      ...(args.confirmed ? { rigOverlapCompletedConfirmed: true } : {}),
    }),
  });
  return { status: response.status, body: await response.json() as { error?: string; code?: string; externalPlateNumber?: string; version?: number } };
}

async function seedLclLotPair(scenario: string, opts?: { costGroupId?: string }): Promise<{ a: number; b: number; fulfillmentA: number; fulfillmentB: number }> {
  const [lotA] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, route_id, bl_number, cost_group_id)
    values (${carrierId}, 'LCL', ${'S1534R3-' + scenario + '-A'}, 'READY_FOR_DISPATCH', ${routeId}, ${'BL1534R3' + scenario + 'A'}, ${opts?.costGroupId ?? null})
    returning id`;
  const [lotB] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, route_id, bl_number, cost_group_id)
    values (${carrierId}, 'LCL', ${'S1534R3-' + scenario + '-B'}, 'READY_FOR_DISPATCH', ${routeId}, ${'BL1534R3' + scenario + 'B'}, ${opts?.costGroupId ?? null})
    returning id`;
  const [fulfillmentA] = await sql`
    insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, dispatch_classification, source_shipment_version)
    values (${lotA.id}, 'LCL_SHIPMENT', 'LCL', 'LCL', 1)
    returning id`;
  const [fulfillmentB] = await sql`
    insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, dispatch_classification, source_shipment_version)
    values (${lotB.id}, 'LCL_SHIPMENT', 'LCL', 'LCL', 1)
    returning id`;
  return { a: lotA.id, b: lotB.id, fulfillmentA: fulfillmentA.id, fulfillmentB: fulfillmentB.id };
}

before(async () => {
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`CREATE DATABASE ${TMP_DB}`);
  await admin.end();
  const dump = execFileSync(
    'docker',
    ['exec', 'ss-prod-db', 'pg_dump', '-U', 'postgres', '-d', 'silversea', '--schema-only'],
    { encoding: 'utf8', timeout: 120000 },
  );
  const dumpSql = dump.split('\n').filter((line) => !line.startsWith('\\')).join('\n');
  const restore = postgres(TMP_URL);
  await restore.unsafe(dumpSql);
  await restore.end();
  sql = postgres(TMP_URL);

  const [customer] = await sql`
    insert into customers (name, status, is_carrier)
    values ('Nhà xe SIL-1534 R3', 'ACTIVE', true)
    returning id`;
  carrierId = customer.id;
  const [route] = await sql`insert into routes (name) values ('Tuyến SIL-1534 R3') returning id`;
  routeId = route.id;

  // Dynamic import is REQUIRED: ../db binds DATABASE_URL at module init.
  const { coreRoutes } = await import('../routes/shipments/core.routes');
  const { dispatchPlanningRoutes } = await import('../routes/shipments/dispatch-planning.routes');

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { user?: unknown }).user = {
      userId: 2,
      username: 'dungnv',
      email: 'dungnv@test.vn',
      fullName: 'Điều Vận',
      role: Role.DISPATCHER,
    };
    next();
  });
  app.use('/api/shipments', coreRoutes);
  app.use('/api/shipments', dispatchPlanningRoutes);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const statusCode = err instanceof ApiError ? err.statusCode : 500;
    const body: Record<string, unknown> = { error: err instanceof Error ? err.message : 'Lỗi máy chủ' };
    if (err instanceof ApiError && err.payload != null) Object.assign(body, err.payload);
    res.status(statusCode).json(body);
  });

  server = app.listen(0);
  const { promise: listening, resolve: onListening } = Promise.withResolvers<void>();
  server.on('listening', onListening);
  await listening;
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('test server did not listen on a TCP port');
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  server?.close();
  await sql?.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

describe('SIL-1534 R3 C2 — the external-plate PATCH rides the plate law', () => {
  test('PATCH onto a plate an active LCL holder still claims warns once; the confirmed retry saves', async () => {
    const holder = await seedLclLotPair('DUPH');
    const patched = await seedLclLotPair('DUPP');
    const holderTrip = await issue({
      shipmentId: holder.a,
      fulfillmentId: holder.fulfillmentA,
      plannedStartAt: `${DAY}T08:00:00+07:00`,
      plannedEndAt: `${DAY}T12:00:00+07:00`,
      plate: '50H-154.10',
      idempotencyKey: 'sil1534r3-dup-holder',
    });
    assert.equal(holderTrip.status, 201, `holder issue failed: ${holderTrip.body.error ?? holderTrip.status}`);
    const patchedTrip = await issue({
      shipmentId: patched.b,
      fulfillmentId: patched.fulfillmentB,
      plannedStartAt: `${DAY}T09:00:00+07:00`,
      plannedEndAt: `${DAY}T13:00:00+07:00`,
      plate: '99Z-000.01',
      idempotencyKey: 'sil1534r3-dup-patched',
    });
    assert.equal(patchedTrip.status, 201, `patched-trip issue failed: ${patchedTrip.body.error ?? patchedTrip.status}`);

    const context = await getPlateContext(patchedTrip.body.trip!.id);
    assert.equal(context.status, 200);
    assert.equal(context.body.externalPlateNumber, '99Z-000.01');

    // First PATCH attempt: the colliding lô is named, warn-once contract.
    const first = await patchPlate({
      tripId: patchedTrip.body.trip!.id,
      plate: '50H-154.10',
      expectedVersion: context.body.version,
      idempotencyKey: 'sil1534r3-dup-patch-first',
    });
    assert.equal(first.status, 409, `expected the warn-once refusal, got ${first.status}: ${first.body.error}`);
    assert.equal(first.body.code, 'RIG_OVERLAP_COMPLETED');
    assert.equal(
      first.body.error,
      'Biển số 50H-154.10 đã được điều vào lô hàng lẻ BL1534R3DUPHA trong khung giờ trùng lặp. Vẫn lưu?',
    );

    // The 409 fired before any write: the stored plate is untouched and the
    // version did not move, so the confirmed retry rides the same version.
    const untouched = await getPlateContext(patchedTrip.body.trip!.id);
    assert.equal(untouched.body.externalPlateNumber, '99Z-000.01');
    assert.equal(untouched.body.version, context.body.version);

    const confirmed = await patchPlate({
      tripId: patchedTrip.body.trip!.id,
      plate: '50H-154.10',
      expectedVersion: context.body.version,
      idempotencyKey: 'sil1534r3-dup-patch-confirmed',
      confirmed: true,
    });
    assert.equal(confirmed.status, 200, `confirmed retry failed: ${confirmed.body.error ?? confirmed.status}`);
    assert.equal(confirmed.body.externalPlateNumber, '50H-154.10');
  });

  test('a COMPLETED holder released the vehicle — the PATCH onto its plate passes', async () => {
    const done = await seedLclLotPair('DONE');
    const holderTrip = await issue({
      shipmentId: done.a,
      fulfillmentId: done.fulfillmentA,
      plannedStartAt: `${DAY}T08:00:00+07:00`,
      plannedEndAt: `${DAY}T12:00:00+07:00`,
      plate: '50H-154.11',
      idempotencyKey: 'sil1534r3-done-holder',
    });
    assert.equal(holderTrip.status, 201, `holder issue failed: ${holderTrip.body.error ?? holderTrip.status}`);
    await sql`update trips set status = 'COMPLETED' where id = ${holderTrip.body.trip!.id}`;

    const patchedTrip = await issue({
      shipmentId: done.b,
      fulfillmentId: done.fulfillmentB,
      plannedStartAt: `${DAY}T09:00:00+07:00`,
      plannedEndAt: `${DAY}T13:00:00+07:00`,
      plate: '99Z-000.02',
      idempotencyKey: 'sil1534r3-done-patched',
    });
    assert.equal(patchedTrip.status, 201, `patched-trip issue failed: ${patchedTrip.body.error ?? patchedTrip.status}`);
    const context = await getPlateContext(patchedTrip.body.trip!.id);
    const patch = await patchPlate({
      tripId: patchedTrip.body.trip!.id,
      plate: '50H-154.11',
      expectedVersion: context.body.version,
      idempotencyKey: 'sil1534r3-done-patch',
    });
    assert.equal(patch.status, 200, `completed holder must release the plate: ${patch.body.error ?? patch.status}`);
    assert.equal(patch.body.externalPlateNumber, '50H-154.11');
  });

  test('a different time of the day is no duplicate — the PATCH onto the same plate passes', async () => {
    const gap = await seedLclLotPair('GAP');
    const holderTrip = await issue({
      shipmentId: gap.a,
      fulfillmentId: gap.fulfillmentA,
      plannedStartAt: `${DAY}T08:00:00+07:00`,
      plannedEndAt: `${DAY}T12:00:00+07:00`,
      plate: '50H-154.12',
      idempotencyKey: 'sil1534r3-gap-holder',
    });
    assert.equal(holderTrip.status, 201, `holder issue failed: ${holderTrip.body.error ?? holderTrip.status}`);

    const patchedTrip = await issue({
      shipmentId: gap.b,
      fulfillmentId: gap.fulfillmentB,
      plannedStartAt: `${DAY}T14:00:00+07:00`,
      plannedEndAt: `${DAY}T18:00:00+07:00`,
      plate: '99Z-000.03',
      idempotencyKey: 'sil1534r3-gap-patched',
    });
    assert.equal(patchedTrip.status, 201, `patched-trip issue failed: ${patchedTrip.body.error ?? patchedTrip.status}`);
    const context = await getPlateContext(patchedTrip.body.trip!.id);
    const patch = await patchPlate({
      tripId: patchedTrip.body.trip!.id,
      plate: '50H-154.12',
      expectedVersion: context.body.version,
      idempotencyKey: 'sil1534r3-gap-patch',
    });
    assert.equal(patch.status, 200, `non-overlapping window must pass: ${patch.body.error ?? patch.status}`);
  });

  test('the ghép-trả-ĐV cost-group carve still shares one plate through the PATCH', async () => {
    const group = await seedLclLotPair('GRP', { costGroupId: 'sil1534r3-cost-group' });
    const holderTrip = await issue({
      shipmentId: group.a,
      fulfillmentId: group.fulfillmentA,
      plannedStartAt: `${DAY}T08:00:00+07:00`,
      plannedEndAt: `${DAY}T12:00:00+07:00`,
      plate: '50H-154.13',
      idempotencyKey: 'sil1534r3-grp-holder',
    });
    assert.equal(holderTrip.status, 201, `holder issue failed: ${holderTrip.body.error ?? holderTrip.status}`);

    // The group cascade AUTO-ISSUES the sibling onto the SAME plate (SIL-591
    // arrangement) — its trip is the sibling the PATCH carve must keep
    // allowing on the group's shared plate.
    const siblingTripId = holderTrip.body.autoIssuedSiblings?.find((sib) => sib.shipmentId === group.b)?.tripId;
    assert.ok(siblingTripId, 'the cascade must auto-issue the same-group sibling');
    const context = await getPlateContext(siblingTripId);
    assert.equal(context.body.externalPlateNumber, '50H-154.13');

    // Move off the shared plate (no collision anywhere) ...
    const off = await patchPlate({
      tripId: siblingTripId,
      plate: '50H-154.14',
      expectedVersion: context.body.version,
      idempotencyKey: 'sil1534r3-grp-patch-off',
    });
    assert.equal(off.status, 200, `plateless move must pass: ${off.body.error ?? off.status}`);

    // ... and back onto it: the holder trip rides the SAME cost group, so it
    // is the merged run, not a duplicate — the PATCH carve keeps the plate.
    const fresh = await getPlateContext(siblingTripId);
    const back = await patchPlate({
      tripId: siblingTripId,
      plate: '50H-154.13',
      expectedVersion: fresh.body.version,
      idempotencyKey: 'sil1534r3-grp-patch-back',
    });
    assert.equal(back.status, 200, `group sibling must share the plate: ${back.body.error ?? back.status}`);
    assert.equal(back.body.externalPlateNumber, '50H-154.13');
  });
});
