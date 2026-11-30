// SIL-1397 (DSP-06) — 'Đổi nhà xe/BKS' on a COST-LOCKED lot, behaviorally.
//
// QA fail 30/11 02:47 (build ecb72b26, lot QA-R13-LCL-A, shipment 1762):
// «Lưu xe/BKS» persisted the carrier (PATCH …/carrier 200) but POST
// /api/shipments/lcl/truck answered 409 «Lô hàng đã khóa chi phí…» — the
// plate never saved and the row stayed «Chờ bổ sung biển». The finance cost
// lock ("Khóa lô") freezes the money record (tổng phải thu/trả, nhóm chi
// phí, nhãn cảng — figures at lock time), never the BKS pair: BKS thực is
// vehicle identity ("đổi được nhà vận tải/xe/tài xế/moóc", KB §4.1.9) and
// the Debit Note reads the lock snapshot, not the live plate columns. Pins:
//   * the KB-allowed stage (issued, driver accepted = false, trip CREATED)
//     takes the plate write AND it persists (lot + fulfillment mirror);
//   * the billing plate (same command) passes too — neither plate is a cost
//     field;
//   * a COST-field write on the same locked lot still refuses with the
//     existing unlock copy, verbatim;
//   * the members read returns EVERY live member of the group (the form
//     lists off-page lots — "2 lô đổi được riêng" in one form).
//
// Harness: throwaway schema-only DB (dispatch-plan-reassign-issued-trip
// pattern) behind the REAL services.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';
import type { LclGroupActor } from '../services/lcl-grouping.service';
import type {
  updateLclGroupTruck as UpdateLclGroupTruckFn,
  setLclLotRevClass as SetLclLotRevClassFn,
  listLclCostGroupMembers as ListLclCostGroupMembersFn,
} from '../services/lcl-grouping.service';
import type { ApiError } from '../errors';

