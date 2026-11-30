import { db, type Executor, type Tx } from '../db';
import { runInTx } from '../lib/tx';
import * as s from '../db/schema';
import { eq, and, isNull, ne, inArray } from 'drizzle-orm';
import { ApiError } from '../errors';
import { TxnType } from '@tingting/shared';
import { LedgerService } from './ledger.service';
import { computeLiveSalary } from './salary-calculation.service';
import { restoreSalarySnapshot, attendanceFingerprint } from './salary-confirmed-snapshot';
import { lockApplicationOwnedUniqueness, lockApplicationOwnedUniquenessSet } from './application-owned-uniqueness.service';
import { getClosedPeriodLock, resolveSalaryPeriodAuthority } from './period-lock.service';
import { getWorkDays, type ConfirmationMap } from './attendance-summary.service';


/** Convert a Date to a YYYY-MM-DD string in the Asia/Ho_Chi_Minh business timezone. */
function toBusinessDate(value: Date | null | undefined): string | null {
  if (!value) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  return year && month && day ? `${year}-${month}-${day}` : null;
}

async function lockSalaryConfirmation(tx: Tx, driverId: number, year: number, month: number): Promise<void> {
  await lockApplicationOwnedUniqueness(tx, 'salary-confirmation', [driverId, year, month]);
}

function parseIsoDate(date: string): Date {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new ApiError(400, `Ngày không hợp lệ: ${date}`);
  }
  return parsed;
}

/**
 * SIL-1421 — the two locks word themselves by SCOPE. A per-driver confirm locks
 * THAT driver's bảng công and says so; only a real chốt kỳ locks the whole kỳ
 * and may say 'Kỳ lương … đã khóa'. QA saw the summary say 'Kỳ lương chưa được
 * chốt' (period still open) while the calendar claimed the period was confirmed
 * — the per-driver gate was borrowing the period's wording. When both locks
 * stand the PERIOD lock wins the wording, matching the calendar banner.
 */
export async function assertWorkDaysEditable(
  executor: Executor,
  driverId: number,
  year: number,
  month: number,
): Promise<void> {
  const closedLock = await getClosedPeriodLock(
    executor,
    await resolveSalaryPeriodAuthority(`${year}-${String(month).padStart(2, '0')}`),
  );
  if (closedLock) {
    throw new ApiError(
      409,
      `Kỳ lương ${closedLock.periodKey} đã khóa. Sau khi chốt chỉ được xử lý bằng điều chỉnh bổ sung, không sửa trực tiếp ngày công cũ.`,
    );
  }
  const [confirmation] = await executor.select({ status: s.salaryConfirmations.status })
    .from(s.salaryConfirmations)
    .where(and(
      eq(s.salaryConfirmations.driverId, driverId),
      eq(s.salaryConfirmations.year, year),
      eq(s.salaryConfirmations.month, month),
    ))
    .limit(1);
  if (confirmation?.status === 'CONFIRMED') {
    throw new ApiError(400, 'Bảng công của lái xe này đã xác nhận, không thể chỉnh sửa ngày công');
  }
}

/**
 * Batch upsert work days. Used by the calendar UI to save multiple day changes at once.
 * Each item: { date, status: 'TRIP_DAY' | 'STANDBY' | 'PERSONAL_LEAVE' | 'WEEKLY_OFF' | null } - null means clear.
 */
