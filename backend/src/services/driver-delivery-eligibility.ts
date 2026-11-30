/**
 * DSP-01 (SS29) — ONE delivery-eligibility law for "can this account receive
 * issue orders through this driver profile", shared by every surface that
 * claims a state: the Admin panel ("Đang liên kết — tài khoản nhận lệnh qua
 * hồ sơ này"), the dispatch plan chip ("Tài xế chưa liên kết") and the issue
 * guard. QA 29/11: the three surfaces each checked a PARTIAL tuple — Admin
 * showed linked from the profile join alone, the chip read `drivers.userId`
 * alone, only the issue guard checked the full one — so the same profile read
 * "linked" in Admin and "not linked" in Dispatch ("Admin shows a driver link
 * that Dispatch rejects"). One function, one tuple, one message per failing
 * relationship, each naming the surface that repairs it (the drivers row lives
 * in Danh mục Tài xế; the login link / vai trò / khóa lives in Quản trị người
 * dùng). Internal enum codes never reach the screen.
 */

/** The drivers-table side of the link (soft-delete + status + account key).
 *  `id` rides along when the caller loaded a real record, so
 *  `resolveDriverDeliveryLink` can echo the winning record back. */
export interface DriverProfileLink {
  id?: number;
  deletedAt: unknown;
  status: string | null;
  userId: number | null;
}

/** The users-table side of the link (the account the profile points at). */
export interface DriverAccountLink {
  deletedAt: unknown;
  status: string | null;
  role: string;
}

export type DriverDeliveryEligibility =
  | { ok: true }
  | { ok: false; label: string; message: string };

/** Exactly one truth for all three surfaces: ok ⇔ the issue guard lets the
 *  order through to the driver's inbox; otherwise `label` is the short state
 *  a chip may print and `message` names the broken relationship and its
 *  repair surface. */
export function driverDeliveryEligibility(
  driver: DriverProfileLink | undefined,
  user: DriverAccountLink | null | undefined,
): DriverDeliveryEligibility {
  if (!driver || driver.deletedAt) {
    return { ok: false, label: 'Hồ sơ tài xế đã xóa', message: 'Tài xế không nhận được lệnh: hồ sơ tài xế không tồn tại hoặc đã bị xóa — kiểm tra lại Danh mục Tài xế.' };
  }
  if (driver.status !== 'ACTIVE') {
    return { ok: false, label: 'Hồ sơ ngừng hoạt động', message: 'Tài xế không nhận được lệnh: hồ sơ tài xế đang ở trạng thái Ngừng hoạt động — bật lại hồ sơ trong Danh mục Tài xế.' };
  }
  if (driver.userId == null) {
    return { ok: false, label: 'Tài xế chưa liên kết', message: 'Tài xế chưa được liên kết tài khoản đăng nhập nên không nhận được lệnh vào hộp thư — vào Quản trị người dùng, chỉnh sửa lái xe này và liên kết tài khoản đăng nhập.' };
  }
  if (!user || user.deletedAt) {
    return { ok: false, label: 'Tài khoản liên kết đã bị xóa', message: 'Tài xế không nhận được lệnh: tài khoản đăng nhập đã liên kết không còn tồn tại — liên kết lại tài khoản trong Quản trị người dùng.' };
  }
  if (user.status !== 'ACTIVE') {
    return { ok: false, label: 'Tài khoản bị vô hiệu hóa', message: 'Tài xế không nhận được lệnh: tài khoản đăng nhập của tài xế đang bị vô hiệu hóa — kích hoạt lại trong Quản trị người dùng.' };
  }
  if (user.role !== 'DRIVER') {
    return { ok: false, label: 'Tài khoản thiếu vai trò Lái xe', message: 'Tài xế không nhận được lệnh: tài khoản đăng nhập liên kết không mang vai trò Lái xe — sửa lại vai trò trong Quản trị người dùng.' };
  }
  return { ok: true };
}

/* ── DSP-01 — the duplicate-profile trap (QA 29/11 SIL-1366) ──────────────
 * A vehicle can sit on a SAME-NAME driver record that carries no account
 * link while the person behind it receives orders through another, linked
 * record ("hồ sơ trùng tên chưa liên kết tài khoản"). Dispatch then read
 * "Tài xế chưa liên kết" (resolving the assigned record) while Admin claimed
 * "Đang liên kết" for the account (resolving the linked record) — the two
 * surfaces disagreed about the same person. The determination now resolves
 * the PERSON: exactly one same-name linked record whose own tuple passes the
 * law above IS that person's link and its account receives the orders;
 * otherwise the refusal names the dupe situation. Phone evidence decides
 * identity only when both records carry one; SIL-1403 — matching non-empty
 * driver codes (mã lái xe, the identifier the /users account link matches
 * on) outrank it and identify the person even when the phones contradict;
 * the fallback never fires for a record that has a link of its own. */

