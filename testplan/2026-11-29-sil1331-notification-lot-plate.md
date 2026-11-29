# SIL-1331 (id 1641) — Notifications: thêm mã lô + biển số vào dòng 'Chuyến đã hủy' (để nhận diện)

Case ID: TC-SIL1331-01 (chuông thông báo không phân biệt được các dòng 'Chuyến đã hủy') — có fix.
Feature: NotificationBell popover + /notifications + body thông báo chuyến (emit + read-time enrichment).

## Đặc tả (nguồn: thẻ SIL-1331, QA fail 29/11 S-MID-A2R trên build 134baa67)
- Trước fix: popover lặp câu generic 'Chuyến đã hủy / Chuyến đã bị hủy' ×N — chỉ mang mã chuyến (TRP-*) mà giao diện lược bỏ; KHÔNG có mã lô, KHÔNG có biển số. API /api/notifications: 26 TRIP_CANCELED đều 'Chuyến TRP-202611-0408 đã bị hủy'.
- Kỳ vọng (AC chính thẻ): **mỗi dòng có mã lô + biển số** để nhận diện chuyến nào bị hủy.
- Hai nhánh phụ của thẻ ĐẠT từ trước (QA xác nhận): panel max-h 560px cuộn hết mục cuối ('Bật thông báo đẩy'); accent rail clip-to-radius 4 route — không sửa.

## Nguyên nhân (chẩn đoán 29/11)
- Chuỗi tham chiếu (business-keys.ts) chỉ dựng từ Bill/Booking hoặc biển số của CHÍNH chuyến (`trips.customer_reference`, `trip_carrier_info.external_plate_number`, `trucks.license_plate`) — 26 dòng tồn kho của chuyến TRP-202611-0408 rơi đúng lỗ hỗng: customerReference + plate đều rỗng → phrase null → body giữ nguyên "Chuyến TRP-* đã bị hủy" → display layer strip TRP-* → câu trần.
- Khối nhận diện qua LÔ (trips.shipmentId → shipments) chưa hề đi vào body: mã lô không có mặt ở emit lẫn read path.

## Fix (commit này)
- **business-keys.ts — luật dựng câu SIL-1331**: body mang **mã lô + biển số** ("thêm mã lô + biển số vào text (để nhận diện)"): `Chuyến lô <Bill|Booking> của xe <biển số> <verb>` với các nhánh rút gọn (chỉ lô / chỉ xe / customerReference của chuyến ad-hoc / câu trần). Lot thắng customerReference; mỗi phần render khi tồn tại, không bịa placeholder (display law §8).
- **"Mã lô" = tham chiếu nghiệp vụ của lô** — số Bill → số Booking (lotReference law của app). Mã lô dạng SHP-* KHÔNG đi vào body: display law §8 (QuyTrinhO2C "Khóa hiển thị") xếp SHP-* vào khóa kỹ thuật nội bộ, PRD ManHinhLaiXe §3.1 cấm mã nội bộ thô tới app lái xe — mà body trip-lifecycle tới tài xế qua push (push.service gửi nguyên văn, không strip).
- **trip-composite.service.ts**: 2 correlated probe chỉ-đọc `lotBlNumber`/`lotBookingRef` (cùng seam với truckPlate SIL-1296) trên mọi composite trip row → emit sites có khối lô không cần join; thêm vào COPY_EXCLUDED_TRIP_FIELDS (không bao giờ ghi).
- **6 emit site** (tạo/điều phối ×2/hủy ×2/hoàn thành): truyền cả dòng chuyến vào composer — body sinh ra đã mang lô + biển.
- **Read-time enrichment (notification.service.ts)**: loader join shipments lấy Bill/Booking của lô; `enrichTripNotificationMessage` tái dựng body TRP-*/câu trần về đúng form composer (lịch sử lưu KHÔNG bị ghi lại). Guard giữ nguyên thân đã tự đặt tên (kể cả form "Chuyến lô …" mới — regex bare mở lookahead `lô` để không chồng phrase).

## Automated pins (commit này)
- `business-keys-notification-message.test.ts` — 5 pin form composer: lô Bill + biển, fallback Booking, render từng phần, lot thắng customerReference, câu trần khi trắng tham chiếu.
- `business-keys-notification-enrichment.test.ts` — pin plate chain (giữ), phrase vocabulary mới, enricher: TRP-* → lô+biển, bare → full form, thân đã đặt tên giữ nguyên ("của xe"/"lô"/đã-có-tham-chiếu), trắng tham chiếu → để nguyên.
- `notification-read-trip-reference.test.ts` — fixture mở rộng lotBlNumber/lotBookingRef + pin read-path "Chuyến TRP-202609-0001 đã bị hủy" + lô+biển → 'Chuyến lô BL-QA-BIZ29-A của xe 51C-123.45 đã bị hủy'.
- Kế cận re-run: 14/14 unit business-keys + 12/12 integration (read-trip-reference 5, trip-command 5, dispatch-notification-entity 2 — các pin message cũ giữ nguyên do fixture không mang lô) · backend tsc 0 lỗi phạm vi (5 lỗi sẵn có sil1147-freight-preview-query ngoài wave).

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Body = câu tự nhiên mang khóa nghiệp vụ (Bill/Booking + biển số) — hai key này display law §8 liệt kê là business reference, frontend `stripInternalCodes` để nguyên → chuông hiện đủ mã lô + biển số.
- Chuỗi tham chiếu đặt tên công việc bằng cụm "lô …" (nhãn như rigConflictRefLabel) — người đọc đối chiếu được với cột Bill/Booking của Ops.

## Not covered bởi hồ sơ này
- Hiển thị literal mã SHP-* trong chuông/push: chống display law §8 + PRD ManHinhLaiXe §3.1 — nếu owner ruling ngược (mã lô = SHP hiển thị được) cần sửa strip law + driver PRD ở ticket riêng.
- Backfill body cũ thành form mới không cần thiết (read-time enrichment đã tái dựng khi đọc); migration ghi lại message cũ KHÔNG làm (đề xuất trước của lane 1296, orchestrator quyết).
- SIL-1296 (id 1596) cùng nguyên nhân gốc — fix này xử lý triệt để body generic; ticket 1296 để QA chốt theo evidence này, không tạo ticket trùng.
