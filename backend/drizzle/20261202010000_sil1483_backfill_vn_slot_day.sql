-- SIL-1483 (DSP-01) — backfill chuyến CŨ bị dán ngày UTC (QA 13730/13736):
-- đường phát lệnh trước fix f1116dbc stamp departure_date = UTC date của
-- planned_start_at, nên slot 00:00–06:59 VN rơi vào NGÀY TRƯỚC (slot 1/12 03:36
-- nằm dưới 30/11; 25/12 00:11 nằm dưới 24/12). KB Ch.4 §4.1.2: ngày của hoạt
-- động là ngày NGHIỆP VỤ VN 00:00–23:59.
-- Guard bám đúng mẫu stamp lỗi: chỉ sửa dòng có departure_date = UTC date của
-- planned_start_at KHÁC ngày VN của chính mốc đó — dòng đã dán đúng (mẫu mới)
-- không bao giờ thỏa guard, chạy lại là no-op.
UPDATE trips
SET departure_date = ((planned_start_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Ho_Chi_Minh')::date
WHERE planned_start_at IS NOT NULL
  AND departure_date = (planned_start_at AT TIME ZONE 'UTC')::date
  AND departure_date <> ((planned_start_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