export interface SameNameLinkedCandidate extends DriverProfileLink {
  driverId: number;
  name: string | null;
  phone: string | null;
  code: string | null;
  userId: number;
  user: DriverAccountLink;
}

export function normalizeDriverName(name: string | null | undefined): string {
  return (name ?? '').trim().toLowerCase();
}

/** The ONE link determination for every dispatch surface (plan chip, issue
 *  guard, batch) and the Admin panel: the tuple law first, then the dupe
 *  fallback in the unlinked-profile shape. `resolvedUserId` is the account
 *  that receives issue orders — the record's own link, or the unique
 *  same-name linked person's account. `resolvedDriverId` is the drivers
 *  record that carries that link — the record itself, or the linked twin —
 *  so the issue path can bind the trip to THIS record (SIL-1403 QA 30/11: a
 *  trip keyed on the raw unlinked record produced an order no account could
 *  see). Null when no usable link was found. */
export function resolveDriverDeliveryLink(
  driver: (DriverProfileLink & { name?: string | null; phone?: string | null; code?: string | null }) | undefined,
  user: DriverAccountLink | null | undefined,
  sameNameLinked: readonly SameNameLinkedCandidate[] = [],
): { verdict: DriverDeliveryEligibility; resolvedUserId: number | null; resolvedDriverId: number | null } {
  const verdict = driverDeliveryEligibility(driver, user);
  if (verdict.ok) {
    return { verdict, resolvedUserId: driver?.userId ?? null, resolvedDriverId: driver?.id ?? null };
  }
  // Only the unlinked-profile shape opens the fallback — every other failing
  // shape already names ITS repair and stays untouched.
  if (!driver || driver.userId != null || driver.deletedAt || driver.status !== 'ACTIVE') {
    return { verdict, resolvedUserId: null, resolvedDriverId: null };
  }
  const assignedName = normalizeDriverName(driver.name);
  const assignedPhone = (driver.phone ?? '').replace(/[\s.\-()]/g, '');
  const assignedCode = (driver.code ?? '').trim();
  const samePerson = assignedName === ''
    ? []
    : sameNameLinked.filter((candidate) => {
      if (normalizeDriverName(candidate.name) !== assignedName) return false;
      // SIL-1403 — matching non-empty codes are the same person even when
      // the phones contradict (code outranks); phone evidence stays the
      // decider for codeless catalogs, and only when both records carry one.
      const candidateCode = (candidate.code ?? '').trim();
      if (assignedCode !== '' && assignedCode === candidateCode) return true;
      const candidatePhone = (candidate.phone ?? '').replace(/[\s.\-()]/g, '');
      return assignedPhone === '' || candidatePhone === '' || assignedPhone === candidatePhone;
    });
  if (samePerson.length === 1) {
    const candidate = samePerson[0];
    const candidateVerdict = driverDeliveryEligibility(
      { deletedAt: candidate.deletedAt, status: candidate.status, userId: candidate.userId },
      candidate.user,
    );
    // The one same-person record is identified — its account's real state
    // decides, and a broken link names ITS repair, never a generic refusal.
    return {
      verdict: candidateVerdict,
      resolvedUserId: candidateVerdict.ok ? candidate.userId : null,
      resolvedDriverId: candidateVerdict.ok ? candidate.driverId : null,
    };
  }
  if (sameNameLinked.length > 0) {
    return {
      verdict: {
        ok: false,
        label: 'Tài xế chưa liên kết',
        message: `Tài xế chưa được liên kết tài khoản đăng nhập nên không nhận được lệnh vào hộp thư — Danh mục Tài xế có ${sameNameLinked.length} hồ sơ trùng tên đã liên kết tài khoản nhưng chưa xác định được hồ sơ nào là cùng người (đối chiếu số điện thoại/mã lái xe); gán xe cho hồ sơ đã liên kết hoặc liên kết tài khoản cho hồ sơ này trong Quản trị người dùng.`,
      },
      resolvedUserId: null,
      resolvedDriverId: null,
    };
  }
  return { verdict, resolvedUserId: null, resolvedDriverId: null };
}
