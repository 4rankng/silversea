// SIL-1382 (DRI-03) — the pair-link gate on the ISSUE command (AC 236):
// 'Bật Kẹp theo từng dòng' only stamps the classification; the trip_pairs row
// is its own act (POST /trips/pairs). A Kẹp (DOUBLE) leg without its ACTIVE
// KEP pair row must be refused BEFORE the order goes out, the refusal naming
// the missing link. A pair whose trips.active_trip_pair_id stamps drifted away
// still passes — SIL-631: the trip_pairs row listing both legs is the identity.
// Harness: throwaway schema-only DB (dispatch-plan-reassign-issued-trip
// pattern) behind the REAL assertKepPairLinkForIssue.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { ApiError } from '../errors';
import type { Database } from '../db';
import type { assertKepPairLinkForIssue as AssertKepPairLinkForIssueFn } from '../services/dispatch-resource-availability.service';

const TMP_DB = `kep_pair_link_test_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

/** SIL-1382 verbatim — the refusal must name the missing link. */
const MISSING_LINK_MESSAGE =
  'Dòng này xếp loại Kẹp nhưng chưa có liên kết cặp với dòng Kẹp còn lại — hãy tạo cặp 2 dòng trước khi phát lệnh, hoặc bỏ phân loại Kẹp.';

let sql: postgres.Sql;
let db: Database;
let assertGate: typeof AssertKepPairLinkForIssueFn;
let customerId: number;
let routeId: number;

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
  // builds its drizzle client from process.env at module load, so the
  // throwaway-DB URL above must be set before these modules first evaluate.
  ({ db } = await import('../db'));
  ({ assertKepPairLinkForIssue: assertGate } = await import('../services/dispatch-resource-availability.service'));

  const [customer] = await sql`insert into customers (name, status) values ('Khách SIL-1382', 'ACTIVE') returning id`;
  customerId = customer.id;
  const [route] = await sql`insert into routes (name) values ('Tuyến SIL-1382') returning id`;
  routeId = route.id;
});

after(async () => {
  await sql.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

async function mkTrip(code: string): Promise<number> {
  const [trip] = await sql`
    insert into trips (customer_id, route_id, departure_date, trip_code, status)
    values (${customerId}, ${routeId}, '2026-11-30', ${code}, 'CREATED')
    returning id`;
  return trip.id;
}

async function mkPair(
  firstTripId: number,
  secondTripId: number,
  opts: { status?: string; kind?: string } = {},
): Promise<number> {
  const [pair] = await sql`
    insert into trip_pairs (status, pair_kind, first_trip_id, second_trip_id)
    values (${opts.status ?? 'ACTIVE'}, ${opts.kind ?? 'KEP'}, ${firstTripId}, ${secondTripId})
    returning id`;
  return pair.id;
}

function expectMissingLink(args: { classification: string | null; tripId: number | null }) {
  return assert.rejects(
    () => db.transaction((tx) => assertGate(tx, args)),
    (err: unknown) => err instanceof ApiError && err.message === MISSING_LINK_MESSAGE,
  );
}

describe('SIL-1382 (DRI-03) — assertKepPairLinkForIssue', () => {
  test('Kẹp (DOUBLE) chưa đủ tạo cặp (chưa có chuyến) → 409 nêu link còn thiếu', async () => {
    await expectMissingLink({ classification: 'DOUBLE', tripId: null });
  });

  test('Kẹp có chuyến nhưng chưa ghép cặp → 409 nêu link còn thiếu', async () => {
    const tripId = await mkTrip('SIL1382-1');
    await expectMissingLink({ classification: 'DOUBLE', tripId });
  });

  test('hàng KEP ACTIVE ở cả hai vị trí chân → phát lệnh được', async () => {
    const a = await mkTrip('SIL1382-2a');
    const b = await mkTrip('SIL1382-2b');
    await mkPair(a, b);
    await db.transaction((tx) => assertGate(tx, { classification: 'DOUBLE', tripId: a }));
    await db.transaction((tx) => assertGate(tx, { classification: 'DOUBLE', tripId: b }));
  });

  test('mất stamp active_trip_pair_id nhưng hàng cặp còn → vẫn qua (SIL-631)', async () => {
    const a = await mkTrip('SIL1382-3a');
    const b = await mkTrip('SIL1382-3b');
    await mkPair(a, b);
    await sql`update trips set active_trip_pair_id = null where id in (${a}, ${b})`;
    await db.transaction((tx) => assertGate(tx, { classification: 'DOUBLE', tripId: a }));
    await db.transaction((tx) => assertGate(tx, { classification: 'DOUBLE', tripId: b }));
  });

  test('hàng ghép BROKEN → 409', async () => {
    const a = await mkTrip('SIL1382-4a');
    const b = await mkTrip('SIL1382-4b');
    await mkPair(a, b, { status: 'BROKEN' });
    await expectMissingLink({ classification: 'DOUBLE', tripId: a });
  });

  test('hàng KẾT HỢP (KET_HOP) không phải link Kẹp → 409', async () => {
    const a = await mkTrip('SIL1382-5a');
    const b = await mkTrip('SIL1382-5b');
    await mkPair(a, b, { kind: 'KET_HOP' });
    await expectMissingLink({ classification: 'DOUBLE', tripId: a });
  });

  test('phân loại khác Kẹp (SINGLE/LCL/không phân loại) không cần link → qua', async () => {
    await db.transaction((tx) => assertGate(tx, { classification: 'SINGLE', tripId: null }));
    await db.transaction((tx) => assertGate(tx, { classification: 'LCL', tripId: null }));
    await db.transaction((tx) => assertGate(tx, { classification: null, tripId: null }));
  });
});

// SIL-1414 supersession (29/11 owner "fix them all" + QA-R13 #1414): the
// ISSUE PATH no longer runs this refusal — it calls ensureKepPairAtIssue,
// which pairs the sibling through the manual core. The gate function above
// stays as the standalone law; this pin freezes which one the issue path
// wires, so a refactor cannot silently reintroduce the refusal.
describe('SIL-1414 — issue path wires ensureKepPairAtIssue, not the refusal', () => {
  const source = readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../services/dispatch-planning-commands.service.ts'),
    'utf8',
  );
  test('issue path calls ensureKepPairAtIssue and never assertKepPairLinkForIssue', () => {
    assert.match(source, /ensureKepPairAtIssue\(tx, \{/);
    assert.doesNotMatch(source, /assertKepPairLinkForIssue/);
  });
});
