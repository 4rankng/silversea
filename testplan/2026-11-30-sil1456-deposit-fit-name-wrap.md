# SIL-1456 — /accounting/deposit-tracker: đủ cột ở 1440/1366 · tên ngắn · chữ hoàn từng phần xuống dòng

## SUPERSEDED 30/11 (2nd REAL FAIL on ed2d0a1f) — measured anatomy + wrap fix
Owner retest 15:54 @1440×900 FAIL: bảng 1368px trong wrapper 1144px (224px scroll);
GHI CHÚ ngoài màn hình, dock Thao tác đè. Claim ngân sách ~1095px KHÔNG khớp đo thật.
Headless measure (real cascade + real fonts, worst-case dataset): bảng **1532px**.
Nguyên nhân phình (per-column, min-content):
1. `max-width: 22ch` tính ra **180px/cell** trong lưới Inter Digits @13px (0.629em/ch),
   KHÔNG phải ~150px dev budget — Khách hàng + Hãng tàu + Ghi chú = 200px mỗi cột.
2. Dock Thao tác **172px** — nút "Đã hoàn cược" vẫn giữ chữ (~110px); CR12-01 chỉ
   icon-only trigger Ngày CV.
3. Bill 148, Số tiền 120 (ghost btn chrome), dates 76×3, Trạng thái 93, STT 42.
Fix (law #115: không hide cột, không cắt chữ data; wrap wins on BODY lines):
- Bỏ hẳn luật cut 1 dòng + cap 22ch (SIL-1412/CR12-01 retired): Phân loại / KH /
  Hãng tàu / Ghi chú **wrap** tại biên từ, cell height grows (PM rule §4.4.3).
  SIL-819 word-boundary law giữ cho Phân loại/Hãng tàu; KH/Ghi chú theo base
  overflow-wrap:anywhere + floor 10ch. Title đầy đủ giữ trên td KHÁCH HÀNG.
- "Đã hoàn cược" icon-only (raw .btn--primary .btn--sm, Check 14) — title +
  aria-label GIỮ NGUYÊN tên 'Đã hoàn cược'. Dock 172 → **90px**.
- Giữ nguyên: tên ngắn 2-hop (limb PASS), recovery wrap (limb PASS), Bill atomic,
  dates/money/status token nowrap, sticky dock phải.
Kết quả đo lại (same harness): min-content tổng **1083px** ≤ 1144 @1440 và ≤ 1270
@1366 — 0 scroll ngang, mọi cột hiện đủ, dock không đè.

---

## Original plan (round 1, build ed2d0a1f — wraps + short name SHIPPED, caps FAILED)

## Case ID
SIL-1456 (QA 30/11 wave; build a795bca4; vai Kế toán hoapt; /accounting/deposit-tracker; 1440×900 + 1366×768).

## Reproduction
1. Đăng nhập Kế toán (hoapt), mở /accounting/deposit-tracker ở 1440px (và 1366×768).
2. Quan sát bảng theo dõi hoàn cược.

## Actual (a795bca4)
- Bảng 1874px trong khung 1144px: SỐ TIỀN CƯỢC cắt mép phải; NGÀY NỘP CV / NGÀY DỰ KIẾN
  HOÀN CƯỢC / TRẠNG THÁI / GHI CHÚ / THAO TÁC ngoài màn hình, chỉ tới bằng cuộn ngang.
- KHÁCH HÀNG hiện tên pháp nhân đầy đủ ('CÔNG TY TNHH MỘT THÀNH VIÊN LO…') thay vì tên ngắn.
- Chữ hoàn từng phần một dòng + cắt ('Đã hoàn 500.000 · Còn lại 1…').

## Expected
- Thấy đủ mọi cột kể cả Thao tác ở 1440 và 1366.
- Tên khách hàng = tên ngắn (vd 'Long Minh'), full name trong title.
- Chữ hoàn từng phần xuống dòng gọn (đọc đủ).

## Fix (trên nền CR12-01/SIL-1462 đã có: cap 22ch, action dock sticky phải,
## nút sửa icon-only, recovery STACK dưới tổng)
1. **Tên ngắn (BE)**: `listDepositTrackers` thêm hop 2 — join catalog customer theo
   TÊN snapshot (`depositCustomerByName`) + `resolveCustomerShortName(lot, name)`:
   hàng tạo tay (snapshot full name) vẫn ra tên ngắn. FE đã ưu tiên customerShortName
   (fallback customerName trong title) — thay đổi của ticket này là BE projection.
2. **Chữ hoàn từng phần**: bỏ `deposit-col--cut` khỏi dòng recovery → WRAP đủ dòng
   (PM rule §4.4.3 'the cell height grows'); title giữ như bản sao hover. Supersedes
   nhánh 'recovery cuts' của CR12-01 (chính PM rule của CR12-01 ủng hộ wrap).
3. **Đủ cột**: CR12-01 (cap 22ch ×4, action dock sticky + icon-only edit) đã nới ngân
   sách; (1)+(2) chặn 2 nguồn phình còn lại (full-name fallback ≈ +65px/cell, câu
   recovery inline ≈ +220px cột tiền). Ngân sách ước tính với dataset QA ≈ 1095px ≤
   khung 1144px @1440 và 1270px @1366. Luật cắt 1 dòng + title của SIL-1412 giữ cho
   các fact dài khác (Phân loại / Hãng tàu / Ghi chú / tên KH quá dài).

## Supersession / trade-off
- SIL-1412 (29/11, cut 1 dòng + title) GIỮ NGUYÊN cho long facts — chỉ recovery bị
  SIL-1456 (AC 'xuống dòng gọn') + PM rule §4.4.3 của CR12-01 loại khỏi cut law.
- Pin `table-no-truncation` cho deposit đổi 30ch → 22ch (CR12-01) + assert recovery
  KHÔNG còn cut; pin `DepositRefundTrackerPage.styles.test.ts` đổi sang wrap law.
- Tên ngắn cho hàng không khớp catalog (free-text) = tên đã nhập + title (không bịa tên).

## Regression pins
- `backend/src/tests/unit/deposit-customer-short-name.test.ts` (resolver + name-hop join).
- `DepositRefundTrackerPage.styles.test.ts` — recovery wrap (white-space normal, không ellipsis).
- `table-no-truncation.styles.test.ts` — deposit case: 22ch cap + recovery không cut.

## Verification
- `cd backend && pnpm test` (scoped: deposit unit tests) — pass.
- `cd frontend && pnpm vitest run src/pages/accounting/DepositRefundTrackerPage.styles.test.ts src/pages/accounting/DepositRefundTrackerPage.test.ts src/styles/table-no-truncation.styles.test.ts` — pass.
- `cd backend && npx tsc --noEmit` + `cd frontend && npx tsc -b` — 0 errors.
- Rung 1 (CODE-READ) + pins; rung 3 (đo bề rộng bảng ≤ khung @1440/1366, tên ngắn, recovery wrap) thuộc QA retest.