export async function batchUpsertWorkDays(
  driverId: number,
  items: Array<{ date: string; status: 'TRIP_DAY' | 'STANDBY' | 'PERSONAL_LEAVE' | 'WEEKLY_OFF' | null; note?: string | null }>,
  createdBy: number,
  transaction?: Tx,
) {
  const execute = async (tx: Tx) => {
    const results = [];
    // One canonical-order advisory-lock acquisition and one pre-read of the
    // affected rows instead of a lock+select per item. `existingByDate` is
    // updated as this loop writes, so duplicate dates in `items` still see
    // the loop's own earlier writes (sequential visibility preserved).
    await lockApplicationOwnedUniquenessSet(
      tx,
      items.map((item) => ({ scope: 'driver-work-day', parts: [driverId, item.date] })),
    );
    const dates = [...new Set(items.map((item) => item.date))];
    const existingRows = dates.length > 0
      ? await tx.select().from(s.driverWorkDays)
        .where(and(eq(s.driverWorkDays.driverId, driverId), inArray(s.driverWorkDays.date, dates)))
      : [];
    const existingByDate = new Map(existingRows.map((row) => [row.date, row]));
    for (const item of items) {
      const existing = existingByDate.get(item.date);
      if (item.status === null) {
        // Delete/clear the work day
        if (existing) {
          // Reject deletion of trip-linked TRIP_DAY records
          if (existing.tripId) {
            results.push({ date: item.date, action: 'rejected', reason: 'TRIP_DAY locked (trip-linked)' });
            continue;
          }
          await tx.delete(s.driverWorkDays).where(eq(s.driverWorkDays.id, existing.id));
          existingByDate.delete(item.date);
        }
        results.push({ date: item.date, action: 'deleted' });
      } else {
        // Upsert the work day
        if (item.status === 'PERSONAL_LEAVE' && !(item.note ?? '').trim()) {
          results.push({ date: item.date, action: 'rejected', reason: 'PERSONAL_LEAVE requires note' });
          continue;
        }
        if (item.status === 'TRIP_DAY') {
          results.push({
            date: item.date,
            action: 'rejected',
            reason: existing?.tripId
              ? 'TRIP_DAY derived from trip completion cannot be edited manually'
              : 'Manual TRIP_DAY is not allowed',
          });
          continue;
        }
        // Reject status changes on trip-linked records (TRIP_DAY from sync)
        if (existing?.tripId) {
          results.push({ date: item.date, action: 'rejected', reason: 'TRIP_DAY locked (trip-linked)' });
          continue;
        }
        const [result] = existing
          ? await tx.update(s.driverWorkDays)
            .set({
              status: item.status,
              note: item.note ?? null,
              tripId: null,
              updatedAt: new Date(),
            })
            .where(eq(s.driverWorkDays.id, existing.id))
            .returning()
          : await tx.insert(s.driverWorkDays)
            .values({ driverId, date: item.date, status: item.status, note: item.note ?? null, createdBy, tripId: null })
            .returning();
        existingByDate.set(item.date, result);
        results.push({ date: item.date, action: 'upserted', result });
      }
    }
    return results;
  };
  return runInTx(transaction, execute);
}

/**
 * Sync TRIP_DAY records when a trip transitions to IN_TRANSIT or COMPLETED.
 * Called from trip service after status change.
 */
export async function syncTripWorkDays(
  driverId: number,
  tripId: number,
  departureDate: string,
  arrivalDate: string | null,
  createdBy?: number | null,
  executor: Executor = db,
) {
  const endDate = arrivalDate || departureDate;

  const start = parseIsoDate(departureDate);
  const end = parseIsoDate(endDate);

  // Collect all dates in range
  const dates: string[] = [];
  const cur = new Date(start);
  while (cur.getTime() <= end.getTime()) {
    dates.push(cur.toISOString().split('T')[0]);
    cur.setUTCDate(cur.getUTCDate() + 1);
  }

  const execute = async (executor: Executor) => {
    // One canonical-order advisory-lock acquisition + one pre-read for the
    // whole date range instead of a lock+select per day. Contribution rules
    // are unchanged and per-day writes stay as they were.
    await lockApplicationOwnedUniquenessSet(
      executor,
      dates.map((date) => ({ scope: 'driver-work-day', parts: [driverId, date] })),
    );
    const existingRows = dates.length > 0
      ? await executor.select({ id: s.driverWorkDays.id, date: s.driverWorkDays.date, existingTripId: s.driverWorkDays.tripId })
        .from(s.driverWorkDays)
        .where(and(
          eq(s.driverWorkDays.driverId, driverId),
          inArray(s.driverWorkDays.date, dates),
        ))
      : [];
    const existingByDate = new Map(existingRows.map((row) => [row.date, row]));

    for (const date of dates) {
      const existing = existingByDate.get(date);

      if (existing) {
        // Contribution-aware: preserve existing trip attribution if another
        // trip already owns this day.  Only overwrite when the record has no
        // trip link (manual entry) or already points to the same trip.
        if (existing.existingTripId != null && existing.existingTripId !== tripId) {
          continue;
        }
        await executor.update(s.driverWorkDays)
          .set({
            status: 'TRIP_DAY',
            tripId,
            updatedAt: new Date(),
          })
          .where(eq(s.driverWorkDays.id, existing.id));
        continue;
      }

      await executor.insert(s.driverWorkDays)
        .values({ driverId, date, status: 'TRIP_DAY', tripId, note: null, createdBy: createdBy ?? null });
    }
  };

  if (executor === db) {
    await db.transaction(execute);
    return;
  }
  await execute(executor);
}

