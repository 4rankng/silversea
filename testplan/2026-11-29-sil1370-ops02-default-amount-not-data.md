# SIL-1370 (id 1737) — OPS-02: chọn loại phí là Lưu sáng với 1.000.000đ chưa sửa (regression case)

Case ID: TC-SIL1370-01
Feature: Ops "Khai báo chi phí" (`OpsExpenseFormModal`) — tab Phí không hóa đơn, ô Số tiền default K5.34 + nút Lưu.

## Đặc tả (nguồn: thẻ SIL-1370 + report 'SS QA 29 Nov 002' §OPS-02, ảnh image_22)
- Trước fix: mở form → ô Số tiền mở ở 1.000.000 (default K5.34). Chọn 'Loại phí' (Chi xử lý lô hàng / Chi công nhân) → Tổng nhảy 0 → 1.000.000 ₫ và [Lưu] SÁNG ngay với số tiền CHƯA sửa — lưu nhầm được (submit ghi nhận 1.000.000 thật). Default lặp lại ở mọi dòng mới.
- Mong đợi (ticket — owner ruling 29/11): [Lưu] chỉ bật khi số tiền ĐÃ được người dùng nhập/sửa; default KHÔNG tính là dữ liệu. Verify: mở form Lưu tắt; gõ số Lưu bật. 1.000.000 nhập tay vẫn lưu được.

## Ruling chain (quan trọng — 2 luật cũ mâu thuẫn)
- SIL-1240 (K5.34, KB Ch.5 §5.4.5): default 1.000.000 là luật KB — GIỮ NGUYÊN ô mở ở 1.000.000 (handover 29/11 flag: "The 1.000,000₫ prefill on the Ops cost form is required by the KB, not a defect… Do not apply that suggestion" — cấm xóa default theo đề xuất audit ngoài).
- SIL-1240 limb "only a picked type turns it into the real 1.000.000 record" (test pin `OpsExpenseFormModal.defaults.test.tsx`) bị SIL-1370 SUPERSEDE: chọn loại phí KHÔNG làm default thành dữ liệu — chỉ nhập/sửa Số tiền mới làm.
- Report §OPS-02 "competing instructions" (Folio ch.2/5/6/10) được chốt bởi ticket này: default là hiển thị, không phải dữ liệu; submit yêu cầu số tiền thật ("submission requires an amount").

## Nguyên nhân (chẩn đoán 29/11)
`isEmptyDraft` coi row là placeholder chỉ khi CHƯA chọn loại phí (`!draft.typeCode && …`) — chọn type là row thành "thật" với amount = DEFAULT_FEE_AMOUNT hợp lệ → `draftErrors` pass, `tabTotal` cộng 1.000.000, `canSubmit` mở, payload gửi 1.000.000. Không có khái niệm "số tiền đã được user nhập/sửa".

## Fix (commit này)
1. `FeeDraft.amountTouched: boolean` (blankFeeDraft = false; NumberField onChange patch `{ amount, amountTouched: true }` — gõ cả 1.000.000 cũng thành dữ liệu). Bỏ state `amountTouched` cục bộ của FeeRow (dùng chung cờ trong model).
2. `canSubmit` chặn khi còn row đã chọn loại mà amount chưa touched (`rowsMissingAmount`); `saveBlockedReason` nêu đúng lý do ('Chưa nhập "Số tiền" — giá trị mặc định không tính là dữ liệu.') — luật SIL-723 "Lưu không bao giờ bị disable trong im lặng".
3. `tabTotal` chỉ cộng row `amountTouched` (default không nhảy Tổng — "the total stays zero").
4. Payload tasks chỉ gửi row `amountTouched` (default không bao giờ thành record, kể cả lách gate).

## Automated pins (commit này)
- `OpsExpenseFormModal.defaults.test.tsx` — case 3 củ ("picking the fee type saves 1.000.000 without touching the amount") ĐƯỢC VIẾT LẠI theo contract mới: chọn loại phí → Lưu TẮT + footer nêu lý do; gõ 1.000.000 → Lưu BẬT → submit đúng '1000000'. Case 1 (mở ô ở 1.000.000) + case 2 (placeholder chưa chọn loại, không error sớm) GIỮ NGUYÊN.
- Kế cận re-run: `OpsExpenseFormModal.sil1059.test.tsx`, `.containers.test.tsx`, `.completed-warning.test.tsx` (mọi case gõ amount trước khi Lưu đều unaffected).

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Error/affordance trung thực: control Lưu sống/chết phải nói được lý do (SIL-723) — footer nêu 'Chưa nhập "Số tiền"' thay vì im lặng.
- Disable-until-valid ở đây là CONTRACT CỦA TICKET (owner: 'Lưu chỉ bật khi số tiền đã nhập/sửa') — user ruling thắng guideline chung 'validate on submit' của uiux; không đổi quyết định này khi audit gợi ý ngược.
- Default là placeholder hiển thị, không phải dữ liệu: không có record nào được sinh ra từ giá trị user chưa từng chạm.

## Not covered bởi hồ sơ này
- Report §OPS-02 phần "label its source" cho giá từ biểu giá cấu hình (tariff) + "Start discretionary amounts empty" (trái luật KB — KHÔNG làm) — cần ruling riêng.
- Phân biệt thị giác default vs số đã gõ (muted/placeholder styling cho ô 1.000.000 chưa chạm) — không thuộc verify của ticket.
- Rung 3 (UI DRIVEN staging): mở form → chọn loại → Lưu tắt + Tổng 0 ₫; gõ số → Lưu bật; submit giá trị QA cố tình.
