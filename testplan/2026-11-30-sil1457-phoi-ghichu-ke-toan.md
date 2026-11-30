# SIL-1457 — /accounting/phoi-phieu: cột ghi chú riêng của Kế toán (sửa trực tiếp, lưu máy chủ)

## Case ID
SIL-1457 (QA 30/11 wave; build a795bca4; vai Kế toán hoapt; /accounting/phoi-phieu — Kiểm soát phôi phiếu).

## Reproduction
1. Đăng nhập Kế toán (hoapt), mở /accounting/phoi-phieu.
2. Dòng bill HANGH7529700 (LOG COM, NYKU3600230): cột GHI CHÚ hiện "ĐẢO VỎ" trùng
   GHI CHÚ VẬN TẢI ("Phơi chưa được nhận (Quá hạn 51 ngày) / ĐẢO VỎ"); ô không sửa được,
   bấm vào chỉ mở hộp "Chi tiết tiền đường".
3. Server (GET /api/expense-accounting/phoi-phieu/rows): chỉ có ghiChu + cusDispatchNotes.

## Expected (KB Ch.6 §6.1)
Ghi chú riêng của Kế toán: ô sửa trực tiếp trên dòng, lưu qua máy chủ, còn nguyên sau
tải lại trang, KHÔNG ghi đè ghi chú vận tải (read-only, tự đồng bộ từ điều vận).

## Thực thi (landed bởi lane CR12-02/03, commit 51a98e93 — SIL-1464)
Feature đã được implement đầy đủ trước ticket này (cùng spec KB Ch.6 §6.1):
- **Migration** `20261130120000_cr012_phoi_accountant_note.sql` → `trip_financial_state.phoi_accountant_note`.
- **Row type** `PhoiPhieuRow.accountantNote` (tách bạch khỏi composed `ghiChu` / cusDispatchNotes).
- **Ô sửa trực tiếp** `PhoiPhieuAccountantNoteCell` (PhoiPhieuControlPage.tsx): draft + re-sync
  theo refetch, commit on blur, Enter blur, guard saving, lỗi role=alert; row-click
  "Chi tiết tiền đường" đã có INTERACTIVE guard (input/textarea được miễn).
- **Vị trí**: cột 'Ghi chú kế toán' đứng NGAY SAU 'Trạng thái' (boardColumns :207→:212) ✓.
- **Writer** `updatePhoiPhieuAccountantNote`: update-or-insert trên trip_financial_state,
  CHỈ set `phoi_accountant_note` — không chạm customer_notes/operational_notes.
- **Read-only vận tải**: 'Ghi chú vận tải' (cusDispatchNotes + cảnh báo quá hạn) giữ nguyên.

## Delta của ticket này (commit kèm testplan)
- **Pin reconciliation** `phoi-phieu-source-rule.test.ts`: regex cũ giả định type
  `ghiChu … confirmable` kề nhau — CR12-03 chèn `accountantNote` vào giữa nên pin đỏ
  tại HEAD. Sửa regex + thêm pin READ (`accountantNote: row.phoiAccountantNote ?? null`)
  và pin WRITE (writer chỉ set `phoi_accountant_note`, không chạm dispatch notes —
  negative check trên mã đã bỏ comment).
- Ghi nhận phân kỳ nhãn cột (xem dưới) cho QA/owner phán.

## Mapping spec ↔ implementation (QA lưu ý khi retest)
| KB Ch.6 §6.1 | Implementation |
|---|---|
| "cột GHI CHÚ nằm ngay sau TRẠNG THÁI là ghi chú riêng của kế toán, sửa trực tiếp, lưu máy chủ" | 'Ghi chú kế toán' (accountantNote) — đúng vị trí + hành vi; NHÃN là 'Ghi chú kế toán' thay vì 'GHI CHÚ' |
| "cột GHI CHÚ VẬN TẢI chỉ đọc, tự đồng bộ từ ghi chú điều vận" | 'Ghi chú vận tải' (cusDispatchNotes + cảnh báo quá hạn) + cột 'Ghi chú' composed (ghiChu — luật 18/11 Task 3.1e, CUS trước điều vận sau) giữ nguyên |
Spec nói 2 cột ghi chú; board hiện 3 (kế toán · composed · vận tải) — cột composed là luật
cũ 18/11 được CR12-03 GIỮ NGUYÊN (không phải lỗi của lần sửa này). AC hành vi
(sửa trực tiếp · lưu máy chủ · không đè vận tải) đạt trên cột 'Ghi chú kế toán'.

## Verification
- `cd backend && npx tsx --test src/tests/unit/phoi-phieu-source-rule.test.ts src/tests/phoi-accountant-note-route.test.ts` — pass (6+ pins).
- `cd frontend && pnpm vitest run src/pages/accounting/PhoiPhieuControlPage.accountant-note.test.tsx ...` — pass (29/29 ở lần verify).
- `npx tsc --noEmit` (BE) + `npx tsc -b` (FE) — 0 errors.
- Rung 1 (CODE-READ) + pins; UI DRIVEN (blur → reload → còn nguyên) thuộc QA retest.