const TMP_DB = `truck_cost_lock_test_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let updateLclGroupTruck: typeof UpdateLclGroupTruckFn;
let setLclLotRevClass: typeof SetLclLotRevClassFn;
let listLclCostGroupMembers: typeof ListLclCostGroupMembersFn;
let COST_LOCKED_MESSAGE: string;
let actor: LclGroupActor;
let carrierId: number;
const GROUP_ID = 'grp-sil1397-qa';
// lot A = the QA-R13-LCL-A shape (shipment 1762); lot B = its group sibling
// (QA-R13-LCL-B / 1765) — the per-lot form must touch one, never both.
let lotAId: number;
let lotBId: number;
let ffAId: number;
let ffBId: number;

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
  // Dynamic imports are REQUIRED here (module-loading boundary): ../db builds
  // its drizzle client from process.env at module load.
  ({ updateLclGroupTruck, setLclLotRevClass, listLclCostGroupMembers } = await import('../services/lcl-grouping.service'));
  ({ SHIPMENT_COST_LOCKED_MESSAGE: COST_LOCKED_MESSAGE } = await import('../services/shipment-cost-lock.service'));

  const [user] = await sql`
    insert into users (username, email, full_name, password_hash, role)
    values ('qa-sil1397', 'qa-sil1397@test.local', 'QA SIL-1397', 'x', 'ADMIN')
    returning id`;
  actor = { userId: user.id, role: 'ADMIN', actorName: 'QA SIL-1397' };

  const [customer] = await sql`insert into customers (name, status) values ('Khách SIL-1397', 'ACTIVE') returning id`;
  const [carrier] = await sql`insert into customers (name, status, is_carrier) values ('QA BIZ29 Carrier', 'ACTIVE', true) returning id`;
  carrierId = carrier.id;
  const [route] = await sql`insert into routes (name) values ('Tuyến SIL-1397') returning id`;

  // Two LCL lots of one COST group — the QA-R13 group shape ('Nhóm ghép trả
  // ĐV · Lẻ'), each issued (DISPATCHED) with a CREATED trip the driver has
  // NOT accepted, and no plate yet («Chờ bổ sung biển»).
  const lotIds: number[] = [];
  const ffIds: number[] = [];
  for (const order of [1, 2]) {
    const [lot] = await sql`
      insert into shipments (customer_id, cargo_mode, shipment_code, status, cost_group_id, cost_group_order, bl_number)
      values (${customer.id}, 'LCL', ${`QA-R13-LCL-${order === 1 ? 'A' : 'B'}`}, 'DISPATCHED', ${GROUP_ID}, ${order}, ${`BL-R13-${order}`})
      returning id`;
    lotIds.push(lot.id);
    const [ff] = await sql`
      insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, dispatch_classification, source_shipment_version,
        planned_carrier_type, planned_external_carrier_id)
      values (${lot.id}, 'LCL_SHIPMENT', 'LCL', 'LCL', 1, 'EXTERNAL', ${carrierId})
      returning id`;
    ffIds.push(ff.id);
    const [trip] = await sql`
      insert into trips (customer_id, route_id, departure_date, shipment_id, fulfillment_id, status)
      values (${customer.id}, ${route.id}, '2026-11-30', ${lot.id}, ${ff.id}, 'CREATED')
      returning id`;
    await sql`insert into trip_carrier_info (trip_id, carrier_type, external_entity_id, external_entity_type)
      values (${trip.id}, 'EXTERNAL', ${carrierId}, 'CUSTOMER')`;
    // The finance cost lock: active, frozen at the current lot version.
    await sql`insert into shipment_cost_locks (shipment_id, shipment_version_at_lock, cost_snapshot, locked_by)
      values (${lot.id}, 1, '{}'::jsonb, ${user.id})`;
  }
  [lotAId, lotBId] = lotIds;
  [ffAId, ffBId] = ffIds;
});

after(async () => {
  await sql.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

describe('SIL-1397 — cost-locked lot takes plate edits; cost fields keep the freeze', () => {
  test('QA repro stage (issued, CREATED trip, chưa nhận lệnh): BKS thực saves AND persists per-lot', async () => {
    const result = await updateLclGroupTruck(
      { shipmentId: lotAId, actualTruckNo: '29H-12345', applyToGroup: false },
      actor,
    );
    assert.deepEqual(result.updatedShipmentIds, [lotAId], 'per-lot mode touches the named lot alone');

    const [lot] = await sql`select actual_truck_no from shipments where id = ${lotAId}`;
    assert.equal(lot.actual_truck_no, '29H-12345', 'the plate must persist on the lot');
    const [ffA] = await sql`select planned_vehicle_plate_number from shipment_fulfillments where id = ${ffAId}`;
    assert.equal(ffA.planned_vehicle_plate_number, '29H-12345', "the lot's phân bổ xe mirror follows");
    // The group sibling is untouched (2 lô đổi được riêng, không ép 1 biển số chung).
    const [ffB] = await sql`select planned_vehicle_plate_number from shipment_fulfillments where id = ${ffBId}`;
    assert.equal(ffB.planned_vehicle_plate_number, null);
    const [lotB] = await sql`select actual_truck_no from shipments where id = ${lotBId}`;
    assert.equal(lotB.actual_truck_no, null);
  });

  test('the billing plate passes the same lock — neither plate is a cost field', async () => {
    const result = await updateLclGroupTruck(
      { shipmentId: lotBId, billingTruckNo: '29H-99999' },
      actor,
    );
    assert.deepEqual(result.updatedShipmentIds, [lotBId]);
    const [lot] = await sql`select billing_truck_no from shipments where id = ${lotBId}`;
    assert.equal(lot.billing_truck_no, '29H-99999');
  });

  test('a COST-field write on the same locked lot still refuses with the existing unlock copy', async () => {
    let refused: ApiError | null = null;
    try {
      await setLclLotRevClass({ shipmentId: lotAId, freightRevenue: 1 }, actor);
    } catch (error) {
      refused = error as ApiError;
    }
    assert.ok(refused, 'the money channel must still be frozen');
    assert.equal(refused.statusCode, 409);
    assert.equal(refused.message, COST_LOCKED_MESSAGE);
  });

  test('the members read returns EVERY live member of the group across pages', async () => {
    const members = await listLclCostGroupMembers(GROUP_ID);
    assert.equal(members.length, 2);
    assert.deepEqual(members.map((member) => member.shipmentId), [lotAId, lotBId], 'ordered by Lô 1, Lô 2');
    assert.deepEqual(members.map((member) => member.order), [1, 2]);
    for (const member of members) {
      assert.equal(member.fulfillmentId, member.shipmentId === lotAId ? ffAId : ffBId);
      assert.equal(member.carrierType, 'EXTERNAL');
      assert.equal(member.externalCarrierId, carrierId);
      assert.equal(member.carrierName, 'QA BIZ29 Carrier');
    }
    // The seed read is versioned live: lot A's fulfillment version already
    // carries the plate-mirror bump from the pin above (expectedVersion for
    // the form's carrier writes), lot B stays at its seeded version.
    assert.equal(members[0]!.fulfillmentVersion, 2);
    assert.equal(members[1]!.fulfillmentVersion, 1);
    // The form's BKS seed chain: the persisted per-lot plate, else the lot's
    // own BKS thực (lot A now plated by the pin above).
    assert.equal(members[0]!.assignedPlate, '29H-12345');
    assert.equal(members[0]!.actualTruckNo, '29H-12345');
    assert.equal(members[1]!.assignedPlate, null);
  });
});
