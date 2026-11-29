# SIL-1373 (id 1740) — CUS-12/UX-10: LCL hiện field FCL + nav đáy che nút hoàn thành chuyến (regression case)

Case ID: TC-SIL1373-01 (CUS-12) · TC-SIL1373-02 (UX-10)
Feature: (1) ShipmentCreateIdentitySection + ShipmentContainerLedger drawer — ô 'Hãng tàu'; (2) DriverTripPodPage — footer HOÀN THÀNH CHUYẾN vs fixed bottom nav.

## Đặc tả (nguồn: thẻ SIL-1370-adjacent SIL-1373 + report 'SS QA 29 Nov 002' §CUS-12/§UX-10, ảnh image_25/26)
- CUS-12 trước fix: LCL import edit (QA-R29-DISP-A, Hàng lẻ) vẫn hiện ô 'Hãng tàu' của FCL (để trống, không bắt buộc) ở CẢ form tạo/sửa lẫn shared drawer (ShipmentContainerLedger). Report: "Both UI surfaces expose an editable Hãng tàu field. Folio says the shipping line appears only on FCL." Verify: "Check FCL and LCL on create, edit and drawer views. Hãng tàu should remain available on FCL, and the correct LCL bill and shipment-level declaration should remain visible together." + "Preserve existing stored data when hiding the field."
- UX-10 trước fix: @390 ePOD (trip 768) — nút HOÀN THÀNH CHUYẾN 356×40px ở y=791 nằm TRONG band nav đáy (Hành trình/Thu nhập/Kỷ luật/Tài khoản) — nav nhận tap tâm nút; phải cuộn 110px mới thấy (image_26: "On entry the fixed navigation occupies the button area"). Report: "Reserve space above bottom navigation for the primary action and its explanation… minimum 44 px touch height" (đo cao nút 40px < 44).

## Ruling chain (đọc trước khi QA phán — CÓ XUNG ĐỘT LỊCH SỬ)
- **CUS-12 (29/11, Folio ch.3/10 — authority for conflicts)**: 'Hãng tàu' là field CỦA FCL — chỉ hiện theo loại hàng. Ticket owner dispatch 29/11 liệt kê 'LCL hiện field FCL' là DEFECT phải sửa.
- **SIL-681 r2 (06/11 — QA fail comment 3885)**: LỊCH SỬ ngược chiều — gate `cargoMode === 'FCL'` cũ (0abff7aa 14/08) làm RƠI carrier LCL khi lưu → sửa thành "carrier rides BOTH modes" (SIL-681 r2, hiện là code). CUS-12 SUPERSEDE phần HIỂN THỊ/BIÊN TẬP field theo Folio; phần DỮ LIỆU của SIL-681 được GIỮ BẰNG CƠ CHẾ MỚI: field ẩn với LCL + save LCL OMIT key `shippingLineName` (SIL-765 idiom — "FCL omits the key entirely… can never touch the point rows") → carrier LCL đã lưu KHÔNG BAO GIỜ bị sửa/xóa (edit round-trip không chạm cột). Nếu owner vẫn muốn sửa carrier LCL (use-case SIL-681) → cần ruling mới; hiện theo CUS-12/Folio.
- UX-10 ruling áp dụng: design-guidelines §5 — 44×44 là hit-AREA floor (giữ nguyên); fixed bottom nav là pattern đã có token `--bottom-nav-h` (bottom-nav.css: "the same token the fixed accept/complete bars on the trip screen offset by, so the three layers share one source of truth").

## Nguyên nhân
- CUS-12: `ShipmentCreateIdentitySection` render block 'Hãng tàu' vô điều kiện (chỉ modifier `--lcl` đổi layout); `ShipmentContainerLedger` (shared drawer) có input 'Hãng tàu' + cột 'Hãng tàu' sửa được theo dòng; `CusLotView` hiện FactCell — không phân biệt loại hàng.
- UX-10: `.driver-task-footer` (pod) là block IN-FLOW ở cuối nội dung — lần vào đầu nó nằm trong band nav đáy (fixed); clearance `--bottom-nav-h` của app-body chỉ có tác dụng ở CUỐI cuộn.

