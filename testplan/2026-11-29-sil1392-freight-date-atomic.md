# SIL-1392 (id 1779) — /config/freight-rate-terms: ngày NGÀY HIỆU LỰC gãy đôi giữa số (regression case)

Case ID: TC-SIL1392-01 (cột NGÀY HIỆU LỰC @1440px) — có fix.
Feature: /config/freight-rate-terms — FreightRateTermsConfigPage (CrudTable, cột 'Ngày hiệu lực' render formatDate(effectiveDate)).

## Đặc tả (nguồn: thẻ SIL-1392, ảnh ann-frt-date.png)
- Trước fix: mọi dòng trong cột cuối 'NGÀY HIỆU LỰC' gãy đôi — '28/11/202' dòng 1, '6' rơi dòng 2 @1440×900 (sidebar mở), build 134baa67, vai admin.
- Mong đợi (ticket): ngày hiện đủ trên 1 dòng, ví dụ '28/11/2026'.
- Khác SIL-1317 (Done — tiêu đề cột quấn 2 dòng + giá dầu 17.842,5926): đây là GIÁ TRỊ ngày gãy giữa số, chưa từng ghi nhận.

## Nguyên nhân (chẩn đoán 29/11)
Base cell của record-table (`styles/record-table.css:112-114`) mang `overflow-wrap: anywhere` — luật phục vụ cột identity/notes, KHÔNG dùng cho token số/ngày. Khi cột bị ép hẹp, token '28/11/2026' bị xé giữa số. Các token nguyên tử khác đã có opt-in: `.num` (nowrap + overflow-wrap normal), `td[data-label='STT']`, `td[data-label='Tuyến']` (page-scoped, SIL-863) — riêng cột ngày chưa có.

## Fix (commit này)
- `FreightRateTermsConfigPage.css` — page-scoped rule (cùng pattern 'Tuyến'): `td[data-label='Ngày hiệu lực']` mang `min-width: 104px` (floor phoi-phieu date-col) + `white-space: nowrap` + `overflow-wrap: normal` + `word-break: keep-all` — token ngày nguyên tử, cột nở theo giá trị, không xé giữa số. Shared CrudTable/record-table law không đổi.

## Automated pins (commit này)
- `FreightRateTermsConfigPage.test.tsx` (describe column floors) — pin css rule ngày: min-width 104px + nowrap + overflow-wrap normal, page-scoped `.cfg-page--freight-rate-terms`.
- Kế cận re-run: crud-table-feed-errors (cùng mount trang), full FreightRateTerms family.

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Design-guidelines §4 no-truncation: single-token values (ngày, mã, biển số) EXPAND — `white-space: nowrap` không clip, cột size theo nội dung; 'text-overflow: ellipsis' trên data cell bị cấm. '28/11/202' + '6' là truncation-fraction — HIGH trigger #5/#9 family (content clipped at width).
- Header 'NGÀY HIỆU LỰC' quấn 2 dòng (SIL-1317) là hợp lệ — header wrap at spaces; VALUE mới phải nguyên tử.

## Not covered bởi hồ sơ này
- Rung 3 (UI DRIVEN 1440px trên build mới): thuộc QA trên build staging — lane không deploy.
- Các catalogue CrudTable khác dùng record-table base (overflow-wrap: anywhere) — nếu cột ngày/token nào khác gãy tương tự thì ticket riêng (fix này page-scoped đúng pattern 'Tuyến', không sửa shared law).