/**
 * Remove TRIP_DAY records for a canceled trip.
 * Contribution-aware: if another active trip also covers the same day,
 * reassign the tripId instead of deleting.  Only deletes when no other
 * trip contributes.
 */
export async function removeTripWorkDays(
  driverId: number,
  tripId: number,
  executor: Executor = db,
) {
  const execute = async (executor: Executor) => {
    // Find all work day records currently attributed to this trip
    const affectedDays = await executor.select({
      id: s.driverWorkDays.id,
      date: s.driverWorkDays.date,
    })
      .from(s.driverWorkDays)
      .where(and(
        eq(s.driverWorkDays.driverId, driverId),
        eq(s.driverWorkDays.tripId, tripId),
        eq(s.driverWorkDays.status, 'TRIP_DAY'),
      ));

    if (affectedDays.length === 0) return;

    // Find other active trips for this driver whose date range may overlap
    const otherTrips = await executor.select({
      id: s.trips.id,
      departureDate: s.trips.departureDate,
      completedAt: s.trips.completedAt,
    })
      .from(s.trips)
      .where(and(
        eq(s.trips.driverId, driverId),
        ne(s.trips.id, tripId),
        ne(s.trips.status, 'CANCELED'),
        isNull(s.trips.deletedAt),
      ));

    for (const day of affectedDays) {
      // Check if another trip's date range covers this day.
      // A trip covers a date when departureDate <= date <= end, where end is
      // the completedAt business-date (if completed) or departureDate itself
      // (single-day trip / still in transit with unknown end).
      const coveringTrip = otherTrips.find((other) => {
        const otherStart = other.departureDate;
        const otherEnd = toBusinessDate(other.completedAt) ?? other.departureDate;
        return day.date >= otherStart && day.date <= otherEnd;
      });

      if (coveringTrip) {
        await executor.update(s.driverWorkDays)
          .set({ tripId: coveringTrip.id, updatedAt: new Date() })
          .where(eq(s.driverWorkDays.id, day.id));
      } else {
        await executor.delete(s.driverWorkDays)
          .where(eq(s.driverWorkDays.id, day.id));
      }
    }
  };

  if (executor === db) {
    await db.transaction(execute);
    return;
  }
  await execute(executor);
}

