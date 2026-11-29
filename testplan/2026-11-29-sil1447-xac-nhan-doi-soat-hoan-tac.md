# SIL-1447 (id 1920) — Xác nhận đối soát báo thành công giả; Hoàn tác sai điều kiện; thiếu đường hoàn tác

## Root cause
Bảng Kiểm soát lô hàng có HAI đường nghiệp vụ chồng nhau trên một selection:
(a) yêu cầu điều chỉnh cước (requestId — confirmRateAdjustments /
withdrawRateAdjustments) và (b) xác nhận đối soát = lưu & ẩn
(reconcileAndHideDebitLots — stamp debit_hidden_at/by, không sinh request).
- LỖI 1: "Xác nhận đối soát" bật khi CHỌN DÒNG THƯỜNG rồi tự toast
  "Đã xác nhận đối soát cho N lô đã chọn." ở nhánh `else if (selectedCount > 0)`
  — không request nào được gửi, không lưu gì (KB Ch.10 §10.7.4: sửa cước trực
  tiếp KHÔNG có bước yêu cầu điều chỉnh → nút này vô nghĩa với lô thường).
- LỖI 2: "Hoàn tác" disable theo selectedRequestIds.length === 0 với tooltip
  "Chọn ít nhất một dòng…" — đã chọn dòng thường vẫn tắt, tooltip nói sai
  (chỉ nhắc yêu cầu điều chỉnh).
- LỖI 3: ẩn = stamp một chiều, KHÔNG có hàm un-hide nào → sau "Lưu & Xác
  nhận đối soát" không có đường hoàn tác.

## Fix (AC: chỉ báo thành công khi đã lưu thật; Hoàn tác đúng hành động hoặc giải thích rõ; xác nhận đối soát có đường hoàn tác)
- "Xác nhận đối soát": chỉ xác nhận các YÊU CẦU điều chỉnh đang chờ (selected
  requestIds hoặc pendingIds trong bộ lọc). Không có request → nút TẮT +
  tooltip "…dùng 'Lưu & Xác nhận đối soát' để lưu và xác nhận đối soát các lô
  đã chọn." — nhánh toast giả bị XÓA. Label luôn nêu đúng số việc sẽ làm.
- "Hoàn tác" nói đúng hành động của selection: rút yêu cầu điều chỉnh
  (chờ/đã xác nhận — SIL-1422) VÀ/ HOẶC đưa lô đã ẩn về bảng làm việc; title
  nêu đúng hành động khi bật, giải thích rõ khi tắt ("sửa cước trực tiếp
  không qua bước yêu cầu điều chỉnh… lô đã ẩn chọn trong 'Hiện dòng đã ẩn'").
- Đường hoàn tác: `unreconcileDebitLots` (service — clear debit_hidden_at/by,
  guard isNotNull(debit_hidden_at), replay hội tụ về rỗng) + POST
  /debit-board/reconcile-undo (declareMaterialWrite + registry row) + client
  `unreconcileDebitLots` (Idempotency-Key theo selection, FNV-1a — helper
  `selectionIdempotencyKey` dùng chung với reconcile-hide). Selection lẫn
  (request + lô ẩn) → Hoàn tác làm CẢ HAI (rút yêu cầu rồi bỏ ẩn).

## Verification
- FE sil1447 4/4: (1) chọn lô thường → "Xác nhận đối soát" TẮT + tooltip chỉ
  đường 'Lưu & Xác nhận đối soát', không toast giả, không request; (2) chọn lô
  đã ẩn → "Hoàn tác" bật, gọi reconcile-undo với đúng shipmentIds, message
  "Đã hoàn tác xác nhận đối soát, đưa 1 lô về bảng làm việc."; (3) selection
  lẫn request+ẩn → withdraw([77]) rồi undo([1]); (4) lô thường → "Hoàn tác"
  tắt + tooltip giải thích (chứ không phải "Chọn ít nhất một dòng…").
- AccountingDebitClosePage family (17 files, mọi pin khác giữ nguyên; 1 pin
  "confirm enables on row selection alone" viết lại theo contract mới — hành
  vi cũ chính là bug LỖI 1).
- BE: material-write-registry-exhaustive (đăng ký marker unreconcileDebitLots)
  pass; tsc 0 lỗi trong file của change (2 phía).
- QA retest (sau deploy): chọn QA-R14-CONFLICT → "Xác nhận đối soát" tắt với
  tooltip chỉ 'Lưu & Xác nhận đối soát' (không toast thành công giả); "Lưu &
  Xác nhận đối soát" → ẩn; "Hiện dòng đã ẩn" → chọn dòng → "Hoàn tác" BẬT →
  dòng quay về bảng làm việc; tooltip "Hoàn tác" luôn nói đúng hành động.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- "A state change carried by motion alone…" / toast thành công không gắn write
  thật = HIGH (misleads the user): nút chỉ thành công khi có request thật.
- Tooltip nêu hành động + điều kiện (trigger #11 — không có ngõ cụt im lặng);
  "Hoàn tác" là destructive-ish action có undo thật (un-hide) thay vì đường
  cụt.
- Ruling 29/11: 16px/44px bãi bỏ — các nút toolbar giữ band sizing hiện có;
  ₫ là ký hiệu VND duy nhất (không nhãn tiền tệ mới trong change này).
