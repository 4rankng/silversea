// SIL-1382 (DRI-03) — the driver detail's partner-card fallback law.
//
// QA retest 29/11 16:02 (build 7f3c8512, trips 783/784): a Kẹp (DOUBLE) pair
// issued before the auto-pair era carries NO trip_pairs row and no stamps —
// each detail showed ONE container card + one bare 'Sửa'. The ticket's AC 234
// demands BOTH cards on one screen regardless: "Mở 1 trong 2 offer thấy cả 2
// card container cạnh nhau". Two sub-causes share one read-path owner:
//   1. an ACTIVE KEP pair ROW exists but the trips.active_trip_pair_id stamps
//      were lost (the row is the identity — SIL-631) → resolve from the row;
//   2. no row at all, but exactly ONE unlinked DOUBLE sibling of the SAME
//      shipment lives on the SAME rig (truck + trailer) and departure day —
//      the exact partner-selection law of ensureKepPairAtIssue → derive it.
// Read-only display: no row is created here (auto-pair stays an issue-time
// act per SIL-1414; the driver accept path stays free of any auto-pair).
//
// Harness: throwaway schema-only DB (dispatch-plan-reassign-issued-trip
// pattern) behind the REAL findKepDetailPartnerTrip.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import type { Database } from '../db';
import type { findKepDetailPartnerTrip as FindKepDetailPartnerTripFn } from '../services/dispatch-resource-availability.service';

