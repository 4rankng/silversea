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

/** The drivers-table side of the link (soft-delete + status + account key). */
export interface DriverProfileLink {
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