export interface SalaryConfirmationRecord {
  id: number;
  driverId: number;
  year: number;
  month: number;
  status: 'DRAFT' | 'CONFIRMED';
  confirmedBy: number | null;
  confirmedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export async function getSalaryConfirmationRecord(
  driverId: number,
  year: number,
  month: number,
  executor: Executor = db,
): Promise<SalaryConfirmationRecord | null> {
  const [confirmation] = await executor.select({
    id: s.salaryConfirmations.id,
    driverId: s.salaryConfirmations.driverId,
    year: s.salaryConfirmations.year,
    month: s.salaryConfirmations.month,
    status: s.salaryConfirmations.status,
    confirmedBy: s.salaryConfirmations.confirmedBy,
    confirmedAt: s.salaryConfirmations.confirmedAt,
    createdAt: s.salaryConfirmations.createdAt,
    updatedAt: s.salaryConfirmations.updatedAt,
  }).from(s.salaryConfirmations)
    .where(and(
      eq(s.salaryConfirmations.driverId, driverId),
      eq(s.salaryConfirmations.year, year),
      eq(s.salaryConfirmations.month, month),
    ))
    .limit(1);
  return confirmation ?? null;
}

/**
 * Compute the full salary breakdown for a driver in a month.
 * @param confirmationMap Optional pre-fetched confirmation map (avoids N+1 in batch calls).
 */
/** A confirmed payslip is immutable; later operational days remain available for reconciliation. */
export async function computeSalary(
  driverId: number, year: number, month: number,
  confirmationMap?: ConfirmationMap, executor: Executor = db,
) {
  const confirmation = confirmationMap?.get(driverId) ?? (await executor.select({
    status: s.salaryConfirmations.status,
    confirmedBy: s.salaryConfirmations.confirmedBy,
    confirmedAt: s.salaryConfirmations.confirmedAt,
    salarySnapshot: s.salaryConfirmations.salarySnapshot,
  }).from(s.salaryConfirmations).where(and(
    eq(s.salaryConfirmations.driverId, driverId),
    eq(s.salaryConfirmations.year, year), eq(s.salaryConfirmations.month, month),
  )).limit(1))[0];
  const frozen = confirmation?.status === 'CONFIRMED'
    ? restoreSalarySnapshot<Awaited<ReturnType<typeof computeLiveSalary>>>(confirmation.salarySnapshot, driverId, year, month)
    : null;
  if (frozen) {
    const currentDays = await getWorkDays(driverId, frozen.periodStart, frozen.periodEnd, executor);
    return {
      ...frozen, confirmationStatus: 'CONFIRMED',
      confirmedBy: confirmation!.confirmedBy, confirmedAt: confirmation!.confirmedAt,
      salarySnapshotState: 'CONFIRMED' as const,
      salaryReconciliationRequired: attendanceFingerprint(currentDays) !== attendanceFingerprint(frozen.workDays),
    };
  }
  return {
    ...await computeLiveSalary(driverId, year, month, confirmationMap, executor),
    salarySnapshotState: confirmation?.status === 'CONFIRMED' ? 'UNAVAILABLE' as const : 'LIVE' as const,
    salaryReconciliationRequired: confirmation?.status === 'CONFIRMED',
  };
}

/**
 * Compute salary summaries for ALL active drivers in a given month/year.
 * Active means the live driver profile (deletedAt null) that is also
 * status='ACTIVE' — a retired (INACTIVE) driver leaves the Lương & Chấm công
 * roster, its "Tổng lái xe" KPI and its "Lái xe (N)" list count together
 * (ticket 18/11 Task 3.5b: one roster, one count law).
 */
export async function computeAllDriverSalaries(year: number, month: number) {
  const drivers = await db.select({
    id: s.drivers.id,
    name: s.drivers.name,
    // Mã nhân viên (business identifier) — phân biệt lái xe trùng tên trong
    // danh sách lương và hộp ghi thanh toán; thiếu thì hiển thị "—".
    code: s.drivers.code,
    // SIL-1448 round 3 — hai người KHÁC nhau có thể mang cùng một mã
    // (QAPAY1128 trên cả driver 42 lẫn 43): SĐT + GPLX + biển số xe được
    // phân công là bộ nhận diện nghiệp vụ phân biệt — không bao giờ lộ khóa
    // dòng kỹ thuật (id/userId/truckId) ra màn hình.
    phone: s.drivers.phone,
    licenseNumber: s.drivers.licenseNumber,
    assignedTruckId: s.drivers.assignedTruckId,
    baseSalary: s.drivers.baseSalary,
    status: s.drivers.status,
    // FB-103 (ticket 171026215600) — hiển thị "Hình thức lương" trên card
    // tổng kết lương và khởi tạo dialog "Sửa lương cứng".
    salaryMode: s.drivers.salaryMode,
  }).from(s.drivers)
    .where(and(isNull(s.drivers.deletedAt), eq(s.drivers.status, 'ACTIVE')))
    .orderBy(s.drivers.name);

  // Batch-lookup biển số xe cho các lái xe được phân công (định danh nghiệp
  // vụ "Xe: 51D-…" thay vì khóa kỹ thuật truckId).
  const truckIds = [...new Set(drivers.map((driver) => driver.assignedTruckId).filter((id): id is number => id !== null))];
  const plateByTruckId = truckIds.length > 0
    ? new Map((await db.select({ id: s.trucks.id, licensePlate: s.trucks.licensePlate })
      .from(s.trucks)
      .where(inArray(s.trucks.id, truckIds))).map((truck) => [truck.id, truck.licensePlate]))
    : new Map<number, string>();
  const roster = drivers.map((driver) => ({
    ...driver,
    assignedTruckPlate: driver.assignedTruckId === null ? null : plateByTruckId.get(driver.assignedTruckId) ?? null,
  }));

  // Batch-fetch all confirmations for this month (eliminates N+1)
  const confirmations = await db.select({
    driverId: s.salaryConfirmations.driverId,
    status: s.salaryConfirmations.status,
    confirmedBy: s.salaryConfirmations.confirmedBy,
    confirmedAt: s.salaryConfirmations.confirmedAt,
    salarySnapshot: s.salaryConfirmations.salarySnapshot,
  }).from(s.salaryConfirmations)
    .where(and(
      eq(s.salaryConfirmations.year, year),
      eq(s.salaryConfirmations.month, month),
    ));

  const confirmationMap = new Map(
    confirmations.map(c => [c.driverId, c]),
  );

  const summaries = await Promise.all(
    roster.map(async (driver) => {
      try {
        const salary = await computeSalary(driver.id, year, month, confirmationMap);
        return { ...driver, salary };
      } catch (err) {
        console.error(`[salary] computeSalary failed for driver ${driver.id}:`, err);
        return { ...driver, salary: null };
      }
    })
  );

  return { year, month, items: summaries };
}

/**
 * SIL-1419 — the standing SAL-CONF credit of one confirmation: Σ(DRIVER_SALARY
 * credit − debit) − Σ(UNLOCK_REVERSAL debit) over the rows keyed to its
 * receiptId. A confirm → unconfirm → confirm cycle reuses the receiptId, so
 * raw row existence cannot answer "is the payable credit posted" — the
 * standing net can.
 */
async function salaryCreditStanding(executor: Executor, driverId: number, receiptId: string): Promise<number> {
  const postings = await executor.select({
    txnType: s.ledger.txnType,
    debit: s.ledger.debit,
    credit: s.ledger.credit,
  })
    .from(s.ledger)
    .where(and(
      eq(s.ledger.entityType, 'DRIVER'),
      eq(s.ledger.entityId, driverId),
      eq(s.ledger.receiptId, receiptId),
    ));
  let standing = 0;
  for (const row of postings) {
    if (row.txnType === 'DRIVER_SALARY') standing += Number(row.credit) - Number(row.debit);
    if (row.txnType === 'UNLOCK_REVERSAL') standing -= Number(row.debit);
  }
  return standing;
}

/**
 * SIL-1419 — materialize one confirmation's payable credit up to its confirmed
 * snapshot net ('payable = tổng lương đã confirm − đã trả'). Idempotent: posts
 * only the shortfall against the standing credit, so it is safe to re-run for
 * months confirmed before this credit existed.
 */
async function ensureSalaryCreditPosted(
  executor: Executor,
  driverId: number,
  confirmation: { id: number; year: number; month: number; salarySnapshot: unknown },
): Promise<void> {
  const snapshot = confirmation.salarySnapshot as { netSalary?: number | string } | null;
  const netSalary = Math.round(Number(snapshot?.netSalary ?? 0));
  if (netSalary <= 0) return;
  const receiptId = `SAL-CONF:${confirmation.id}`;
  const shortfall = netSalary - await salaryCreditStanding(executor, driverId, receiptId);
  if (shortfall < 1) return;
  await LedgerService.postEntry(executor, {
    txnType: TxnType.DRIVER_SALARY,
    entityType: 'DRIVER',
    entityId: driverId,
    debit: 0,
    credit: shortfall,
    receiptId,
    note: `Lương tháng ${String(confirmation.month).padStart(2, '0')}/${confirmation.year} đã xác nhận`,
  });
}

/**
 * SIL-1419 — 'lương đã confirm phải trả được': every CONFIRMED month of the
 * driver owes its snapshot net on the DRIVER ledger. The payout guards call
 * this before reading the payable balance so a month confirmed before the
 * SAL-CONF credit existed can still be paid; the confirm path calls it for the
 * freshly confirmed month. Serializes on the DRIVER entity lock (re-entrant
 * where the caller already holds it).
 */
export async function ensureDriverSalaryPayable(executor: Executor, driverId: number): Promise<void> {
  await LedgerService.lockEntity(executor, 'DRIVER', driverId);
  const confirmed = await executor.select({
    id: s.salaryConfirmations.id,
    year: s.salaryConfirmations.year,
    month: s.salaryConfirmations.month,
    salarySnapshot: s.salaryConfirmations.salarySnapshot,
  })
    .from(s.salaryConfirmations)
    .where(and(
      eq(s.salaryConfirmations.driverId, driverId),
      eq(s.salaryConfirmations.status, 'CONFIRMED'),
    ));
  for (const confirmation of confirmed) {
    await ensureSalaryCreditPosted(executor, driverId, confirmation);
  }
}

/**
 * Confirm a salary period for a driver (DRAFT → CONFIRMED).
 * Upserts a salary_confirmations row.
 */
export async function confirmSalary(
  driverId: number,
  year: number,
  month: number,
  userId: number,
  transaction?: Tx,
) {
  const execute = async (tx: Tx) => {
    const [driver] = await tx.select({ id: s.drivers.id })
      .from(s.drivers)
      .where(and(eq(s.drivers.id, driverId), isNull(s.drivers.deletedAt)))
      .limit(1);
    if (!driver) throw new ApiError(404, 'Không tìm thấy lái xe');

    const now = new Date();
    await lockSalaryConfirmation(tx, driverId, year, month);

    const [existing] = await tx.select()
      .from(s.salaryConfirmations)
      .where(and(
        eq(s.salaryConfirmations.driverId, driverId),
        eq(s.salaryConfirmations.year, year),
        eq(s.salaryConfirmations.month, month),
      ))
      .limit(1);

    if (existing?.status === 'CONFIRMED') {
      // SIL-1419 — re-confirming must heal, not just early-return: months
      // confirmed before the SAL-CONF payable credit existed stay payable.
      await ensureDriverSalaryPayable(tx, driverId);
      return { confirmation: existing, salary: await computeSalary(driverId, year, month, undefined, tx) };
    }
    const liveSalary = await computeLiveSalary(driverId, year, month, undefined, tx);
    const salarySnapshot = JSON.parse(JSON.stringify({ ...liveSalary, snapshotVersion: 1 }));
    const [confirmation] = existing
      ? await tx.update(s.salaryConfirmations)
        .set({
          status: 'CONFIRMED',
          salarySnapshot,
          confirmedBy: userId,
          confirmedAt: now,
          updatedAt: now,
        })
        .where(eq(s.salaryConfirmations.id, existing.id))
        .returning()
      : await tx.insert(s.salaryConfirmations)
        .values({
          driverId,
          year,
          month,
          status: 'CONFIRMED',
          salarySnapshot,
          confirmedBy: userId,
          confirmedAt: now,
        })
        .returning();

    const salary = await computeSalary(driverId, year, month, undefined, tx);

    // SIL-1419 — a CONFIRMED salary is a payable: materialize ONE DRIVER_SALARY
    // credit (netSalary, receiptId SAL-CONF:<id>) so the DRIVER ledger balance
    // (= what the company still owes the driver) admits payouts. Without it
    // the payout guard reads a 0 balance and every payment 422s (QA-R14:
    // 100.000₫ confirmed, a 14.239₫ payout rejected as "còn 0 ₫"). Trip-based
    // production salary already credits through the trip financial posting —
    // this covers the monthly attendance salary. Idempotent through the
    // standing-credit check; the close-payslip basis query inner-joins trips,
    // so this txnId-less posting never pollutes that sum.
    await ensureDriverSalaryPayable(tx, driverId);
    return { confirmation, salary };
  };
  return runInTx(transaction, execute);
}

/**
 * Reopen a confirmed salary period for editing (CONFIRMED → DRAFT).
 * Removes the salary_confirmations row so work days become editable again.
 * No-op if the period was never confirmed (computeSalary returns DRAFT).
 */
export async function unconfirmSalary(
  driverId: number,
  year: number,
  month: number,
  transaction?: Tx,
) {
  const execute = async (executor: Executor) => {
    const [driver] = await executor.select({ id: s.drivers.id })
      .from(s.drivers)
      .where(and(eq(s.drivers.id, driverId), isNull(s.drivers.deletedAt)))
      .limit(1);
    if (!driver) throw new ApiError(404, 'Không tìm thấy lái xe');

    const [confirmation] = await executor.select({ id: s.salaryConfirmations.id })
      .from(s.salaryConfirmations)
      .where(and(
        eq(s.salaryConfirmations.driverId, driverId),
        eq(s.salaryConfirmations.year, year),
        eq(s.salaryConfirmations.month, month),
      ))
      .limit(1);

    if (confirmation) {
      // SIL-1419 — reverse the confirmation's payable credit when the month
      // reopens. A payout that already consumed the payable blocks the
      // reopen: that money left the treasury against a confirmed month.
      const salaryReceiptId = `SAL-CONF:${confirmation.id}`;
      const standingCredit = await salaryCreditStanding(executor, driverId, salaryReceiptId);
      if (standingCredit > 0) {
        await LedgerService.lockEntity(executor, 'DRIVER', driverId);
        const balance = await LedgerService.getBalanceTx(executor, 'DRIVER', driverId);
        if (balance < standingCredit - 1) {
          throw new ApiError(
            409,
            `Không thể mở lại bảng công: đã thanh toán ${Math.round(standingCredit - balance).toLocaleString('vi-VN')}₫ trên lương đã xác nhận (còn lại ${Math.round(balance).toLocaleString('vi-VN')}₫). Hoàn thanh toán trước khi mở lại.`,
          );
        }
        await LedgerService.postEntry(executor, {
          txnType: TxnType.UNLOCK_REVERSAL,
          entityType: 'DRIVER',
          entityId: driverId,
          debit: standingCredit,
          credit: 0,
          receiptId: salaryReceiptId,
          note: `Mở lại bảng công tháng ${String(month).padStart(2, '0')}/${year} — đảo ghi nhận lương đã xác nhận`,
        });
      }
      await executor.update(s.salaryConfirmations)
        .set({
          status: 'DRAFT',
          salarySnapshot: null,
          confirmedBy: null,
          confirmedAt: null,
          updatedAt: new Date(),
        })
        .where(eq(s.salaryConfirmations.id, confirmation.id));
    }

    const salary = await computeSalary(driverId, year, month, undefined, executor);
    return { ok: true as const, salary };
  };
  return runInTx(transaction, execute);
}
