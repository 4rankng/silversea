// SIL-1449 (id 1922) — 'Nghỉ riêng' phải LƯU THẬT và giữ nguyên sau tải lại.
//
// QA fail #12857 (29/11 16:35, build 7f3c8512): click ô 25/11 'Chờ việc' →
// toast 'Đã lưu: Nghỉ riêng' nhưng ô vẫn 'Chờ việc' ngay sau khi bấm VÀ sau
// khi tải lại trang. Root cause: FE cũ gửi PERSONAL_LEAVE không kèm lý do →
// server trả HTTP 200 với kết quả 'rejected' (PERSONAL_LEAVE requires note,
// attendance.service batchUpsertWorkDays) → không có row nào được ghi, nhưng
// FE vẫn bịa 'Đã lưu'. Fix FE 32e7a6da (bắt buộc lý do + đọc kết quả từ chối
// mềm); file này pin NỬA BE của luật — persistence qua "tải lại":
//   - PERSONAL_LEAVE có lý do → row upsert (status + note), đọc lại vẫn thấy
//     (đây chính là 'giữ nguyên sau tải lại');
//   - thiếu lý do → soft reject, KHÔNG ghi gì, trạng thái cũ giữ nguyên.
//
// Harness: throwaway schema-only DB (dispatch-plan-reassign-issued-trip
// pattern) behind the REAL batchUpsertWorkDays.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import postgres from 'postgres';
import type { Database } from '../db';
import type { batchUpsertWorkDays as BatchUpsertWorkDaysFn } from '../services/attendance.service';

const TMP_DB = `personal_leave_persist_${Date.now().toString(36)}`;
const TMP_URL = 'postgres://postgres:postgres@localhost:5441/' + TMP_DB;
process.env.DATABASE_URL = TMP_URL;

let sql: postgres.Sql;
let db: Database;
let batchUpsert: typeof BatchUpsertWorkDaysFn;
let driverId: number;
let userId: number;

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
  ({ batchUpsertWorkDays: batchUpsert } = await import('../services/attendance.service'));

  const [driver] = await sql`insert into drivers (name, status) values ('Tài Xế Nghỉ Riêng', 'ACTIVE') returning id`;
  driverId = driver.id;
  const [user] = await sql`insert into users (username, email, full_name, password_hash, role)
    values ('kt-nghi-rieng', 'kt-nghi-rieng@test.vn', 'Kế Toán Nghỉ', 'x', 'MANAGER') returning id`;
  userId = user.id;
});

after(async () => {
  await sql.end();
  const admin = postgres('postgres://postgres:postgres@localhost:5441/postgres');
  await admin.unsafe(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
  await admin.end();
});

/** Đọc lại như trang được tải lại — chính bảng công phía server. */
async function reloadDays(): Promise<Array<{ date: string; status: string; note: string | null }>> {
  return sql`select date::text as date, status, note from driver_work_days where driver_id = ${driverId} order by date`;
}

describe('SIL-1449 — batchUpsertWorkDays lưu ngày nghỉ riêng trung thực', () => {
  test('repro QA (25/11 Chờ việc → nghỉ riêng CÓ lý do): upsert + đọc lại vẫn thấy (tải lại trang không mất)', async () => {
    // Trạng thái đầu đúng repro: ô 25/11 đang 'Chờ việc' (STANDBY).
    await sql`insert into driver_work_days (driver_id, date, status, created_by)
      values (${driverId}, '2026-11-25', 'STANDBY', ${userId})`;

    const results = await batchUpsert(driverId, [
      { date: '2026-11-25', status: 'PERSONAL_LEAVE', note: 'Việc gia đình' },
    ], userId);
    assert.equal(results[0]!.action, 'upserted', 'có lý do thì máy chủ PHẢI nhận (không soft-reject)');

    const days = await reloadDays();
    assert.equal(days.length, 1);
    assert.equal(days[0]!.status, 'PERSONAL_LEAVE', 'tải lại: ô phải là Nghỉ riêng, không còn Chờ việc');
    assert.equal(days[0]!.note, 'Việc gia đình', 'lý do kèm theo được giữ');
  });

  test('thiếu lý do → soft reject đúng reason, KHÔNG ghi gì, trạng thái cũ giữ nguyên', async () => {
    const [entry] = await sql`insert into driver_work_days (driver_id, date, status, created_by)
      values (${driverId}, '2026-11-26', 'STANDBY', ${userId}) returning id`;

    const results = await batchUpsert(driverId, [
      { date: '2026-11-26', status: 'PERSONAL_LEAVE', note: '   ' },
    ], userId);
    const [first] = results;
    assert.ok(first && typeof first === 'object' && 'action' in first && first.action === 'rejected');
    assert.ok(first && 'reason' in first, 'kết quả bị từ chối phải mang reason');
    assert.equal(first.reason, 'PERSONAL_LEAVE requires note');

    const days = await reloadDays();
    const day = days.find((d) => d.date === '2026-11-26');
    assert.equal(day?.status, 'STANDBY', 'ô vẫn Chờ việc — không có row nghỉ riêng nào được ghi');
    void entry;
  });

  test('đổi lý do ngày nghỉ riêng có sẵn → upsert cập nhật (không rơi về rejected)', async () => {
    await batchUpsert(driverId, [
      { date: '2026-11-27', status: 'PERSONAL_LEAVE', note: 'Lý do cũ' },
    ], userId);
    const results = await batchUpsert(driverId, [
      { date: '2026-11-27', status: 'PERSONAL_LEAVE', note: 'Lý do mới' },
    ], userId);
    assert.equal(results[0]!.action, 'upserted');

    const days = await reloadDays();
    const day = days.find((d) => d.date === '2026-11-27');
    assert.equal(day?.note, 'Lý do mới');
    assert.equal(day?.status, 'PERSONAL_LEAVE');
  });
});