const TMP_DB = `kep_detail_partner_test_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let db: Database;
let findPartner: typeof FindKepDetailPartnerTripFn;
let customerId: number;
let routeId: number;
let truckId: number;
let trailerId: number;
let driverId: number;
let containerTypeId: number;
let lotSeq = 0;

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
  // Dynamic imports are REQUIRED here (module-loading boundary test): ../db
  // builds its drizzle client from process.env at module load.
  ({ db } = await import('../db'));
  ({ findKepDetailPartnerTrip: findPartner } = await import('../services/dispatch-resource-availability.service'));

  const [customer] = await sql`insert into customers (name, status) values ('Khách SIL-1382 đối chiếu', 'ACTIVE') returning id`;
  customerId = customer.id;
  const [route] = await sql`insert into routes (name) values ('Tuyến SIL-1382 đối chiếu') returning id`;
  routeId = route.id;
  const [trailer] = await sql`insert into trailers (license_plate) values ('15R-DRI03') returning id`;
  trailerId = trailer.id;
  const [truck] = await sql`insert into trucks (license_plate, current_trailer_id, status) values ('15C-DRI03', ${trailer.id}, 'ACTIVE') returning id`;
  truckId = truck.id;
  const [driver] = await sql`insert into drivers (name, status) values ('Tài Xế DRI-03', 'ACTIVE') returning id`;
  driverId = driver.id;
  await sql`insert into truck_driver_assignments (truck_id, driver_id) values (${truckId}, ${driverId})`;
  const [containerType] = await sql`insert into container_types (code, name) values ('20DC', ${"20'DC"}) returning id`;
  containerTypeId = containerType.id;
});

after(async () => {
  await sql.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

async function mkLot(classifications: string[]): Promise<{ shipmentId: number; fulfillmentIds: number[] }> {
  lotSeq += 1;
  const [shipment] = await sql`
    insert into shipments (customer_id, cargo_mode, shipment_code, status)
    values (${customerId}, 'FCL', ${`LOT-DRI03-${lotSeq}`}, 'READY_FOR_DISPATCH')
    returning id`;
  const fulfillmentIds: number[] = [];
  for (const classification of classifications) {
    const [ff] = await sql`
      insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, dispatch_classification, source_shipment_version)
      values (${shipment.id}, 'FCL_CONTAINER', 'FCL', ${classification}, 1)
      returning id`;
    fulfillmentIds.push(ff.id);
  }
  return { shipmentId: shipment.id, fulfillmentIds };
}

/** One live leg. Defaults: the shared rig, 2026-12-01, IN_TRANSIT (past
 *  CREATED — the legacy accepted legs of the QA repro). */
async function mkLeg(opts: {
  shipmentId: number;
  fulfillmentId: number;
  code: string;
  status?: string;
  truckId?: number;
  trailerId?: number;
  departureDate?: string;
}): Promise<number> {
  const [trip] = await sql`
    insert into trips (
      trip_code, customer_id, route_id, departure_date, status,
      shipment_id, fulfillment_id, truck_id, trailer_id, driver_id,
      planned_start_at, planned_end_at, canonical_origin, canonical_destination,
      cargo_weight_kg
    ) values (
      ${opts.code}, ${customerId}, ${routeId}, ${opts.departureDate ?? '2026-12-01'}, ${opts.status ?? 'IN_TRANSIT'},
      ${opts.shipmentId}, ${opts.fulfillmentId}, ${opts.truckId ?? truckId}, ${opts.trailerId ?? trailerId}, ${driverId},
      '2026-12-01T08:00:00.000Z', '2026-12-01T12:00:00.000Z', 'Cảng Cát Lái', 'Kho Sóng Thần',
      '5000.00'
    ) returning id`;
  await sql`insert into trip_carrier_info (trip_id, carrier_type) values (${trip.id}, 'OWN')`;
  await sql`insert into trip_containers (trip_id, container_type_id, container_number, cargo_weight_kg)
    values (${trip.id}, ${containerTypeId}, ${'CONT-' + opts.code}, '5000.00')`;
  return trip.id;
}

function find(shipmentId: number, tripId: number) {
  return db.transaction((tx) => findPartner(tx, { tripId, shipmentId }));
}

describe('SIL-1382 (DRI-03) — findKepDetailPartnerTrip', () => {
  test('repro QA (trips 783/784): 2 chân Kẹp cùng lô/cùng xe/ngày đã phát, không hàng cặp → suy đoán đối diện, cả 2 chiều', async () => {
    const lot = await mkLot(['DOUBLE', 'DOUBLE']);
    const trip1 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[0]!, code: 'DRI03-A1' });
    const trip2 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[1]!, code: 'DRI03-A2' });
    assert.equal(await find(lot.shipmentId, trip1), trip2, 'mở offer 1 thấy card của chân 2');
    assert.equal(await find(lot.shipmentId, trip2), trip1, 'mở offer 2 thấy card của chân 1');
  });

  test('hàng cặp ACTIVE còn nhưng mất stamp → đọc từ hàng cặp (row là identity, SIL-631)', async () => {
    const lot = await mkLot(['DOUBLE', 'DOUBLE']);
    const trip1 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[0]!, code: 'DRI03-B1' });
    const trip2 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[1]!, code: 'DRI03-B2' });
    await sql`insert into trip_pairs (status, pair_kind, first_trip_id, second_trip_id)
      values ('ACTIVE', 'KEP', ${trip1}, ${trip2})`;
    // Stamps lost out-of-band — the pointer is gone, the row is not.
    await sql`update trips set active_trip_pair_id = null, active_trip_pair_order = null where id in (${trip1}, ${trip2})`;
    assert.equal(await find(lot.shipmentId, trip1), trip2);
    assert.equal(await find(lot.shipmentId, trip2), trip1);
  });

  test('đồng đội đã có hàng cặp ACTIVE với chuyến KHÁC → không hiển thị ké (không phải đối tác của mình)', async () => {
    const lot = await mkLot(['DOUBLE', 'DOUBLE', 'DOUBLE']);
    const trip1 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[0]!, code: 'DRI03-C1' });
    const trip2 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[1]!, code: 'DRI03-C2' });
    const trip3 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[2]!, code: 'DRI03-C3' });
    await sql`insert into trip_pairs (status, pair_kind, first_trip_id, second_trip_id)
      values ('ACTIVE', 'KEP', ${trip2}, ${trip3})`;
    assert.equal(await find(lot.shipmentId, trip1), null);
  });

  test('khác mooc/xe → không suy đoán', async () => {
    const lot = await mkLot(['DOUBLE', 'DOUBLE']);
    const [otherTrailer] = await sql`insert into trailers (license_plate) values ('15R-DRI03-OTHER') returning id`;
    const [otherTruck] = await sql`insert into trucks (license_plate, current_trailer_id, status) values ('15C-DRI03-OTHER', ${otherTrailer.id}, 'ACTIVE') returning id`;
    const trip1 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[0]!, code: 'DRI03-D1' });
    await mkLeg({
      shipmentId: lot.shipmentId,
      fulfillmentId: lot.fulfillmentIds[1]!,
      code: 'DRI03-D2',
      truckId: otherTruck.id,
      trailerId: otherTrailer.id,
    });
    assert.equal(await find(lot.shipmentId, trip1), null);
  });

  test('chân khai Đơn (không phải Kẹp) → không suy đoán', async () => {
    const lot = await mkLot(['SINGLE', 'DOUBLE']);
    const trip1 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[0]!, code: 'DRI03-E1' });
    await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[1]!, code: 'DRI03-E2' });
    assert.equal(await find(lot.shipmentId, trip1), null);
  });

  test('nhiều hơn một ứng viên (3 chân Kẹp chưa link) → mơ hồ, không suy đoán', async () => {
    const lot = await mkLot(['DOUBLE', 'DOUBLE', 'DOUBLE']);
    const trip1 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[0]!, code: 'DRI03-F1' });
    await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[1]!, code: 'DRI03-F2' });
    await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[2]!, code: 'DRI03-F3' });
    assert.equal(await find(lot.shipmentId, trip1), null);
  });

  test('đồng đội canceled → không suy đoán', async () => {
    const lot = await mkLot(['DOUBLE', 'DOUBLE']);
    const trip1 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[0]!, code: 'DRI03-G1' });
    await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[1]!, code: 'DRI03-G2', status: 'CANCELED' });
    assert.equal(await find(lot.shipmentId, trip1), null);
  });

  test('đối tác đã bị xóa mềm → không suy đoán', async () => {
    const lot = await mkLot(['DOUBLE', 'DOUBLE']);
    const trip1 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[0]!, code: 'DRI03-H1' });
    const trip2 = await mkLeg({ shipmentId: lot.shipmentId, fulfillmentId: lot.fulfillmentIds[1]!, code: 'DRI03-H2' });
    await sql`update trips set deleted_at = now() where id = ${trip2}`;
    assert.equal(await find(lot.shipmentId, trip1), null);
  });
});

describe('SIL-1382 (DRI-03) — getDriverFulfillmentDetail gắn fallback đối tác', () => {
  const source = readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../services/driver.service.ts'),
    'utf8',
  );
  test('đường pair stamp thắng; fallback findKepDetailPartnerTrip khi không có pair hiệu lực', () => {
    assert.match(source, /const partnerTripId = pairActive/);
    assert.match(source, /findKepDetailPartnerTrip\(/);
  });
  test('partner vẫn nhúng qua getDriverTripDetail của chính tài xế (đồng bộ luật pair)', () => {
    assert.match(source, /getDriverTripDetail\(driverId, partnerTripId\)/);
  });
});
