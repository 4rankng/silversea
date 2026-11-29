# SIL-1414 (QA-R13 006) — Kẹp auto-pair AT ISSUE

## Root cause
QA-R13-KEP: 2×20' containers, cả hai gán 15C-99134/15R-991.34, bật Kẹp, bulk issue
→ 2 successes, nhưng journey board `pairId null` ×2, driver detail
`activeTripPairId null`. Sil668-manual-pair-only (ruling 03/11) đã xoá auto-pair
và gate 389ef164 chỉ REFUSE — bulk runner confirm-through 409 nên hai lệnh vẫn
đi ra không cặp.

## Fix (supersession có chủ đích — owner 29/11 "fix them all")
- `ensureKepPairAtIssue(tx, …)` chạy CUỐI issue transaction (sau khi trip
  final, trước shipment status flip): leg DOUBLE chưa có link → tìm sibling
  DOUBLE cùng shipment, cùng xe + moóc + ngày khởi hành, chưa cặp, còn CREATED
  → tạo `trip_pairs` KẸP qua **createTripPairCoreInTx** (manual core: same-day,
  DOC 2×20', salary stash, attendance resync, rig-sync stamps) trong cùng tx.
- Lệ một chân (chưa phát kép) → giữ 'Kẹp chờ ghép'; chân còn lại phát sẽ hoàn
  tất cặp. Driver accept KHÔNG tự ghép (nửa còn sống của SIL-668).
- Refusal gate rời issue path; POST /trips/pairs thủ công giữ nguyên.
- `createTripPairCoreInTx` export (drafts undefined → version/draft steps
  no-op theo hợp đồng sẵn có của core).

## Verification
- BE tsc 0 (trừ sil1147-family sẵn có trên main).
- BE unit full: 2135 tests / 2129 pass — 6 fail = đúng bộ glob-interference
  pins sil814/1050/1351 có sẵn tại base, standalone 9/9.
- sil668 pin viết lại theo luật mới (issue path gọi ensure; driver accept sạch;
  tên wiring cũ vẫn cấm; manual core giữ nguyên mọi gate) 9/9.
- sil1382: gate standalone giữ hành vi + pin mới "issue path wires ensure,
  never the refusal" 8/8.
- QA retest (sau merge+deploy): bulk issue 2 cont KẸP 1 xe → journey board +
  driver detail đều ra CÙNG pairId ≠ null sau reload, mỗi chân vị trí thành
  viên riêng (member 1/2).
