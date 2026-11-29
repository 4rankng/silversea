# SIL-1372 (id 1739) — UX-09: link 'Mở chuyến đang chạy' 15px dưới danh sách 12 chuyến (regression case)

Case ID: TC-SIL1372-01
Feature: /my-trips/:id (chi tiết chuyến, offer detail) — banner vàng 'chuyến chưa hoàn tất' + link Mở chuyến đang chạy (`.driver-task-link`, DriverTripDetailPage).

## Đặc tả (nguồn: thẻ SIL-1372 + report 'SS QA 29 Nov 002' §UX-09, ảnh image_23)
- Trước fix: 390×844, tài xế có 12 chuyến chưa hoàn tất — banner vàng liệt kê 12 mã bill cao 107px; link 'Mở chuyến đang chạy' dưới danh sách đo ~128×15px với chữ 12px — hit area 15px chiều cao, khó bấm bằng ngón tay.
- Mong đợi (ticket): touch target ≥ 44px. Verify: bấm được bằng ngón tay, không cần zoom. Report: "44 px minimum hit height", "Keep the accept action clear of the reminder" (đã có HOT-06 xử lý trước).

## Ruling áp dụng
- design-guidelines §5 (owner ruling 29/11): "44×44 remains a touch-HIT-AREA floor for interactive targets — it sizes the hit box, not the text" — sàn 44px CHO VÙNG CHẠM giữ nguyên (khác với floor cỡ chữ đã bị reject). accessibility.md (uiux): "aim 44×44 on touch where density permits; extend … when the visible element stays smaller".

## Nguyên nhân (chẩn đoán 29/11)
`.driver-task-link` (DriverTripDetailPage.css:616) là inline `<a>` bare — không min-height/không band chạm: chiều cao hit = line-height chữ (~15px).

## Fix (commit này)
- `.driver-task-link`: `display: inline-flex; align-items: center; min-height: var(--control-touch-h, 44px)` — link giữ nguyên chữ/ảnh hưởng thị giác, band chạm ≥44px chiều cao (rộng ~128px sẵn ≥44). Link nằm dòng riêng cuối banner — band mở rộng không đè control khác (accessibility.md: extended areas never overlap).

## Automated pins (commit này)
- `DriverTripDetailPage.sil1372-open-trips-hit-area.styles.test.ts` — pin `.driver-task-link` mang min-height var(--control-touch-h) + inline-flex (hit-area floor không được rơi).
- Kế cận re-run: `DriverTripDetailPage.test.tsx` (link render + href, banner notice) — không đổi behavior.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Hit areas: 24×24 AA (2.5.8) / 44×44 touch — HIGH trigger khi interactive control không bấm được (đây là 'khó bấm' đo lường được, control liên kết tới luồng chuyến đang chạy).
- Text giữ nguyên theo ruling density (11/12px) — fix này là kích thước VÙNG CHẠM, không phải cỡ chữ.

## Not covered bởi hồ sơ này
- Report §UX-09 bản đầy đủ ("Show the active count and a concise description. Put the full list behind a disclosure…") — redesign banner (đếm + disclosure) KHÔNG thuộc scope ticket (ticket chốt: touch target ≥44px). Nếu owner muốn full redesign → ticket riêng.
- 'Keep the accept action clear of the reminder' — đã được HOT-06/sticky-bar handling cover trước, không thuộc ticket này.
- Rung 3 (UI DRIVEN 320/390/767: bấm link bằng ngón tay, keyboard focus, accept offer thành công) thuộc QA trên build mới.
