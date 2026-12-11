// SIL-1543 regression — /dispatch-detail ("Kế hoạch Chi tiết") server-side
// ordering keeps merged LCL lots belonging to the same group contiguous in
// ascending group-order, even when members carry different transport dates,
// mixed directions, or interleaved fulfillment ids — and stays consistent
// across pagination boundaries while keeping FCL order untouched.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';
import { Role } from '@tingting/shared';
import type * as detailPlanRead from '../services/dispatch-planning-detail-plan-read.service';
import type { AuthUser } from '../middleware/auth';

const TMP_DB = `dispatch_detail_lcl_group_order_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let listDispatchDetailPlanRows: typeof detailPlanRead['listDispatchDetailPlanRows'];

let dispatcherId: number;
let customerId: number;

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

  const [user] = await sql`insert into users (username, email, full_name, password_hash, role)
    values ('disp-lcl-order', 'disp-lcl-order@test.vn', 'Điều vận LCL', 'x', 'DISPATCHER') returning id`;
  dispatcherId = user.id;
  const [customer] = await sql`insert into customers (name) values ('Khách ghép lô LCL') returning id`;
  customerId = customer.id;
  const [ct20] = await sql`insert into container_types (code, name) values ('20DC', '20''DC') returning id`;
  const [ct40] = await sql`insert into container_types (code, name) values ('40HC', '40''HC') returning id`;

  const insertFcl = async (code: string, bl: string, ctId: number, edd: string) => {
    const [sh] = await sql`
      insert into shipments (customer_id, cargo_mode, trade_direction, shipment_code, bl_number, status, expected_delivery_date, created_by)
      values (${customerId}, 'FCL', 'IMPORT', ${code}, ${bl}, 'READY_FOR_DISPATCH', ${edd}, ${dispatcherId})
      returning id`;
    const [cont] = await sql`
      insert into shipment_containers (shipment_id, container_type_id, container_number)
      values (${sh.id}, ${ctId}, ${code})
      returning id`;
    await sql`
      insert into shipment_fulfillments (shipment_id, shipment_container_id, fulfillment_type, cargo_mode, source_shipment_version, dispatch_classification)
      values (${sh.id}, ${cont.id}, 'FCL_CONTAINER', 'FCL', 1, 'SINGLE')`;
  };

  const insertLcl = async (opts: {
    code: string;
    bl: string;
    direction: 'IMPORT' | 'EXPORT';
    edd: string;
    costGroupId?: string | null;
    costGroupOrder?: number | null;
    revGroupId?: string | null;
    revGroupOrder?: number | null;
  }) => {
    const blNumber = opts.direction === 'IMPORT' ? opts.bl : null;
    const bookingRef = opts.direction === 'EXPORT' ? opts.bl : null;
    const [sh] = await sql`
      insert into shipments (
        customer_id, cargo_mode, trade_direction, shipment_code, bl_number, booking_ref, status,
        expected_delivery_date, cost_group_id, cost_group_order, rev_group_id, rev_group_order, created_by
      )
      values (
        ${customerId}, 'LCL', ${opts.direction}, ${opts.code}, ${blNumber}, ${bookingRef}, 'READY_FOR_DISPATCH',
        ${opts.edd}, ${opts.costGroupId ?? null}, ${opts.costGroupOrder ?? null},
        ${opts.revGroupId ?? null}, ${opts.revGroupOrder ?? null}, ${dispatcherId}
      )
      returning id`;
    await sql`
      insert into shipment_fulfillments (shipment_id, fulfillment_type, cargo_mode, source_shipment_version, dispatch_classification)
      values (${sh.id}, 'LCL_SHIPMENT', 'LCL', 1, 'LCL')`;
  };

  // FCL rows (must stay ahead of all LCL rows in 20' -> 40' order).
  await insertFcl('FCL-40-1', 'BL-FCL-40', ct40.id, '2026-12-01');
  await insertFcl('FCL-20-1', 'BL-FCL-20', ct20.id, '2026-12-10');

  // COST group A: two lots 14 days apart, inserted with order 2 AFTER an ungrouped lot.
  const grpA = '11111111-1111-4111-8111-111111111111';
  // COST group B: three lots with mixed IMPORT/EXPORT direction and scrambled orders.
  const grpB = '22222222-2222-4222-8222-222222222222';
  // REV-only group C: two lots on different dates.
  const grpC = '33333333-3333-4333-8333-333333333333';

  await insertLcl({ code: 'LCL-A1', bl: 'BL-A1', direction: 'IMPORT', edd: '2026-12-01', costGroupId: grpA, costGroupOrder: 1 });
  await insertLcl({ code: 'LCL-SOLO-MID', bl: 'BL-SOLO', direction: 'IMPORT', edd: '2026-12-05' });
  await insertLcl({ code: 'LCL-B2', bl: 'BL-B2', direction: 'IMPORT', edd: '2026-12-04', costGroupId: grpB, costGroupOrder: 2 });
  await insertLcl({ code: 'LCL-C2', bl: 'BL-C2', direction: 'IMPORT', edd: '2026-12-12', revGroupId: grpC, revGroupOrder: 2 });
  await insertLcl({ code: 'LCL-B1', bl: 'BL-B1', direction: 'EXPORT', edd: '2026-12-03', costGroupId: grpB, costGroupOrder: 1 });
  await insertLcl({ code: 'LCL-A2', bl: 'BL-A2', direction: 'IMPORT', edd: '2026-12-15', costGroupId: grpA, costGroupOrder: 2 });
  await insertLcl({ code: 'LCL-B3', bl: 'BL-B3', direction: 'IMPORT', edd: '2026-12-02', costGroupId: grpB, costGroupOrder: 3 });
  await insertLcl({ code: 'LCL-C1', bl: 'BL-C1', direction: 'IMPORT', edd: '2026-12-10', revGroupId: grpC, revGroupOrder: 1 });

  // Dynamic import required by the temp-DB harness: static import would bind
  // db before DATABASE_URL points at TMP_URL.
  const mod = await import('../services/dispatch-planning-detail-plan-read.service');
  listDispatchDetailPlanRows = mod.listDispatchDetailPlanRows;
});

after(async () => {
  await sql?.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

function dispatcherActor(): AuthUser {
  return {
    userId: dispatcherId,
    username: 'disp-lcl-order',
    email: 'disp-lcl-order@test.vn',
    fullName: 'Điều vận LCL',
    role: Role.DISPATCHER,
  };
}

describe('dispatch-detail LCL merge-group contiguous ordering (SIL-1543)', () => {
  test('orders merged LCL lots adjacent in group-order across dates and directions while preserving FCL order', async () => {
    const res = await listDispatchDetailPlanRows({
      actor: dispatcherActor(),
      page: 1,
      limit: 50,
    });
    assert.equal(res.total, 10);
    assert.deepEqual(
      res.items.map((item) => item.docs.billNumber),
      [
        // FCL priority unchanged: 20' -> 40'.
        'BL-FCL-20',
        'BL-FCL-40',
        // Group A anchors at IMPORT 2026-12-01, members in order 1 -> 2 even though A2 is 2026-12-15.
        'BL-A1',
        'BL-A2',
        // Group B anchors at IMPORT 2026-12-02 (earliest member B3), members stay contiguous in order 1 -> 2 -> 3 despite B1 being EXPORT.
        'BL-B1',
        'BL-B2',
        'BL-B3',
        // Ungrouped LCL stays at its own 2026-12-05 position.
        'BL-SOLO',
        // REV-only Group C anchors at IMPORT 2026-12-10, members in order 1 -> 2.
        'BL-C1',
        'BL-C2',
      ],
    );
  });

  test('pagination slices follow the exact same contiguous group order without drops or duplicates', async () => {
    const [p1, p2, p3] = await Promise.all([
      listDispatchDetailPlanRows({ actor: dispatcherActor(), page: 1, limit: 4 }),
      listDispatchDetailPlanRows({ actor: dispatcherActor(), page: 2, limit: 4 }),
      listDispatchDetailPlanRows({ actor: dispatcherActor(), page: 3, limit: 4 }),
    ]);
    assert.deepEqual(
      [...p1.items, ...p2.items, ...p3.items].map((item) => item.docs.billNumber),
      [
        'BL-FCL-20',
        'BL-FCL-40',
        'BL-A1',
        'BL-A2',
        'BL-B1',
        'BL-B2',
        'BL-B3',
        'BL-SOLO',
        'BL-C1',
        'BL-C2',
      ],
    );
  });
});
