# SIL-1538 (issue id 2149) — /dispatch-detail: lô chưa phân xe không hiện nhà máy (hiện '—') dù Chứng từ đã nhập nhà máy

Case ID: TC-SIL1538-01
Feature: cột KHÁCH HÀNG & LỘ TRÌNH trên Kế hoạch Chi tiết Xe (/dispatch-detail) — dòng lô CHƯA phân xe vẫn phải hiện nhà máy của container.

## Repro (trước khi sửa — staging build f5471ac6, vai Chứng từ tiepvv tạo lô, vai Điều vận dungnv xem)
1. tiepvv tạo lô ngày 11/12/2026 với nhà máy theo từng container (ví dụ LOG COM / Bill HANGN2383400 / nhà máy NEWEB-KHO 1; hoặc Long Minh / HANGN1104800 / ASKEY-XƯỞNG 1).
2. dungnv mở /dispatch-detail, tìm theo số Bill.
3. Cột KHÁCH HÀNG & LỘ TRÌNH của dòng lô hiện 'LOG COM | — | Bill: HANGN2383400' — nhà máy là dấu '—' trên mọi container của các lô thử.
4. GET /api/shipments/dispatch-detail-plan-rows trả customerRoute.factoryName = null cho dòng fulfillmentId null, dù shipment_containers.factory_name_snapshot = 'NEWEB-KHO 1' (+ operationalSiteId). Gán xe cho lô thì nhà máy hiện ngay — nguồn duy nhất của cột là fulfillment siteSnapshot.deliverySite, nhánh chưa decompose chọn siteSnapshot null.

## Root cause
`listDispatchDetailPlanRows` — mapper `customerRoute.factoryName` đọc đúng một nguồn `toFrozenSiteSummary(row.siteSnapshot.deliverySite).name`; nhánh fulfillment-less (`dispatch-detail-plan-fulfillment-less.ts`) structurally null `siteSnapshot` nên dòng chưa phân xe luôn mất nhà máy.

## Expected
- Dòng CHƯA có fulfillment: factoryName = `factoryNameSnapshot` của container; snapshot thiếu/bỏ trống → tên nhà máy live theo `operationalSiteId` (short name ưu tiên — cùng luật `operationalName`). KHÔNG đổi nguồn khi ĐÃ có fulfillment (siteSnapshot của fulfillment thắng, không đọc nhãn container).
- /shipments-detail không đổi (đang đúng).
- FE `DetailedPlanGrid` render `customerRoute.factoryName ?? '—'` không đổi — BE trả tên là hết '—'.

## Automated pins
- `backend/src/tests/dispatch-plan-rows-factory-fallback.test.ts` — schema-only DB + router thật: 3 case (snapshot thắng / snapshot thiếu → live site / đã có fulfillment giữ nguồn snapshot). Failing-before: 2 case đỏ trên code cũ, pass sau fix.
- Gates: BE tsc --noEmit 0 lỗi (pristine HEAD+diff proof trong thư mục thường), FE `tsc -b` 0 lỗi, suite láng giềng cùng router (reassign + sil1534 + plan-order) 26/26.

## Not covered bằng hồ sơ này
- E2E UI rung 3 trên staging (SHP-2612-00388/00389, tài khoản dungnv) — phụ thuộc staging nhận build mới sau push; verification đọc-only qua API khi build đã lên.
- Pre-existing (không thuộc ticket): unit pin `dispatch-plan-receive-race-guard.test.ts` đỏ trên f5471ac6 — pin quét chuỗi 'Không thể sửa kế hoạch sau khi đã phát hành lệnh điều xe.' không còn trong write module (SIL-2142 đã rework); cần TODO card riêng.
