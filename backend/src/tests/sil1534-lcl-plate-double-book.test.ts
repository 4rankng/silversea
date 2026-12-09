// SIL-1534 — the LCL plate double-book guard. A vehicle dispatched into one
// Hàng lẻ lot, then dispatched with the SAME plate into another LCL lot,
// created two ACTIVE LCL trips on one vehicle ("trùng xe/chuyến trong lô
// hàng lẻ"). The hole: assertResourceAvailability scans truck/trailer/driver
// and an EXTERNAL issue carries none of them, so the plate-only overlap was
// invisible at Phát lệnh. Harness: throwaway schema-only DB
// (sil1403-issue-binds-linked-profile pattern) behind the REAL issue endpoint
// POST /api/shipments/:id/dispatch.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import express from 'express';
import type { Server } from 'node:http';
import postgres from 'postgres';
import { ApiError } from '../errors';
import { Role } from '@tingting/shared';

const TMP_DB = `sil1534_lcl_plate_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let server: Server;
let baseUrl: string;
let carrierId: number;
let routeId: number;
// Each scenario owns a fresh lot pair so no test depends on another's state.
const lotByScenario = new Map<string, { a: number; b: number; fulfillmentA: number; fulfillmentB: number }>();

const DAY = '2026-12-15';

async function issue(args: {
  shipmentId: number;
  fulfillmentId: number;
  plannedStartAt: string;
  plannedEndAt: string;
  plate: string;
  idempotencyKey: string;
  confirmed?: boolean;
}): Promise<{ status: number; body: { error?: string; code?: string; trip?: { id: number; status: string } } }> {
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
      ...(args.confirmed ? { rigOverlapCompletedConfirmed: true } : {}),
    }),
  });
  return { status: response.status, body: await response.json() as { error?: string; code?: string; trip?: { id: number; status: string } } };
}

async function seedLclLotPair(scenario: string, opts?: { costGroupId?: string }): Promise<void> {
  const [lotA] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, route_id, bl_number, cost_group_id)
    values (${carrierId}, 'LCL', ${'S1534-' + scenario + '-A'}, 'READY_FOR_DISPATCH', ${routeId}, ${'BL1534' + scenario + 'A'}, ${opts?.costGroupId ?? null})
    returning id`;
  const [lotB] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, route_id, bl_number, cost_group_id)
    values (${carrierId}, 'LCL', ${'S1534-' + scenario + '-B'}, 'READY_FOR_DISPATCH', ${routeId}, ${'BL1534' + scenario + 'B'}, ${opts?.costGroupId ?? null})
    returning id`;
  const [fulfillmentA] = await sql`
    insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, dispatch_classification, source_shipment_version)
    values (${lotA.id}, 'LCL_SHIPMENT', 'LCL', 'LCL', 1)
    returning id`;
  const [fulfillmentB] = await sql`
    insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, dispatch_classification, source_shipment_version)
    values (${lotB.id}, 'LCL_SHIPMENT', 'LCL', 'LCL', 1)
    returning id`;
  lotByScenario.set(scenario, { a: lotA.id, b: lotB.id, fulfillmentA: fulfillmentA.id, fulfillmentB: fulfillmentB.id });
}

/** An FCL/cont holder lot whose Phân loại stamps the plate law's holder set. */
async function seedFclHolderLot(scenario: string, classification: 'SINGLE' | 'LCL_PICKUP'): Promise<{ lot: number; fulfillment: number }> {
  const [lot] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, route_id, bl_number)
    values (${carrierId}, 'FCL', ${'S1534-' + scenario + '-F'}, 'READY_FOR_DISPATCH', ${routeId}, ${'BL1534' + scenario + 'F'})
    returning id`;
  const [container] = await sql`
    insert into shipment_containers (shipment_id, container_number, route_id)
    values (${lot.id}, ${'QATU' + scenario}, ${routeId})
    returning id`;
  const [fulfillment] = await sql`
    insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, dispatch_classification, source_shipment_version, shipment_container_id)
    values (${lot.id}, 'FCL_CONTAINER', 'FCL', ${classification}, 1, ${container.id})
    returning id`;
  return { lot: lot.id, fulfillment: fulfillment.id };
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

  // One carrier customer doubles as the lot's customer and the EXTERNAL nhà xe.
  const [customer] = await sql`
    insert into customers (name, status, is_carrier)
    values ('Nhà xe SIL-1534', 'ACTIVE', true)
    returning id`;
  carrierId = customer.id;
  const [route] = await sql`insert into routes (name) values ('Tuyến SIL-1534') returning id`;
  routeId = route.id;

  await seedLclLotPair('DUP');
  await seedLclLotPair('DONE');
  await seedLclLotPair('CXL');
  await seedLclLotPair('OTH');
  await seedLclLotPair('GRP', { costGroupId: 'sil1534-cost-group' });
  await seedLclLotPair('GAP');
  // R3 scenarios: an LCL issuing pair behind each FCL holder classification.
  await seedLclLotPair('PICKUP');
  await seedLclLotPair('SINGLEH');
  await seedLclLotPair('CASE');
  const pickupHolder = await seedFclHolderLot('PICKUP', 'LCL_PICKUP');
  const singleHolder = await seedFclHolderLot('SINGLEH', 'SINGLE');
  lotByScenario.set('PICKUP-F', { a: pickupHolder.lot, b: 0, fulfillmentA: pickupHolder.fulfillment, fulfillmentB: 0 });
  lotByScenario.set('SINGLEH-F', { a: singleHolder.lot, b: 0, fulfillmentA: singleHolder.fulfillment, fulfillmentB: 0 });

  // FCL scope lot: the FCL/cont lane must keep today's behavior.
  const [fclLot] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status, route_id, bl_number)
    values (${carrierId}, 'FCL', 'S1534-FCL', 'READY_FOR_DISPATCH', ${routeId}, 'BL1534FCL')
    returning id`;
  const [container] = await sql`
    insert into shipment_containers (shipment_id, container_number, route_id)
    values (${fclLot.id}, 'QATU1534', ${routeId})
    returning id`;
  const [fclFulfillment] = await sql`
    insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, dispatch_classification, source_shipment_version, shipment_container_id)
    values (${fclLot.id}, 'FCL_CONTAINER', 'FCL', 'SINGLE', 1, ${container.id})
    returning id`;
  lotByScenario.set('FCL', { a: 0, b: fclLot.id, fulfillmentA: 0, fulfillmentB: fclFulfillment.id });

  // Dynamic import is REQUIRED: ../db binds DATABASE_URL at module init.
  const { coreRoutes } = await import('../routes/shipments/core.routes');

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
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const statusCode = err instanceof ApiError ? err.statusCode : 500;
    // Same body shape as middleware/errorHandler.ts: ApiError.payload (the
    // soft-confirm `code` carrier) is spread into the JSON body.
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

describe('SIL-1534 — same plate cannot ride two active LCL lots at once', () => {
  test('(a) same plate overlapping window into a second LCL lot warns once naming the plate + the holder lot; the confirmed retry issues', async () => {
    const dup = lotByScenario.get('DUP')!;
    const first = await issue({
      shipmentId: dup.a,
      fulfillmentId: dup.fulfillmentA,
      plannedStartAt: `${DAY}T08:00:00+07:00`,
      plannedEndAt: `${DAY}T12:00:00+07:00`,
      plate: '50H-153.40',
      idempotencyKey: 'sil1534-dup-first',
    });
    assert.equal(first.status, 201, `first issue failed: ${first.body.error ?? first.status}`);

    // SIL-1534 round 2 (card FB Trung Kiên 09/12) — "điều xe đóng trả nhiều
    // lô hàng lẻ bằng cont 40'" is a designed arrangement, so the second lot
    // no longer dead-ends: the first attempt WARNS ONCE naming the colliding
    // lot ("Vẫn lưu?", RIG_OVERLAP_COMPLETED) and the confirmed retry issues.
    const second = await issue({
      shipmentId: dup.b,
      fulfillmentId: dup.fulfillmentB,
      plannedStartAt: `${DAY}T09:00:00+07:00`,
      plannedEndAt: `${DAY}T13:00:00+07:00`,
      plate: '50H-153.40',
      idempotencyKey: 'sil1534-dup-second',
    });
    assert.equal(second.status, 409, `expected the warn-once refusal, got ${second.status}: ${second.body.error}`);
    assert.equal(
      second.body.error,
      'Biển số 50H-153.40 đã được điều vào lô hàng lẻ BL1534DUPA trong khung giờ trùng lặp. Vẫn lưu?',
    );
    assert.equal(second.body.code, 'RIG_OVERLAP_COMPLETED');

    const confirmed = await issue({
      shipmentId: dup.b,
      fulfillmentId: dup.fulfillmentB,
      plannedStartAt: `${DAY}T09:00:00+07:00`,
      plannedEndAt: `${DAY}T13:00:00+07:00`,
      plate: '50H-153.40',
      idempotencyKey: 'sil1534-dup-second-confirmed',
      confirmed: true,
    });
    assert.equal(confirmed.status, 201, `confirmed retry failed: ${confirmed.body.error ?? confirmed.status}`);
    assert.equal(confirmed.body.trip?.status, 'CREATED');
  });

  test('(b) the holder trip COMPLETED releases the vehicle — re-dispatch onto the next LCL lot passes', async () => {
    const done = lotByScenario.get('DONE')!;
    const first = await issue({
      shipmentId: done.a,
      fulfillmentId: done.fulfillmentA,
      plannedStartAt: `${DAY}T08:00:00+07:00`,
      plannedEndAt: `${DAY}T12:00:00+07:00`,
      plate: '50H-153.41',
      idempotencyKey: 'sil1534-done-first',
    });
    assert.equal(first.status, 201, `first issue failed: ${first.body.error ?? first.status}`);
    await sql`update trips set status = 'COMPLETED' where id = ${first.body.trip!.id}`;

    const second = await issue({
      shipmentId: done.b,
      fulfillmentId: done.fulfillmentB,
      plannedStartAt: `${DAY}T09:00:00+07:00`,
      plannedEndAt: `${DAY}T13:00:00+07:00`,
      plate: '50H-153.41',
      idempotencyKey: 'sil1534-done-second',
    });
    assert.equal(second.status, 201, `completed holder must release the plate: ${second.body.error ?? second.status}`);
  });

  test('(b2) the holder trip CANCELED releases the vehicle the same way', async () => {
    const cxl = lotByScenario.get('CXL')!;
    const first = await issue({
      shipmentId: cxl.a,
      fulfillmentId: cxl.fulfillmentA,
      plannedStartAt: `${DAY}T08:00:00+07:00`,
      plannedEndAt: `${DAY}T12:00:00+07:00`,
      plate: '50H-153.42',
      idempotencyKey: 'sil1534-cxl-first',
    });
    assert.equal(first.status, 201, `first issue failed: ${first.body.error ?? first.status}`);
    await sql`update trips set status = 'CANCELED' where id = ${first.body.trip!.id}`;

    const second = await issue({
      shipmentId: cxl.b,
      fulfillmentId: cxl.fulfillmentB,
      plannedStartAt: `${DAY}T09:00:00+07:00`,
      plannedEndAt: `${DAY}T13:00:00+07:00`,
      plate: '50H-153.42',
      idempotencyKey: 'sil1534-cxl-second',
    });
    assert.equal(second.status, 201, `canceled holder must release the plate: ${second.body.error ?? second.status}`);
  });

  test('(c) a different plate into the same second lot at the same window passes', async () => {
    const oth = lotByScenario.get('OTH')!;
    const first = await issue({
      shipmentId: oth.a,
      fulfillmentId: oth.fulfillmentA,
      plannedStartAt: `${DAY}T08:00:00+07:00`,
      plannedEndAt: `${DAY}T12:00:00+07:00`,
      plate: '50H-153.43',
      idempotencyKey: 'sil1534-oth-first',
    });
    assert.equal(first.status, 201, `first issue failed: ${first.body.error ?? first.status}`);

    const second = await issue({
      shipmentId: oth.b,
      fulfillmentId: oth.fulfillmentB,
      plannedStartAt: `${DAY}T09:00:00+07:00`,
      plannedEndAt: `${DAY}T13:00:00+07:00`,
      plate: '51H-999.99',
      idempotencyKey: 'sil1534-oth-second',
    });
    assert.equal(second.status, 201, `other plate must pass: ${second.body.error ?? second.status}`);
  });

  test('regression — same cost-group siblings share one plate at one window (SIL-591 ghép-trả-ĐV cascade)', async () => {
    // Issuing the principal lot AUTO-ISSUES its group siblings onto the SAME
    // plate in the same transaction (issueLclCostGroupSiblingsInTx →
    // issueOrderCreateOrUpdate) — the exact path where the guard's
    // cost-group carve must hold: a sibling issue 409 would land in
    // failedSiblings and the group would half-issue.
    const grp = lotByScenario.get('GRP')!;
    const first = await issue({
      shipmentId: grp.a,
      fulfillmentId: grp.fulfillmentA,
      plannedStartAt: `${DAY}T08:00:00+07:00`,
      plannedEndAt: `${DAY}T12:00:00+07:00`,
      plate: '50H-153.44',
      idempotencyKey: 'sil1534-grp-first',
    });
    assert.equal(first.status, 201, `first issue failed: ${first.body.error ?? first.status}`);
    const result = first.body as { error?: string; autoIssuedSiblings?: { shipmentId: number; tripId: number }[]; failedSiblings?: { shipmentId: number; message: string }[] };
    assert.deepEqual(result.failedSiblings ?? [], [], `no sibling may fail: ${JSON.stringify(result.failedSiblings)}`);
    assert.ok(
      (result.autoIssuedSiblings ?? []).some((sib) => sib.shipmentId === grp.b),
      'the same-plate sibling must auto-issue through the cost-group carve',
    );
    const siblingTrip = await sql`
      select ci.external_plate_number from trips t
      join trip_carrier_info ci on ci.trip_id = t.id
      where t.shipment_id = ${grp.b} and t.deleted_at is null`;
    assert.equal(siblingTrip.length, 1, 'the sibling trip must exist');
    assert.equal(siblingTrip[0].external_plate_number, '50H-153.44');
  });

  test('regression — same plate on two LCL lots at DIFFERENT times of the day passes (khác thời điểm)', async () => {
    const gap = lotByScenario.get('GAP')!;
    const first = await issue({
      shipmentId: gap.a,
      fulfillmentId: gap.fulfillmentA,
      plannedStartAt: `${DAY}T08:00:00+07:00`,
      plannedEndAt: `${DAY}T12:00:00+07:00`,
      plate: '50H-153.45',
      idempotencyKey: 'sil1534-gap-first',
    });
    assert.equal(first.status, 201, `first issue failed: ${first.body.error ?? first.status}`);

    const second = await issue({
      shipmentId: gap.b,
      fulfillmentId: gap.fulfillmentB,
      plannedStartAt: `${DAY}T14:00:00+07:00`,
      plannedEndAt: `${DAY}T18:00:00+07:00`,
      plate: '50H-153.45',
      idempotencyKey: 'sil1534-gap-second',
    });
    assert.equal(second.status, 201, `non-overlapping window must pass: ${second.body.error ?? second.status}`);
  });

  test('scope — an FCL container issue with the same overlapping plate keeps today behavior (no LCL guard)', async () => {
    const dup = lotByScenario.get('DUP')!; // its trip on lot A is still active from test (a)
    const fcl = lotByScenario.get('FCL')!;
    const response = await issue({
      shipmentId: fcl.b,
      fulfillmentId: fcl.fulfillmentB,
      plannedStartAt: `${DAY}T08:00:00+07:00`,
      plannedEndAt: `${DAY}T12:00:00+07:00`,
      plate: '50H-153.40', // the plate still riding DUP lot A's active LCL trip
      idempotencyKey: 'sil1534-fcl-scope',
    });
    assert.equal(response.status, 201,
      `FCL issue must keep today's behavior (the guard is LCL-only): ${response.body.error ?? response.status}`);
    assert.ok(dup.a > 0);
  });

  test('R3 C1 — an FCL holder classified Lấy Lẻ (LCL_PICKUP) rides the same warn-once plate law', async () => {
    const holder = lotByScenario.get('PICKUP-F')!;
    const issuing = lotByScenario.get('PICKUP')!;
    const first = await issue({
      shipmentId: holder.a,
      fulfillmentId: holder.fulfillmentA,
      plannedStartAt: `${DAY}T08:00:00+07:00`,
      plannedEndAt: `${DAY}T12:00:00+07:00`,
      plate: '50H-153.46',
      idempotencyKey: 'sil1534-pickup-holder',
    });
    assert.equal(first.status, 201, `holder FCL issue failed: ${first.body.error ?? first.status}`);

    // The 40' shell ('Lấy Lẻ') holds the plate exactly like an LCL run, so
    // the next LCL dispatch onto the same overlapping window WARNS ONCE with
    // the same RIG_OVERLAP_COMPLETED contract — never a hard refusal.
    const second = await issue({
      shipmentId: issuing.b,
      fulfillmentId: issuing.fulfillmentB,
      plannedStartAt: `${DAY}T09:00:00+07:00`,
      plannedEndAt: `${DAY}T13:00:00+07:00`,
      plate: '50H-153.46',
      idempotencyKey: 'sil1534-pickup-second',
    });
    assert.equal(second.status, 409, `expected the warn-once refusal, got ${second.status}: ${second.body.error}`);
    assert.equal(second.body.code, 'RIG_OVERLAP_COMPLETED');
    assert.equal(
      second.body.error,
      'Biển số 50H-153.46 đã được điều vào lô hàng lẻ BL1534PICKUPF trong khung giờ trùng lặp. Vẫn lưu?',
    );

    const confirmed = await issue({
      shipmentId: issuing.b,
      fulfillmentId: issuing.fulfillmentB,
      plannedStartAt: `${DAY}T09:00:00+07:00`,
      plannedEndAt: `${DAY}T13:00:00+07:00`,
      plate: '50H-153.46',
      idempotencyKey: 'sil1534-pickup-second-confirmed',
      confirmed: true,
    });
    assert.equal(confirmed.status, 201, `confirmed retry failed: ${confirmed.body.error ?? confirmed.status}`);
    assert.equal(confirmed.body.trip?.status, 'CREATED');
  });

  test('R3 C1 — a NON-LCL_PICKUP cont holder never rides the plate-guard warn (hard tiers keep their law)', async () => {
    const holder = lotByScenario.get('SINGLEH-F')!;
    const issuing = lotByScenario.get('SINGLEH')!;
    const first = await issue({
      shipmentId: holder.a,
      fulfillmentId: holder.fulfillmentA,
      plannedStartAt: `${DAY}T08:00:00+07:00`,
      plannedEndAt: `${DAY}T12:00:00+07:00`,
      plate: '50H-153.47',
      idempotencyKey: 'sil1534-single-holder',
    });
    assert.equal(first.status, 201, `holder FCL issue failed: ${first.body.error ?? first.status}`);

    // Whatever the rig/plan scans decide for this pair, the PLATE GUARD must
    // stay out: the "đã được điều vào lô hàng lẻ … Vẫn lưu?" copy names the
    // LCL/LCL_PICKUP family only.
    const second = await issue({
      shipmentId: issuing.b,
      fulfillmentId: issuing.fulfillmentB,
      plannedStartAt: `${DAY}T09:00:00+07:00`,
      plannedEndAt: `${DAY}T13:00:00+07:00`,
      plate: '50H-153.47',
      idempotencyKey: 'sil1534-single-second',
    });
    assert.ok(
      !(second.body.error ?? '').includes('đã được điều vào lô hàng lẻ'),
      `plate guard must not warn on a SINGLE holder: ${second.body.error ?? second.status}`,
    );
  });

  test('R3 C3 — plate identity matches case-insensitively; stored case is never rewritten', async () => {
    const pair = lotByScenario.get('CASE')!;
    const first = await issue({
      shipmentId: pair.a,
      fulfillmentId: pair.fulfillmentA,
      plannedStartAt: `${DAY}T08:00:00+07:00`,
      plannedEndAt: `${DAY}T12:00:00+07:00`,
      plate: '50H-153.48',
      idempotencyKey: 'sil1534-case-first',
    });
    assert.equal(first.status, 201, `first issue failed: ${first.body.error ?? first.status}`);
    const stored = await sql`
      select ci.external_plate_number from trips t
      join trip_carrier_info ci on ci.trip_id = t.id
      where t.shipment_id = ${pair.a} and t.deleted_at is null`;
    assert.equal(stored[0].external_plate_number, '50H-153.48', 'stored plate keeps its entered case');

    // The same physical vehicle typed lowercase must still collide.
    const second = await issue({
      shipmentId: pair.b,
      fulfillmentId: pair.fulfillmentB,
      plannedStartAt: `${DAY}T09:00:00+07:00`,
      plannedEndAt: `${DAY}T13:00:00+07:00`,
      plate: '50h-153.48',
      idempotencyKey: 'sil1534-case-second',
    });
    assert.equal(second.status, 409, `case-insensitive match failed: ${second.status}: ${second.body.error}`);
    assert.equal(second.body.code, 'RIG_OVERLAP_COMPLETED');
    assert.equal(
      second.body.error,
      'Biển số 50h-153.48 đã được điều vào lô hàng lẻ BL1534CASEA trong khung giờ trùng lặp. Vẫn lưu?',
    );

    const confirmed = await issue({
      shipmentId: pair.b,
      fulfillmentId: pair.fulfillmentB,
      plannedStartAt: `${DAY}T09:00:00+07:00`,
      plannedEndAt: `${DAY}T13:00:00+07:00`,
      plate: '50h-153.48',
      idempotencyKey: 'sil1534-case-confirmed',
      confirmed: true,
    });
    assert.equal(confirmed.status, 201, `confirmed retry failed: ${confirmed.body.error ?? confirmed.status}`);
    const storedConfirmed = await sql`
      select ci.external_plate_number from trips t
      join trip_carrier_info ci on ci.trip_id = t.id
      where t.shipment_id = ${pair.b} and t.deleted_at is null`;
    assert.equal(storedConfirmed[0].external_plate_number, '50h-153.48', 'confirmed retry keeps the typed case too');
  });
});