## Fix (commit này)
1. CUS-12 — ẩn field theo loại hàng (chỉ FCL hiện):
   - `ShipmentCreateIdentitySection.tsx`: block 'Hãng tàu' chỉ render khi `form.cargoMode === 'FCL'` (bỏ modifier `--lcl` chết + comment layout cũ); Số Bill/Booking + Số tờ khai LCL giữ nguyên (verify report).
   - `ShipmentContainerLedger.tsx` (shared drawer): input 'Hãng tàu' trong documents dialog chỉ hiện khi `detail.summary.cargoMode === 'FCL'`; save trả đúng giá trị đã lưu của LCL (không gửi state field đã ẩn). CỘT carrier trên workboard multi-lot GIỮ NGUYÊN (bảng liệt kê nhiều lô cùng lúc — hiển thị data đã lưu; đường edit qua cell đã bị chặn bởi dialog gate); lot drawer CusLotView ẩn FactCell 'Hãng tàu' với LCL.
   - `shipment-create-model.ts` (2 payload site): LCL omit `shippingLineName` (undefined — JSON.stringify drops) — carrier đã lưu không bị chạm (SIL-681 data-law).
   - `CusLotView.tsx`: FactCell 'Hãng tàu' chỉ hiện khi FCL (`isLcl` có sẵn) — data đã lưu vẫn còn trong DB/ledger, không mất khi ẩn.
2. UX-10 — reserve band trên nav cho primary action (`DriverTripPodPage.css`, ≤1023px, scope `.driver-trip-pod-screen`):
   - `.driver-task-footer`: `position: sticky; bottom: var(--bottom-nav-h); background: var(--surface-2)` — vùng hành động + giải thích ghim TRÊN nav TỪ LẦN VÀO ĐẦU, offset bằng đúng token `--bottom-nav-h` (cùng source-of-truth với `.driver-task-complete-sticky` — "one source of truth, can never drift"; DÙNG OFFSET thay vì padding-bottom để không tái hiện 'blank strip dưới footer' kiểu QA-2026-09-27-01 — comment cũ trong file đã stale vì card 149 revert nav về fixed overlay). Cuộn hết → footer dock về flow thường.
   - `.driver-task-complete`: `min-height: var(--control-touch-h, 44px)` — nút 40px → sàn chạm 44px (report image_26).

## Automated pins (commit này)
- `ShipmentCreateIdentitySection.sil1373-cargo-fields.test.tsx` — FCL hiện 'Hãng tàu' + không có Số tờ khai; LCL hiện Số tờ khai + KHÔNG có ô 'Hãng tàu'; LCL save KHÔNG gửi key shippingLineName (model payload), FCL vẫn gửi.
- `ShipmentContainerLedger.sil1373-carrier-fcl-only.styles.test.ts` — drawer ẩn input + cột carrier ngoài FCL (styles/JSX pin); save omit key ngoài FCL.
- `DriverTripPodPage.sil1373-footer-clearance.styles.test.ts` — sticky footer + padding `--bottom-nav-h` + button min-height touch token.
- Kế cận re-run: identity/ledger/pod test suites liên quan.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- "Content or a control clipped, overlapped or unreachable" (HIGH #5/#10) — nút primary action bị fixed nav che = lỗi trên thấy (UX-10); fix = reserve band (padding đáy vùng hành động, cùng source-of-truth token).
- Field theo loại hàng = affordance trung thực (không show control FCL trên form LCL); "Preserve existing stored data" = dữ liệu đã lưu KHÔNG bị sửa khi field ẩn (omit-key, không phải gửi null).
- Hit-area 44px floor (§5 ruling) áp cho nút hoàn thành (40px → 44px).

## Not covered bởi hồ sơ này
- Report §UX-10 "Complete an eligible QA trip once" (rung 3) + verify zoom/keyboard — thuộc QA trên build mới.
- Report §CUS-12 phần lưu trữ giá trị LCL cũ hiển thị read-only ở mọi surface (ẩn field = ẩn cả hiển thị theo đúng 'chỉ hiện theo loại hàng'); nếu owner muốn giữ dòng read-only cho data cũ → ruling riêng.
- Xung đột SIL-681 (sửa carrier LCL) — nếu owner phản đối việc ẩn field trên LCL, revert theo ruling mới; dữ liệu an toàn cả hai chiều (omit-key).
