# SIL-1455 (id 1929) — Kế toán gọi được API danh sách người dùng và thấy toàn bộ thông tin cá nhân

- **Case ID:** REG-SIL-1455 (QA13 round, qa13-04-evidence.png)

## Reproduction (QA, staging build a795bca4, vai Kế toán hoapt)

1. Đăng nhập vai Kế toán (hoapt).
2. Gọi GET /api/auth/users/roster.

## Rule (KB §2.5.1 V26)

Phân quyền theo vai, máy chủ là nơi chốt quyền; Kế toán không có quyền xem danh sách người dùng.

## Expected

- 403 cho Kế toán. (Thực tế build a795bca4: 200 — 76 bản ghi kèm id, mã nhân viên, họ tên, email, số điện thoại, trạng thái, vai trò, đơn vị.)

## Fix (commit 4b7ffa7a)

- `policy.csv`: bỏ dòng `p, ACCOUNTANT, hr_roster, read` — Danh sách nhân sự là MANAGER+ (ADMIN wildcard); `/auth/users/roster` (casbinAuthz('hr_roster')) từ chối ghế Kế toán tại máy chủ.
- FE kèm (vệ sinh, không phải nơi chốt quyền): route guard `hrRosterOnly` cho /hr/roster + bỏ entry sidebar của Kế toán.
- Phạm vi: API roster nói riêng (SIL-220/SIL-221 chỉ nói trang /users trên giao diện — đã Done, không đụng).

## Regression pin

- `backend/src/tests/hr-roster-authz.test.ts` — middleware casbinAuthz('hr_roster') thật: ACCOUNTANT/OPS/DISPATCHER/DRIVER/CUS → 403; MANAGER/ADMIN → qua. Hàng reinstating `p, ACCOUNTANT, hr_roster, read` làm case Kế toán đỏ.
