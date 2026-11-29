# SIL-1395 (id 1784) — DEB-01: hành động Khóa lô/Chọn Debit bị vô hiệu/409 khi state lô đổi

Case ID: TC-SIL1395-01 (state lô đổi giữa lúc mở form) + TC-SIL1395-02 (409 phải có thông điệp rõ + nút Làm mới) — có fix.
Feature: /shipments-debit (ShipmentDebitPage, CUS) + /accounting/ghep-bo-debit (DebitMergePage) — toolbar/bulkbar DebitMergeGrid 'Khóa lô'/'Chọn Debit' + form 'Chọn Debit — chốt đợt đối soát' (DebitSettlementRoundDialog).

## Đặc tả (nguồn: thẻ SIL-1395, QA-R11-DEBIT; ảnh evidence mô tả trong mô tả thẻ)
- Trước fix: sau khi state lô đổi (người khác khóa/mở khóa), CUS vẫn thấy 'Khóa lô'/'Chọn Debit' armed; form mở trước đó vẫn submit được sau khi state đổi → bị từ chối; 'Khóa lô'/'Chọn Debit' trả 409 không có nút làm mới (toast riêng, tự biến mất). Accounting cùng board hiện 3 hành động vô hiệu + lý do đầy đủ (mẫu đúng — không đụng).
- Mong đợi (ticket): đồng bộ trạng thái khả dụng của hành động theo state thực; 409 có thông điệp rõ + nút Làm mới. Verify: state đổi giữa lúc mở form → hành động bị chặn rõ ràng, không submit nữa được.

## Nguyên nhân (chẩn đoán 29/11)
- Form nhận rows qua `settlementDialogRowsRef` SNAPSHOT tại lúc mở (ShipmentDebitPage + DebitMergePage) — state đổi không bao giờ tới form; `canSubmit` chỉ kiểm customer/chiều/VAT/ngày, KHÔNG kiểm state khóa của từng lô → submit stale bay thẳng vào server.
- Lỗi 409 chỉ lên toast (tự biến mất) hoặc dòng chữ trong popup — không có nút làm mới; board không re-sync tại thời điểm 409 nên nút vẫn armed theo rows cũ.

## Fix (commit này)
- `DebitSettlementRoundDialog.tsx` — guard state thực: mọi lô trong scope phải còn `costLockedAt` (luật 'Chọn Debit cần lô đã hoàn tất chi phí (đã khóa)' của toolbar — copy luật ghim DebitMergeGrid.test); vi phạm → role=alert nêu TÊN lô + 'không thể chốt đợt', [Chốt đợt] disabled (không submit nữa được); prop mới `onRefresh` cấp nút [Làm mới] cho guard + mọi errorLine (409 rõ + làm mới).
- `ShipmentDebitPage.tsx` + `DebitMergePage.tsx` — dialog nhận rows LIVE (memo `settlementPickIds` → rows hiện tại, bỏ ref snapshot); 409 từ Khóa lô/Mở khóa → banner role=alert giữ thông điệp server + nút [Làm mới] (page-scoped CSS, token `var(--err)` như dialog) + `refreshBoards()` re-sync availability ngay; 409 từ chốt đợt → board re-sync, popup tự nêu message + [Làm mới].
- Backend KHÔNG đổi: 409 đã có thông điệp nghiệp vụ rõ (`SHIPMENT_COST_LOCKED_MESSAGE` 'Lô hàng đã khóa chi phí. Cần Quản trị, Giám đốc hoặc Kế toán mở khóa (kèm lý do)…' — FE `ApiError.message` mang nguyên văn).

## Automated pins (commit này)
- `DebitSettlementRoundDialog.sil1395-state-sync.test.tsx` — pin: (1) state đổi giữa lúc mở form (rows live đổi `costLockedAt` → null) → alert nêu BL-1 + 'không thể chốt đợt' + [Chốt đợt] disabled + click submit không gọi onSubmit + [Làm mới] gọi onRefresh; (2) baseline mọi lô còn khóa → submit chạy; (3) submit dính 409 → message server hiện trong popup + [Làm mới] gọi onRefresh và xóa refusal.
- `ShipmentDebitPage.sil1395-conflict-refresh.test.tsx` — pin: (1) Khóa lô 409 → banner role=alert mang nguyên văn message server + [Làm mới] → click refetch board + banner tắt; (2) end-to-end verify ticket: form mở với lô LOCKED → submit 409 + board refetch trả lô OPEN → guard hiện 'BL-1 … không thể chốt đợt' + [Chốt đợt] disabled, lần submit sau không chạm server.
- Kế cận re-run: ShipmentDebitPage + AccountingDebitClosePage + DebitMergePage + DebitMergeGrid + DebitMergeMobileList + ShipmentDebitWorkspace families (dialog contract đổi → chiphi2/chot-debit giữ nguyên vì rows của board này đã live + fixture đang LOCKED).

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Trigger #11 'An error that names no way to recover from it': mọi bề mặt lỗi mới (guard, errorLine, banner 409) đều có nút [Làm mới] hoặc nêu đường thoát ('Đóng hộp thoại rồi tải lại bảng' khi host không cấp onRefresh) — hết lỗi toast 409 không lời giải.
- Disabled action + lý do = luật nhà sẵn có (DisabledActionTip/aria-describedby); guard dùng đúng copy luật 'Chọn Debit cần lô đã hoàn tất chi phí (đã khóa)' — một luật, một câu chữ. Role=alert loan báo state đổi (accessibility), text nêu tên lô (không chỉ màu). Banner token `var(--err)` = cùng surface chữ lỗi với dialog (một chi tiết, một cách làm).

## Not covered bởi hồ sơ này
- Secondary 'KHÓA LÔ HÀNG' trong drawer L2 (ShipmentDebitWorkspace) — availability đã theo summary live; ngoài 2 động từ QA nêu.
- Xuất Debit Note / preview 409 (SIL-727/SIL-855 message + remedy riêng) — khác lane.
- Band 481–767px/mobile DebitMergeMobileList: cùng callback + banner law, không đo riêng (repro là desktop QA-R11-DEBIT).
