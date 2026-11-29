# Case SIL-1415 — CUS-04: gõ loại cont không hiện gợi ý (Tab + type-to-open)

Ticket: SIL-1415 (id 1856) — QA-R13-FIVE trong CUS (QA round SS29-006, 29/11/2026).
Matrix: Folio §7.2.1 CUS-04 ("TAB từ ô Số cont sang Loại cont rồi gõ phải mở dropdown
gợi ý, không bắt buộc click") + Folio §10.2.3 ("Bấm phím Tab sang ô Loại container rồi
gõ phải tự mở gợi ý"). Trạng thái matrix: **Đã có — cần kiểm tra lại**.

## Repro (QA 29/11 — QA-R13-FIVE)

1. Vai CUS (Chứng từ) mở form chứa các dòng container của lô QA-R13-FIVE (5 cont).
2. Focus ô Số cont (dòng 5), bấm Tab sang ô Loại cont.
3. Gõ `20`.

## Actual (QA)

0 gợi ý hiện ra; phải thoát keyboard để chọn loại (phải dùng trỏ chuột).

## Expected (AC — CUS-04)

Tab từ Số cont + gõ `20` → danh sách loại khớp mở ra (20DC…); chọn bằng **Arrow Down +
Enter**; lưu và verify sau reload (loại đã chọn còn nguyên).

## Surfaces under test (CUS)

1. **Drawer "Thêm container" form** — `features/shipments/ContainerAddForm.tsx`.
   Loại cont hiện là `UuiSelectField searchable={false}` (button-trigger Select):
   gõ không bao giờ mở gợi ý — nghi vấn gốc: refactor SIL-717 (CusContainerAddRow →
   ContainerAddForm) làm mất openOnType của SIL-68 (08c838f5).
2. **Tạo/Sửa lô row** — `ShipmentCreateContainerRow` → `ContainerTypeCellPicker`
   (openOnType + Tab hand-off card 20261002_272). Pin hiện có:
   `ContainerTypeCellPicker.test.tsx` (hand-off) — chưa có pin ở cấp row/drawer.

## Verify

- Repro trước fix: probe `testplan/qa/scripts/qa-2026-11-29-sil1415-cus04-repro.mjs`.
- Sau fix: cùng probe xanh + scoped vitest (add form + picker) + tsc -b.
