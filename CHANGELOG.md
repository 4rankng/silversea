# Changelog

## 2026-12-08 — fix(fe): SIL-1523 (QA verdict 08/12) — kg unit trên ô trọng lượng container FCL + banner "Còn thiếu" LCL

Hai lỗi nhánh NHẬP LIỆU sau verdict QA (comment 14606) — phần hiển thị tấn/kg
đã pass giữ nguyên.

- **Ô trọng lượng container (Tạo lô FCL + Sửa lô)** — micro-label
  "Trọng lượng" → "Trọng lượng (kg)" và hậu tố "kg" chuyển vào TRONG ô input
  (overlay phải cố định, pattern UnitInput của ô LCL; trước nằm giữa input và
  nút Lưu, gõ số vào mất cảm giác đơn vị). Cùng component
  `ShipmentCreateContainerRow` nên cả hai form đều nhận; contractLabel,
  aria-label, display tấn khi đóng editor không đổi.
- **Banner "Còn thiếu" LCL** — slot readiness `shipment-cargo-weight` đổi
  nhãn 'Trọng lượng (tấn)' → 'Trọng lượng (kg)' (đồng nhất với nhãn ô nhập
  UnitInput; hết mâu thuẫn "nhập tấn" trên form đã là kg).
- **Pins** — sil930-weight-tan thêm 2 test (micro-label "(kg)", suffix nằm
  trong inputwrap và giữ khi gõ); topline test pin missing hint chỉ đọc kg,
  không còn nhãn nào chứa "tấn".

## 2026-12-07 — feat(fe): SIL-1523 RULE CTO 02/12 — Khối lượng: nhập kg thống nhất + nhãn kg cạnh ô; hiển thị FCL tấn / LCL kg qua formatWeight dùng chung; DB vẫn kg

Quy tắc CTO (ticket SIL-1523): GIỮ NGUYÊN DB lưu kg, chỉ đổi UI nhập + hàm
format hiển thị. (1) NHẬP: mọi ô nhập khối lượng (Tạo/Sửa lô, Chi tiết cont,
thẻ chuyến…) nhập thống nhất kg + nhãn kg hiện rõ ngay cạnh ô. (2) HÀNG CONT
(FCL): tự quy đổi kg → tấn khi hiển thị (÷1.000, bỏ số 0 thập phân vô nghĩa;
24500 → "24,5 tấn") trên TẤT CẢ màn: CUS, Điều vận, Kế toán, Lái xe. (3) HÀNG
LẺ (LCL): giữ kg + dấu phân cách hàng nghìn (1922 → "1.922 kg"). Supersede
spec 24/11 item 03 (ô nhập LCL theo tấn + ×1000) — mọi ô nhập nay là kg.

- **FE format dùng chung** — `lib/format.ts` `formatWeight(kg, mode, options?)`
  với mode `'FCL' | 'LCL'` BẮT BUỘC (tsc liệt kê từng chỗ hiển thị khi đổi
  luật): FCL = tấn như CUS-08 (3 số lẻ = precision kg-integer), LCL = kg với
  grouping vi-VN (2 số lẻ = precision numeric(10,2)). Thêm `formatTonnage` cho
  trục TRỌNG TẢI (tải trọng xe/cont — "Xe 15 tấn", payload cont) luôn là tấn.
- **FE hiển thị** — mọi chỗ gọi formatWeight kèm mode đúng hàng: CUS
  (CusShipmentRow, CusLotView incl. cột cont của drawer LCL, cusExport),
  Điều vận (DetailedPlanGrid, DispatchPlanCardList, DispatchPlanCellValues,
  MasterPlanCellValues + 3 thanh chọn gộp LCL «Tổng …» của MasterPlan/
  DispatchDetail/ShipmentContainers), Kế toán (PhoiPhieuControlPage —
  'Trọng lượng hàng' FCL; containerPayloadKg → formatTonnage), Lái xe
  (DriverTripsPage theo classification LẺ/LẤY LẺ → kg, DriverContainerCard
  tấn — card chỉ render chuyến FCL, SIL-918), portal khách (bảng cont + header
  bỏ "(kg)", mode theo shipment.cargoMode), ContainersCard màn văn phòng
  ("4.200 kg" → "4,2 tấn"). Chuỗi cảnh báo pairWeight (chỉ text) giữ nguyên.
- **FE nhập** — ô LCL "Trọng lượng (tấn)" → "Trọng lượng (kg)" (UnitInput +
  suffix kg; model bỏ ×1000, prefill bỏ ÷1000 — seed kg thô theo FB-069);
  thêm nhãn kg cạnh ô cho ContainerAddForm (suffix), ShipmentContainerLedger
  quick-edit (unit span + aria-label), ContainerInstancesCard (unit span +
  CSS). Wire/DB không đổi — payload vẫn kg như trước. UnitInput thêm props
  `error`/`disabled` (tùy chọn, backward-compatible).
- **Pins** — format.helpers.test (2 mode + formatTonnage, ghim verify CTO
  24500 → "24,5 tấn" / 1922 → "1.922 kg"); shipment-create-model +
  shipment-edit-prefill (kg as-is); master-plan/detailed-plan/CUS LCL display
  '1,922 tấn' → '1.922 kg' (grid/card/export/cus-cards/ShipmentsPage summary);
  thanh gộp 'Tổng X tấn' → 'Tổng X kg' (MasterPlanPage/gop-hang/
  AssignTruckGroupDialog); ContainersCard '4.200 kg' → '4,2 tấn'; portal sort
  header + cells; ClerkShipmentCreatePage label regex tấn → kg.
- **Verify** — FE scoped 457/457 + 4/4 xanh; `tsc -b` 0; FULL FE 8648/8649 —
  1 fail còn lại là flake song song của SalaryAttendancePage.workday-save
  ('thiếu lý do' — `commission-form__error` race, pass 2/2 khi chạy riêng;
  code lương không nằm trong diff này). Không branch, commit thẳng main; KHÔNG
  deploy theo QUY TAC.

## 2026-12-02 — test(repo): clean-clone hợp đồng test — root vitest config ủy quyền frontend + shared build khi install; hết FAIL toàn tập import `@tingting/shared` và collection 2926/8519

Repro QA (clone sạch origin/main b2010385): vitest gọi từ root repo không tải
`frontend/vitest.config.ts` nên rơi qua entry `@tingting/shared` →
`shared/dist/index.js` — artifact gitignore, không tồn tại trong clone — mỗi
file test dây chuyền shared chết ở import
`Failed to resolve entry for package "@tingting/shared"`. Đúng 3 file ghim
seam route/quyền truy cập FAIL toàn tập ("no tests" — import, không phải
assertion): `App.accounting-routes.test.tsx` (tuyến Kế toán incl.
/accounting/receipt-tracking), `App.audit-route.test.tsx` (/audit-logs),
`App.chot-debit-access.test.tsx` (ma trận /accounting/chot-debit) — cả ba
import `Role` từ `@tingting/shared` ngay dòng đầu. Collection rơi 2926 vs
8519 vì phần lớn file không load được. Main repo cũ qua cửa nhờ `shared/dist`
còn sót từ build trước. Cùng bệnh với backend: 157 file test import shared
chết trong clone sạch.

- **Config** — root `vitest.config.ts` ủy quyền `test.projects: ['frontend']`
  (jsdom + `src/test-setup.ts` + alias `@tingting/shared` → `../shared/src`
  theo config gốc, đường dẫn project tuyệt đối); `frontend/vitest.config.ts`
  anchor `process.chdir(__dirname)` khi load — các pin nguồn đọc CSS/TSX qua
  `process.cwd()` (hàng trăm file styles/source-scan) nay resolve giống hệt
  `cd frontend && pnpm test` từ mọi entrypoint (trước đây chạy từ root là
  ENOENT `src/components/…css` đúng lúc collect). Filter file theo path
  frontend-relative (`src/...`) từ mọi thư mục. Thêm script `test` + pin
  `vitest` ở root để `pnpm test` / `npx vitest run` từ root chạy đúng suite,
  không tải bản vitest rời rạc.
- **Setup** — `shared` thêm `prepare` (`pnpm run build`): `pnpm install` trong
  clone sạch tự dựng `shared/dist`, backend test và alias-less resolve đều
  qua — hết phụ thuộc artifact build bị gitignore.
- **Docs** — AGENTS.md: ghi entrypoint root + tiền đề `pnpm --dir frontend
  build` cho pin production-bundle (`numeric-identity.styles.test` đọc
  `frontend/dist/assets`, tự nêu đúng lệnh trong thông báo lỗi).
- **Pins** — hai ghim backend stale cùng lứa (gate `pnpm test:unit`):
  `sil830-settlement-customer-short-name` tripwire đếm projection tên viết
  tắt 3→4 (surface phiếu vượt ứng SIL-1420 đã convert đúng luật từ trước,
  ghim đếm chưa theo); `shipment-debit-summary-unpriced-freeze` 5 expectation
  cập nhật shape `{total, surcharge, formulaNote}` theo trường phụ phí dầu
  SIL-1350 — luật freeze (ô trống vs 0₫, cộng cước, hồi sinh intake) giữ
  nguyên, chỉ shape khai báo thiếu cột mới.
- **Verify** — clean clone: 3 file ghim 16/16 xanh từ cả root lẫn frontend
  entrypoint; suite frontend đủ collection (8519+ — full run trong clone).

## 2026-12-02 — fix(accounting): SIL-1465 CR12-04 — Đổi sang Hóa đơn chặn trùng số HĐ TRÊN CÙNG lô qua mọi kho (kể cả dòng lái xe); đổi chéo lô vẫn đi được

Repro QA 1939 (build a4f3fbf0, surface Theo dõi phiếu thu): phiếu thu lái xe
QA2-1465-C2 (trip 308, lô 800) đổi sang hóa đơn bằng số HĐ
HD-QA1201-DRV-123459 vốn đã sống trên CÙNG lô 800 qua dòng C1 — hệ thống
thành công im lặng, số HĐ sống trên 3 dòng (66 lô 690 + 67/68 cùng lô 800).
Mong đợi: 409 "Số hóa đơn … đã tồn tại trên lô này." khi số HĐ trùng với số
HĐ ĐÃ ĐỔI trên cùng lô (kể cả qua dòng khác của lô); đổi chéo LÔ vẫn thành
công (CR-011 §5.1.6 — một hóa đơn giấy có thể che hai lô).

- **BE** — `receipt-tracking.service` (`assertInvoiceNumberFreeOnLot`): cuộc
  quét per-lô của đường convert nay quét cả kho `driver_incidental_costs`
  (join `trips` theo lô, fold số như mọi kho, tự-loại dòng đang đổi) bên cạnh
  OPS + TRIP — trước đây kho driver miễn mọi cuộc quét conflict (CR-011) nên
  hai dòng lái xe cùng lô lọt lưới. Đổi chéo lô không đổi: quét theo lô nên
  số HĐ sống ở lô khác không chạm. Luật tạo mới (ledger-wide SIL-1101) và các
  index DB (driver vẫn không có unique index — pin sil1109) không đổi. FE
  không sửa: dialog convert đã hiện thông điệp 409 của server inline
  (`role="alert"`), nay có lỗi để hiện.
- **Test** — `cr012-receipt-tracking.test` +3 (trùng-cùng-lô → 409 đúng
  thông điệp + dòng bị chặn không ghi số; trùng-khác-lô → 200; số mới hoàn
  toàn → 200); scoped xanh cr012 19/19, sil1109 + sil1465-ops 9/9,
  `AccountingReceiptTrackingPage.test` 7/7, `tsc --noEmit` backend sạch.

## 2026-12-02 — fix(driver): SIL-1515 EPOD-01 — cờ e-POD OFF thì mọi wording thiếu chứng từ đọc là Tùy chọn; ON giữ nguyên wording chặn theo từng category

Repro QA (build 0a91b366, cờ e-POD OFF, chuyến FCL/LCL đủ mốc, 0 file): trang
chi tiết lẫn trang tải chứng từ vừa nói file là "TÙY CHỌN / Đủ điều kiện hoàn
thành chuyến" vừa gắn badge đỏ "Bắt buộc" cho từng loại file và dòng đỏ
"Thiếu N file e-POD — cần bổ sung đủ trước khi nộp và hoàn thành chuyến." —
cùng một trang tự mâu thuẫn. Mong đợi: khi cờ OFF, thiếu chứng từ là Tùy chọn
trên toàn bộ wording; giữ nguyên wording chặn theo từng category khi cờ ON.

- **FE** — `TripPodSubmission`: badge từng category lật theo công tắc
  (`Bắt buộc` khi ON — wording chặn theo category giữ nguyên theo product
  law QA-DEC01-EPOD-ON; `Tùy chọn` + face trung tính khi OFF), dòng "Thiếu N
  file e-POD" khi OFF đọc "đang tùy chọn theo cấu hình hiện tại, có thể bổ
  sung nếu cần" (không còn "cần bổ sung đủ trước khi nộp và hoàn thành
  chuyến"). `DriverTripDetailPage`: footer Chứng từ không còn câu chặn khi
  OFF — các mục thiếu ghi "(tùy chọn)", dòng notice "Ảnh chứng từ đang tùy
  chọn theo cấu hình hiện tại.", không render list-item rỗng (dấu "·" thừa);
  CTA Hoàn tất mở với 0 file. `DriverTripPodPage`: truyền `epodRequired`
  xuống card chứng từ; copy Hoàn thành chuyến phía OFF ("TÙY CHỌN theo cấu
  hình giai đoạn này") giữ nguyên. FCL (2 nhóm) + LCL (biên bản) đều đọc
  đúng ở cả 2 view. Gate phía server không đổi (OFF = optional đã đúng).
- **Test** — `TripPodSubmission.test` +2 (OFF FCL/LCL: badge Tùy chọn, không
  'Bắt buộc', không câu chặn) · `DriverTripDetailPage.test` +2 (OFF FCL/LCL:
  footer optional, không wording chặn, Hoàn tất enable) ·
  `DriverTripPodPage.test` +2 (OFF FCL/LCL: copy TÙY CHỌN, không list thiếu
  chặn, `epodRequired=false` + `cargoMode` xuống card, Hoàn tất enable chạy
  được); các test ON hiện hữu (badge Bắt buộc, "Thiếu … cần bổ sung đủ trước
  khi nộp", "bắt buộc — thiếu nhóm nào") giữ xanh.

## 2026-12-02 — fix(accounting): SIL-1512 LCL-04 — cước trả deferred nói rõ khi nào giá xuất hiện (editor + Kiểm soát lô hàng + Chọn Debit)

Repro QA (fixture QA-DEC01-15T-GROUP-A/B — nhóm Xe 15 tấn + QA UI Carrier
1128, 'Cước trả' để trống): trước phát lệnh, bảng Kế hoạch điều động tổng
hợp hiện lô theo A 0 ₫ trần, lô dẫn B dấu gạch — không một dòng nào giải
thích cước trả bị DEFER (giá tự xác định từ bảng giá nhà xe sau khi hoàn
thành chuyến); sau khi cả hai đơn issued + hoàn thành, split quan sát được
(174.263 ₫ lead / 0 ₫ follower) đúng nhưng vẫn không hẹn lịch khi giá vắng
mặt. Mong đợi: nói rõ khi nào giá sẽ xuất hiện khi việc xác định bị hoãn;
giữ nguyên tỉ lệ lead/follower.

- **BE** — `debit-settlement-shared.ts`: luật hiển thị thuần
  `isCarrierPayableDeferred` (không luật tiền/split nào đọc): câu hỏi giá
  dồn về KÊNH CỦA CHỦ NHÓM (Lô 1 — dấu "nhảy tiền" 0 ₫ và planned '0' của
  thành viên là di vật split, không phải câu trả lời về giá), chỉ nhà xe
  NGOÀI mang hứa hẹn "bảng giá nhà xe"; bảng wire thêm
  `carrierPayableDeferred` (display-only, optional — rolling deploy). Chủ
  nhóm nằm ngoài cửa sổ ngày của bảng vẫn được hỏi (money-fact loads mở rộng
  theo owner).
- **FE** — MỘT từ vựng `CARRIER_PAYABLE_DEFERRAL_NOTE` ("Cước trả chưa xác
  định — giá trả tự xác định từ bảng giá nhà xe sau khi hoàn thành chuyến
  (phân bổ lead/follower theo cấu hình)."): hiện dưới ô Cước trả ĐV và ô
  Tổng trả của dòng margin khi dòng deferred, cạnh dòng Số tiền chiều Phải
  trả của Chọn Debit. Mặt số giữ nguyên luật cũ (SIL-1081 ghost '—', 0 ₫ là
  giá trị) nhưng không còn 0 ₫ trần đứng chỗ chưa xác định. Editor 'Cước trả
  dự kiến' (Phần 1) cùng từ vựng: helpText defer khi bỏ trống + nhà xe ngoài
  chưa giá ký. Sau khi hoàn thành split giữ nguyên — 174.263 ₫ lead / 0 ₫
  follower, không note, không đổi tiền; cước thu khách vẫn để riêng (ngoài
  phạm vi).
- **Test** — BE debit-board-carrier-payable-law 16/16 (6 pin defer: trước
  phát lệnh deferred cả nhóm; dấu split của thành viên không trả lời câu hỏi
  giá; giá đóng dấu / manual / planned → hết deferred + split đọc như cũ;
  0₫ thật là câu trả lời; xe nội bộ không deferred) · FE
  AccountingDebitClosePage.sil1512-deferred-payable 7/7 (ô deferred nói khi
  nào giá; sau hoàn thành split giữ mặt số, không note; Chọn Debit) · FE
  DispatchPlanEditorCell.sil1512-deferred-help 2/2 (helpText defer + nhánh
  giá matched giữ nguồn giá) · suite SIL-1513 giữ xanh (payable-law,
  carrier-payable, profit, lcl-split) · editor family giữ xanh · tsc FE
  (`tsc -b`) + BE (`tsc -p tsconfig.build.json`) 0 lỗi.

## 2026-12-02 — fix(pricing): SIL-1511 LCL-03 — identity khách × tuyến thống nhất picker/bảng giá/tra cước; chẩn đoán nêu tên nghiệp vụ + dẫn tới thao tác sửa

Repro QA (board 2060): Admin lưu biểu giá 15T cho QA UI 1128 + mục
'KCN ĐÔNG VĂN, HÀ NAM' (hiệu lực 1/12, 281.731 ₫) → bảng biểu giá hiện
'KCN Đồng Văn, Ninh Bình' (picker đọc shortName, grid đọc name — cùng một
route-id nhưng hai luật tên, mapping tuyến không xác minh được); form CUS vẫn
"Chưa có bảng giá — cần nhập tay" + chẩn đoán lộ 'khách hàng #76, tuyến #9'
không nêu record thiếu và không dẫn tới chỗ sửa; nhập Excel báo giá còn ghép
tuyến theo tên/substring first-hit — hai tuyến 'KCN Đồng Văn' (Hà Nam/Ninh
Bình) hoán vị theo thứ tự truy vấn.

- **Shared** `master-data-label.ts` — MỘT luật nhãn identity (operationalName:
  shortName đã trim, fallback name — cùng luật với backend
  `master-data-name.ts`) + `identityLabels` phân biệt tường minh khi label
  chuẩn hóa bằng nhau: tên đầy đủ (mang tỉnh) → name (code) → name (#id);
  `identityLabelKey` là khóa so khớp dùng chung.
- **FE** — Bảng giá cước · Điều khoản cước · Định mức nhiên liệu · Phí đường ·
  Bảng giá nhà xe · Nhà máy: picker VÀ grid cùng `identityLabels` (hết "picker
  chọn HÀ NAM, grid hiện Ninh Bình"); form tạo booking + ô tuyến trong dòng
  container render identity label của đúng option đã chọn.
- **BE** — engine 404 thiếu điều khoản nêu KH + tuyến theo identity law kèm
  dẫn sửa "(bổ sung tại danh mục Điều khoản cước theo tuyến)";
  'Thiếu giá gốc cho X — cần nhập tay' thêm "(bổ sung tại danh mục Bảng giá
  cước)"; raw id chỉ còn làm fallback khi dòng đã mất tên. Lưới báo giá +
  probe preview-rate dùng cùng law (`routeLabels`; "Nhà máy … không thuộc
  khách hàng …" hết lộ id). quotation-import: `matchByName` UNIQUE-or-
  ambiguous — hết `pool.find` first-hit; trùng tên báo "Nhiều tuyến khớp … —
  viết đủ tên phân biệt", matchedRouteName = identity label.
- **Test** — shared master-data-label 7/7 (fixture 2 tuyến Đồng Văn + cặp
  trùng label) · BE sil1511-tariff-route-identity 6/6 (save route-id → quote
  eq-key đúng id đó; message law; matcher hết positional) · FE
  PricingTablesConfigPage.sil1511-route-identity 4/4 (chọn 'KCN ĐÔNG VĂN, HÀ
  NAM' → onSave routeId 9; grid giữ nguyên identity sau save/reload) · BE
  quote-engine/pricing family 62/62 (quote-engine-wiring, sil676, sil1152,
  sil1509, sil1076, sil1039, …) · FE scoped 87/87 (9 config suites + crud-
  table-feed-errors) · tsc: shared + BE `tsc -p tsconfig.build.json` + FE
  `tsc -b` 0 lỗi.

## 2026-12-02 — fix(shipments): SIL-1509 LCL-01 — mở lại lô 15T thiếu giá giữ "Chưa có bảng giá — cần nhập tay" + dẫn nhập cước tay, hết "Chọn loại hàng"

Repro QA (QA-1.docx LCL-01, lô QA-DEC01-15T-MANUAL Long Minh/NEWEB, loại xe
15T): trước lưu form báo "Chưa có bảng giá — cần nhập tay / Thiếu giá gốc cho
15T — cần nhập tay"; lưu rồi mở lại, mục cước chỉ còn "Thiếu loại hàng / Chọn
loại hàng để xem cước LCL dự kiến" — mất dẫn vào quy trình nhập cước tay.

- **BE shipment-detail-reads** — chiếu cước của lô hàng lẻ đi theo luật của
  chính lô (`previewShipmentFreightRate`: deriveLotPricingGrounds →
  classifyLotPricingBasis → engine — cùng đường với preview `?shipmentId=` và
  khóa giá dispatch), không còn dùng lookup cargo×weight của họ chuyến với gate
  `cargoTypeId` — trường form tạo lô không bao giờ viết ("Loại hàng" trên form
  là chế độ hàng lẻ/FCL) nên mọi lô mở lại đều trả thiếu "loại hàng" giả. Thiếu
  giá → MISSING_AUTHORITY "Chưa có bảng giá — cần nhập tay" + freightFormula
  nêu đúng loại xe ("Thiếu giá gốc cho 15T — cần nhập tay"); thiếu căn cứ thật
  giữ message đặt tên cũ (K2.24); thiếu giá ≠ 0 ₫.
- **FE FreightPreviewCard** — block thiếu giá SIL-933 dùng chung cho live
  preview và projection của lô đã lưu (cùng message trước/sau khi lưu) + dòng
  dẫn "Cần nhập tay giá tại ô cước hoặc cấu hình danh mục giá."; block thiếu
  đầu vào K2.24 giữ nguyên cho thiếu căn cứ thật.
- **Test** — sil1509-lcl-lot-projection 4/4 · sil1089-projection-missing-input
  4/4 · FE scoped 5 suites 49/49 (FreightPreviewCard +2 ca thiếu giá 15T/dẫn
  nhập tay, ShipmentDetailPage.sil1089 +1 ca mở lại lô 15T không "Chọn loại
  hàng", sil933, edit-prefill, sil1362-weight-refetch) · FE `tsc -b` + BE
  `tsc -p tsconfig.build.json` 0 lỗi.

## 2026-12-02 — fix(accounting): SIL-1488 FIN-09 — điều chỉnh tăng thu được qua phiếu thu; "chưa phân bổ" thay "Thanh toán thừa"; chọn Quỹ thu ghi Sổ quỹ

Repro QA (QA-1.docx FIN-09, khách 'QA Silversea UI 1128'): xác nhận điều chỉnh
tăng +1.231 ₫ rồi 'Ghi nhận thanh toán' 1.231 ₫ (QA-DEC01/001231) → hộp thoại
"phân bổ 0 đ vào 0 khoản nợ. Còn lại chưa phân bổ: 1.231 đ", nợ vẫn 1.231 ₫;
sao kê (UI/PDF/XLSX) dán nhãn giao dịch "Thanh toán thừa – giữ ở trạng thái
chưa phân bổ" dù nợ còn đúng bằng tiền chưa ghép; 2 phiếu thu mất khỏi Sổ quỹ.

- **BE payment-allocation** — mỗi dòng 'điều chỉnh tăng' (marker `(HĐ: `) có
  đúng một nơi "để tiền": sau khi phát hành Giấy báo nợ thì fold vào số còn
  lại của chính bill đó (cả 2 bề đọc); chuyến đã xóa (chỉ CREATED xóa được,
  apply không chặn trạng thái) vẫn thành mốc TRIP để OLDEST_DUE phân bổ —
  hết cảnh "0 đ vào 0 khoản nợ". Tiền chưa ghép không bao giờ bị FIFO bù trừ
  (SIL-1361 giữ nguyên). Nhãn dòng chưa phân bổ: "Thanh toán chưa phân bổ —
  chờ phân bổ vào công nợ" — mọi bề (dialog/sao kê UI/PDF/XLSX in nguyên note)
  đều nói "chưa phân bổ", không còn "Thanh toán thừa".
- **BE customer-receivable-authority** — fold điều chỉnh sau phát hành vào
  obligation của bill, gate đúng luật marker (ADJUSTMENT, không GBN-ADJ).
- **FE DebtDetailPage** — ô Quỹ thu (không bắt buộc, hình dạng SIL-1477): chọn
  quỹ = phiếu thu mang bộ treasury triple (mã giao dịch thực tế = mã phiếu thu,
  duy nhất từng phiếu) ⇒ đúng một dòng Sổ quỹ IN; bỏ trống = hợp đồng v1, chỉ
  ghi công nợ. Hint trước khi lưu nêu rõ tiền ghi vào quỹ nào/Sổ quỹ hay chỉ
  công nợ.
- **Test** — sil1488 6/6 (fold bill, adjustment mồ côi, phiếu thu đúng 1.231 ₫
  → phân bổ hết + số dư về 0 + 1 dòng Sổ quỹ, tiền thừa đọc "chưa phân bổ",
  quét chuỗi cấm "Thanh toán thừa" trên mọi source) · payment-allocation +
  SIL-1445 unit 53/53 · receivable/statement 29/29 · DebtDetailPage.payment
  (+filters/ledger-sort/receipt-code) 25/25 · BE+FE tsc 0 lỗi · eslint sạch.

## 2026-12-02 — fix(fleet): SIL-1483 DSP-01 — báo cáo năng suất & chuyến cũ gom theo ngày NGHIỆP VỤ VN (đọc tự sửa + backfill)

Repro QA (build 0a91b366, comments 13730/13736): fix f1116dbc đúng cho slot
MỚI nhưng chuyến CŨ (TRP-202611-0612 — slot 1/12 03:36 VN) vẫn nằm bảng
30/11 vì departure_date đã lưu theo UTC date của planned_start_at. QA hỏi
ngược lại: fix chỉ áp cho phát lệnh mới (→ chuyến cũ cần backfill) hay báo cáo
tự tính ngày VN từ mốc thời gian (→ lô cũ phải hiện 01/12). Trả lời: CẢ HAI.

- **Đọc (BE)** — getDailyFleetProductivity + getMonthlyFleetProductivity gom
  theo ngày NGHIỆP VỤ VN của run hour (KB Ch.4 §4.1.2 — 00:00–23:59 VN;
  planned_start_at lưu UTC wall → `((planned_start_at AT TIME ZONE 'UTC') AT
  TIME ZONE 'Asia/Ho_Chi_Minh')::date`, cùng luật localDateInBusinessZone của
  f1116dbc) — chuyến cũ TỰ SỬA khi đọc; thiếu planned_start_at → fallback
  departure_date.
- **Backfill (migration 20261202010000)** — dán lại departure_date theo đúng
  mẫu stamp lỗi (guard: departure_date = UTC date của planned_start_at KHÁC
  ngày VN của chính mốc đó) → mọi surface dùng departure_date (lịch điều xe
  cũ) cũng về đúng ngày; dòng đã dán đúng không bị đụng, chạy lại là no-op.
- **Test** — sil1483-vn-slot-day 5/5 (3 pin write-side giữ nguyên + 2 pin mới:
  báo cáo 01/12 CHỨA chuyến cũ 03:36 VN và bảng 30/11 KHÔNG; backfill dán
  ngày VN + idempotent) · tsc sạch trong file của ticket.

## 2026-12-02 — fix(billing): SIL-1481 EXP-01 — sao kê NCC đọc đúng bên "PHẢI TRẢ": nhãn tổng không còn "(DƯ NỢ PHẢI THU)"

Repro QA (build 7a56f002, comments 13569/13594): file "Xuất sao kê" NCC thiếu
5 nhánh. Verify lại trên main hiện tại: 4/5 đã xanh bằng test thật — kỳ ghi rõ
trong file + SỐ DƯ ĐẦU KỲ / PHÁT SINH TRONG KỲ / SỐ DƯ CUỐI KỲ + tham chiếu
thanh toán trên dòng chi (b22feeaf + EXP-02 0a91b366) và ngày thanh toán hết
lệch UTC (EXP-08 isoDateVn 38e2e4f5). Nhánh còn đỏ duy nhất: nhãn tổng
"(DƯ NỢ PHẢI THU)" trên một sao kê PHẢI TRẢ (QA 13569 điểm d).

- **Nhãn tổng (BE)** — knob `debtSide` ('PHAI_THU' mặc định | 'PHAI_TRA') trên
  render chung statement-export-render: XLSX "TỔNG CỘNG NỢ HIỆN TẠI (DƯ NỢ
  PHẢI TRẢ):", HTML "Tổng nợ (dư nợ phải trả)". statement-supplier (NCC + nhà
  vận tải — cùng đường xuất) truyền PHAI_TRA; phía khách hàng giữ nguyên
  "phải thu" (pin sil1444 không đổi).
- **Test** — supplier-statement-export-content 4/4 (2 assert mới: nhãn PHẢI
  TRẢ trên XLSX + HTML, 0× "phải thu" trong file NCC) · sil1444 (khách
  hàng/AR) + sil1482 (EXP-02 anti-fabrication) xanh — cluster 22/22 · BE tsc
  sạch.

## 2026-12-02 — fix(payables): SIL-1477 FIN-03 — mã giao dịch thực tế mỗi lần trả NCC/NVX là DUY NHẤT (hết chặn khoản trả thứ 2 trong ngày)

Repro QA (build 0a91b366, comments 13713/13728): "Ghi thanh toán" gửi
physicalReference `NCC-<ngày>` CỐ ĐỊNH cho mọi khoản trả NCC trong cùng ngày →
khoản trả thứ 2 (mã biên lai nhập mới hoàn toàn) vẫn 409 "Mã giao dịch thực tế
đã được ghi nhận trên tài khoản này", AP/chi phí/Sổ quỹ đứng yên. Backend
(abdf4189) đúng: cùng payload với reference duy nhất → 201, chi phí chuyển Đã
trả, đúng 1 dòng Sổ quỹ.

- **PayableDetailPage (FE)** — physicalReference = mã biên lai người dùng nhập
  (ô "Mã biên lai *" — đúng bản chất "tham chiếu giao dịch thực tế để đối
  chiếu sao kê ngân hàng / phiếu chi"), không còn hằng theo ngày. Cùng body
  cho NCC lẫn nhà vận tải (PAYMENTS_VENDOR/PAYMENTS_CARRIER) — 1 fix 2 đường.
  Nhập trùng mã = trùng giao dịch thật, 409 khi đó là đúng luật
  (treasury_movements_physical_posted_uniq: tài khoản × chiều × mã).
- **Test** — PayableDetailPage.payment-reference 2/2 (payload mang đúng mã
  biên lai, không bao giờ `NCC-<ngày>`; 2 khoản trả cùng ngày cùng quỹ mang 2
  reference khác nhau) · PayableDetailPage (pay-seed/export/ledger-sort/styles)
  + PayableListPage + debt-payable-aging xanh · FE tsc 0 lỗi trong file ticket.
- **Lưu ý (ngoài scope, đã báo lane liên quan)** — fallback `LUONG-<ngày>` của
  màn chi lương (salary-attendance-components.tsx) cùng họ lỗi: 2 lần chi
  lương/ngày để trống tham chiếu sẽ vấp cùng khóa unique.

## 2026-12-02 — fix(driver): SIL-1516 DRI-01 — IMPORT không chọn cảng hạ: fallback hiện tên điểm trả + địa chỉ đầy đủ (trước/sau accept)

Repro QA (build 0a91b366, QA-1201-SS-RETEST): chuyến IMPORT không chọn cảng hạ,
nhà máy trả hàng "QA DEC NO PHONE" đã cấu hình điểm trả về "QA Address Only Test
Site" (mang địa chỉ) → đơn lái xe hiện "Cảng hạ: QA DEC NO PHONE" và "Địa chỉ
giao hàng: QA DEC NO PHONE" chỉ có TÊN, thiếu địa chỉ đầy đủ cả trước lẫn sau
khi nhận lệnh — dù API fulfillment vẫn trả địa chỉ trong
siteSnapshot.deliverySite.address. "Địa chỉ nhà máy" dash là đúng (nhà máy
không có địa chỉ riêng — không bịa).

- **BE driver.service** — fulfillment detail bổ sung cột `deliverySiteAddress`
  (địa chỉ của điểm trả: snapshot deliverySite.address trước, thiếu thì tra
  master operational_sites.address — không drift, không bịa). Chuỗi
  resolveDeliveryStage ghép 'tên, địa chỉ' cho stage-3 snapshot như cũ (26/26
  delivery-stage tests giữ xanh).
- **FE DriverTaskInfoSections** — fallback IMPORT ghép 'tên điểm trả/nhà máy +
  địa chỉ đầy đủ' (Folio DRI-04): `Cảng hạ` và `Địa chỉ giao hàng` cùng đọc
  composite name + full address — địa chỉ nhà máy thắng khi có, thiếu thì lấy
  địa chỉ điểm trả; ô `Địa chỉ nhà máy` giữ "—" trung thực. Điểm Hạ của LCL là
  direction-owned (FB-105 §3) nên luôn fallback-composite; FCL có cảng hạ/depot
  dẫn đầu giữ tên trần (FB-082 — không ghép địa chỉ của chỗ khác); EXPORT giữ
  nguyên luật riêng (test pin không cho địa chỉ điểm trả rò rỉ vào 2 cột).
- **driver-display** — helper composite không bao giờ ghép lại địa chỉ mà tên
  đã mang sẵn (wire stage-3 đã compose sẵn 'tên, địa chỉ').
- **Test** — DriverTaskInfoSections 3 pin mới (repro "QA DEC NO PHONE" 2 cột
  composite + 'Địa chỉ nhà máy' dash; precedence địa chỉ nhà máy thắng; EXPORT
  không leak) · driver-display 1 pin dedup · e2e fb020 TC-FB020-001 đổi kỳ
  vọng Cảng hạ sang tên + địa chỉ đầy đủ (fixture portless không free-text —
  producer compose).

## 2026-12-02 — fix(config): SIL-1474 follow-up — nhãn dải hàng nặng trên LƯỚI BÁO GIÁ đọc ">= 20 tấn"

Repro QA (build 0a91b366, comment 13745): /config/quotations → frame "QA P2-DATA
27/11 frame A - Long Minh 5T route Que Vo" → lưới Hải Phòng–NEWEB vẫn đọc
"Cont20 >20t" / "Cont40 nặng >20t" (12× ">20t", 0× ">= 20") — fix 06320c1f đã
đổi form LCL / danh mục loại xe / export / seed nhưng bỏ sót bậc nhãn ngắn của
LƯỚI (QUOTATION_GRID_COLUMNS).

- **Nhãn lưới (shared)** — 2 dòng nặng của QUOTATION_GRID_COLUMNS: "Cont20 >= 20
  tấn" / "Cont40 nặng >= 20 tấn" (KB Ch.3 §3.6.4, Ch.5 §5.2.7 — từ 20 tấn trở
  lên; đúng 20,0t là NẶNG). Nguồn duy nhất cho cả lưới khung giá lẫn preview
  nhập file (import classLabel = column.label); nhãn đầy đủ của export
  (classLabel) và parser nhập (nhận cả '> 20' cũ lẫn '>= 20') không đổi —
  round-trip giữ nguyên.
- **Test** — QuotationRouteBlock.inherit 3 pin + QuotationRouteBlock.state 1 pin
  theo nhãn mới · FE src/pages/config 44 files 301/301 · BE quotation
  (export-contract / import-label-parse / sil1070) 13/13 · tsc sạch trong các
  file của ticket.

## 2026-12-02 — fix(accounting): CR12-04 — phiếu thu đủ 3 vai trò: Số phiếu thu trên app lái xe, người chi đủ tên, đổi HĐ theo luật per-lô (SIL-1465)

Repro QA (build 0a91b366, comment 13738): cả 2 nhánh lái xe vẫn đỏ — form chi
phí /my-trips thiếu ô "Số phiếu thu (tùy chọn)" khi chọn Phiếu thu (form mới
chỉ Tên chi phí/Số tiền; form sửa chỉ Tên khoản chi/Thực chi/Ngày chi/Ghi
chú/Lý do điều chỉnh); dòng lái xe trên Theo dõi phiếu thu + Excel trống
"Người chi / Bộ phận"; sau [Đổi sang Hóa đơn] dòng gốc /my-trips vẫn chỉ hiện
nhãn "Phiếu thu", không thấy số HĐ mới. Cộng UAT 13494: đổi HĐ sang SỐ ĐÃ SỐNG
Ở LÔ KHÁC bị chặn "dù Folio Ch.6 quy định kiểm tra trùng trên cùng lô".

- **App lái xe (FE + BE)** — ô "Số phiếu thu (tùy chọn)" trên cả form nhập mới
  (khi tick Phiếu thu) lẫn form "Sửa khoản chi"; batch create + đường ghi
  driver (insertDriverIncidentalCostTx) lưu receipt_number (cột SIL-1470 có
  sẵn, trước chỉ màn kế toán ghi). Cặp Số/Ngày hóa đơn của card 141026230700
  vẫn cấm trên màn lái xe — đây là lane phiếu thu, khác cặp đó.
- **Người chi / Bộ phận (BE)** — dòng lái xe hiện tên lái xe (không còn "—"):
  coalesce(users.fullName, drivers.name). Card 20261005 ("company-paid names
  nobody") bị QA 13738 vô hiệu CHO CỘT NÀY (cột theo dõi phải gọi được người
  chi); payerKind giữ nguyên ngữ nghĩa quyết toán. UI + Excel dùng chung 1
  nguồn.
- **Caption đồng bộ (FE)** — dòng đã lưu ưu tiên Số HĐ sống: RECEIPT đã đổi →
  "HĐ <số>" như dòng Hóa đơn, hết "không thấy số hóa đơn mới" trên /my-trips.
- **[Đổi sang Hóa đơn] dedup per-lô (BE + migration)** — convert chỉ chặn
  TRÙNG TRÊN CÙNG LÔ (409 "đã tồn tại trên lô này", cross-store ops+trip của
  lô, tự loại trừ dòng đang đổi, kho driver miễn theo CR-011); số đã sống ở
  LÔ KHÁC đổi được (Folio Ch.6). Luật SIL-1101 ledger-wide GIỮ NGUYÊN trên
  mọi đường TẠO (assert + advisory lock + pin test không đổi); 2 index backing
  của chi phí rescope per-lô/per-chuyến (20261202000000) — dòng không có lô
  (supplier bills) vẫn theo luật ledger-wide.
- **Test** — cr012-receipt-tracking 15/15 (3 pin mới: cross-lot convert 200,
  driver payerName, migration apply-on-schema) · sil1109-invoice-number-race
  xanh (races đúng 1 winner; pin index rescope: tên mới có, tên ledger-wide
  của 2 kho chi phí phải gone) · sil1470 + sil1465-ops-receipt-invoice-optional
  + invoice-number-conflict + ops-expense-duplicate-gate xanh — BE cluster
  56/56 · FE driver cluster 55/55 (4 pin mới) · FE tsc 0 lỗi trong file của
  ticket (2 nhóm lỗi sẵn trong WIP song song của lane khác) · BE tsc 0 lỗi.

## 2026-12-02 — fix(billing): Sao kê export hết lệch ngày UTC — 1 ngày nghiệp vụ (Asia/Ho_Chi_Minh) cho lọc + UI + PDF + XLSX (SIL-1506)

Repro QA: Sao kê Long Minh lọc 29/11→29/11 — UI + bảng giao dịch đúng 29/11
(14/14 dòng khớp), nhưng PDF vẫn chứa phiếu thu P2-R101-1247 100.000 ₫ ngày
28/11, Excel 13 dòng 29/11 + 1 dòng 2026-11-28; export riêng 28/11 KHÔNG
chứa phiếu này. Portal row + Accounting ledger ghi 29/11 cho cùng ref. QA-2:
chỉ 1 dòng sai ngày trong sample, lặp lại cả browser Asia/Ho_Chi_Minh.

- **Root cause (BE)** — các bề mặt export cắt NGÀY UTC của instant
  (`new Date(ts).toISOString().slice(0,10)` trong ô ngày XLSX/HTML + due-sort
  keys; `toLocaleDateString('vi-VN')` host-tz trong PDF) trong khi UI +
  bộ lọc dùng ngày Asia/Ho_Chi_Minh — instant 17:00Z in 28/11, UI 29/11.
- **Một định nghĩa ngày nghiệp vụ (BE)** — `isoDateVn` (lib/vn-date,
  Asia/Ho_Chi_Minh, không phụ thuộc host TZ) cho ô ngày XLSX + HTML,
  "Ngày phát sinh" unpaidTrips + due-sort keys, và PDF `viDate` pin cùng
  timezone. Mỗi ngày export nằm trong kỳ đã lọc; ranh giới ngày VN +07:00
  (16:59Z còn hôm nay, 17:00Z sang hôm sau).
- **Test** — BE unit 88/88 (7 pin mới `sil1506-statement-export-date.test.ts`
  gồm case P2-R101-1247 + ranh giới + wiring scans; 81 sil144x/sil150x/live-bks
  giữ xanh) · `tsc --noEmit` 0 lỗi.
- **Đồng tác giả** — row-plumbing `billNumber` (SIL-1489/PORTAL-01 của lane
  "SSCONS fin+portal") đi kèm trong commit này để cây build xanh được giữa
  race với session WIP thứ ba (type + fill bắt buộc cùng commit); phần
  description-composition của SIL-1489 vẫn do lane đó layer tiếp. WIP date-law
  ban đầu (isoDateVn + ô ngày) của session WIP thứ ba được giữ nguyên.

## 2026-12-02 — fix(billing): Giấy báo nợ ĐÃ HỦY đánh dấu nổi bật cả 2 export, số tiền là lịch sử (SIL-1505)

Repro QA: note Long Minh đã hủy 15/09/2027 (3.780.000 ₫) → tải cả 2 định dạng
(portal hiện "Đã hủy", vẫn enable 2 nút export) — PDF có 'CANCELED' raw, Excel
vẫn có dòng "Tổng thanh toán 3.780.000" bình thường, không đánh dấu hủy →
file forward có thể bị hiểu là còn phải trả.

- **Excel (BE)** — cả 2 renderer: LongMinh sheet có banner đỏ "CHỨNG TỪ ĐÃ
  HỦY — số tiền trong bảng kê này KHÔNG còn phải thanh toán" dưới tiêu đề +
  summary "Tổng thanh toán (chứng từ ĐÃ HỦY — không phải trả)"; templated
  sheet "Tổng cộng (ĐÃ HỦY — không phải trả)". Cả 3 điểm guard đúng
  `=== 'CANCELED'` — note sống không bị đánh dấu nhầm.
- **PDF (BE)** — banner đỏ "GIẤY BÁO NỢ ĐÃ HỦY — số tiền dưới đây là lịch
  sử, không còn phải trả." dưới header (kèm status "Đã hủy" localize từ
  SIL-1503) + dòng tổng đổi "Tổng thanh toán (chứng từ ĐÃ HỦY — không phải
  trả)". Pure seam `debitNotePdfCancellationBanner` +
  `customerDebitNotePdfTotalLines(totals, status)`.
- **Folio chưa định nghĩa** cách nhận note hủy trong file → cần confirm owner;
  đánh dấu hiện tại = banner + nhãn tổng (conservative, không đổi số liệu).
- **Test** — BE unit 42/42 (9 pin mới
  `sil1505-debit-note-canceled-marking.test.ts` + 6 sil1504 + 7 sil1503 + 10
  sil1502 + 10 debit-note-live-bks) · `tsc --noEmit` 0 lỗi. (Đồng tác giả một
  phần: lane "SIL leftovers" dựng nhánh Excel của SIL-1505 trong lúc lane bị
  giao trùng; giữ nguyên + hoàn thiện phần PDF tại commit này.)

## 2026-12-02 — fix(accounting): Tách nhóm không còn làm mất payable + margin trên Kiểm soát lô hàng (SIL-1513)

Repro QA (fixture QA-DEC-LCL-GRP-A/B): 2 phải thu 2.004.000 ₫/lô + payable xe
120.000 ₫ ×1 (margin 3.888.000 ₫) → bấm "Tách nhóm" — 2 ô Tổng thu giữ nguyên
nhưng Cước trả ĐV, Tổng trả và Lợi nhuận của CẢ 2 dòng về dash, mất luôn
margin gốc.

- **Nguyên nhân (read-path)** — luật đọc `deriveDebitCarrierPayableCell` chỉ
  mở kênh tiền đã lưu (`cost_group_freight_manual` ?? `planned_carrier_cost`)
  khi lô còn `costGroupId`; "Tách nhóm" cả nhóm khôi phục đúng tiền per-lot vào
  kênh đó (SIL-493: Lô 1 giữ 100% — manual sống qua dissolve + planned mirror;
  thành viên giữ dấu 0₫ SIL-492) rồi mới xóa `costGroupId` ⇒ ô về null → '—',
  kéo sập cả Tổng trả lẫn Lợi nhuận.
- **Fix (chỉ đường đọc, không đổi dữ liệu lưu)** — kênh FIN-04 đọc được cả khi
  lô đã tách nhóm: thành viên 2..N của nhóm vẫn 0₫ "nhảy tiền"; các lô còn lại
  đọc manual ?? planned đầu tiên khác-null. Không có tiền lưu ở kênh nào vẫn là
  "Thiếu cước trả ĐV" (null) — không bịa 0₫; dấu trên chân chuyến vẫn thắng
  như cũ. Một luật dùng chung cho bảng Kiểm soát lô hàng và Chọn Debit.
- **PostingTrace** — "Tách nhóm" KHÔNG phải presentation-only: nó ghi tiền vào
  `trip_carrier_info` / `planned_carrier_cost` (lcl-grouping +
  lcl-cost-group-freight) nhưng KHÔNG post bút toán kế toán (ledger chỉ bắn ở
  Khóa chuyến / lưu số liệu — `LedgerService.postTripCompletion`); dữ liệu lưu
  sau split đã money-neutral (120.000 ₫ vẫn nằm trên lô chủ) — chỉ đường đọc
  làm mất tiền.
- **Test** — unit mới `lcl-split-payable-margin-restore.test.ts` (4 pin: lô chủ
  giữ 120.000 ₫ + lợi nhuận 1.884.000 ₫; lô thành viên 0 ₫ + 2.004.000 ₫;
  hiển thị trước/sau split y hệt + aggregate 3.888.000 ₫; honest-null không bịa
  0₫) · 8 file unit liên quan 90/90 xanh (lcl-unmerge-revert-r39,
  lcl-gop-hang-money-wiring, lcl-unmerge-reprice-survivor,
  debit-board-carrier-payable(-law), debit-board-profit,
  debit-board-rate-overrides) · `tsc -p tsconfig.build.json --noEmit` 0 lỗi.

## 2026-12-02 — fix(billing): PDF Giấy báo nợ khớp phục tổng — Tạm tính + VAT (kèm %) + Tổng thanh toán (SIL-1504)

Repro QA: note Long Minh 15/12 — PDF cộng 2 dòng charge 4.160.000 ₫ + 550.000 ₫
= 4.710.000 ₫ nhưng "Tổng cộng: 5.086.800 ₫" không có dòng thuế hay giải thích
(VAT 8% 376.800 ₫ đã gom trong line amount theo Excel). Note 28/11 lặp lại.

- **Khối tổng (BE)** — PDF in Tạm tính trước VAT + VAT + Tổng thanh toán (bao
  gồm VAT): 4.710.000 + 376.800 = 5.086.800 khớp phục không cần suy diễn (2
  format cùng câu chuyện: Excel có "VAT đã bao gồm trong các dòng"). Nhãn VAT
  mang % từ dữ liệu dòng (`vatRate` 0.08 → "VAT (8%)") — hết hardcode 8%;
  tỷ lệ hỗn hợp/thiếu → "VAT" trơn; dòng miễn thuế không bịa %.
- **Fallback, không bịa 0 (BE)** — totalNet/totalTax/totalGross là optional
  (legacy rows chưa stamp) → fallback tổng dòng effective (amountOverride ??
  baseAmount, loại excluded) + totalInclVat; trước đây money(undefined) in
  "0 ₫" bịa. Pure seams `resolveDebitNotePdfTotals` +
  `customerDebitNotePdfTotalLines`.
- **Test** — BE unit 33/33 (6 pin mới `sil1504-debit-note-pdf-totals.test.ts`
  + 7 sil1503 + 10 sil1502 + 10 debit-note-live-bks) · `tsc --noEmit` 0 lỗi.
  (Đồng tác giả một phần: lane "SSCONS fin+portal" dựng khung khối tổng ban
  đầu trong lúc 2 lane cùng file; ownership đã trao đổi, hoàn thiện theo spec.)

## 2026-12-01 — fix(billing): PDF Giấy báo nợ có tên khách + trạng thái localize từ record portal (SIL-1503)

Repro QA: cùng note Long Minh 28/11 + 15/12 — PDF ghi "Khách hàng: Chưa xác
định" + "Trạng thái: SENT" (raw enum); Excel dùng đúng Long Minh, portal card
hiển thị "Đã gửi". Note thứ 2 lặp lại cả 2 lỗi.

- **Tên khách (BE)** — `exportDebitNotePdf` nhận tên đã resolve qua
  `resolveBillingDocumentIdentity` (CÙNG live resolver với đường XLSX —
  customers.name, fallback entityName): header in "Khách hàng: Long Minh", hết
  "Chưa xác định". Portal export route resolve identity trước render. Entity
  chưa có tên → fallback "Chưa xác định" (không để trống).
- **Trạng thái localize (BE+FE+shared)** — một nguồn nhãn dùng chung
  `DEBIT_NOTE_STATUS_LABELS` (@tingting/shared, 8 trạng thái đúng chữ portal
  card: "Bản nháp"/"Đã gửi"/…/"Đang tranh chấp"/"Đã hủy"); map cục bộ ở
  PortalDebitNotesPage gỡ (single source), PDF header in nhãn thay raw enum.
  (Map trùng tên với bản SIL-855 cũ trong constants đã được gộp về 1 nguồn.)
  Pure seam `customerDebitNotePdfHeaderLines`.
- **Test** — BE unit 27/27 (7 pin mới `sil1503-debit-note-pdf-header.test.ts`
  + 10 sil1502 + 10 debit-note-live-bks) · FE portal 63/63 · shared build
  xanh · `tsc --noEmit` backend 0 lỗi · `tsc -b` frontend sạch.
  (Đồng tác giả một phần: lane song song "SSCONS fin+portal" đã localize
  status + gộp map trùng trong lúc 2 lane cùng đụng file — đã trao đổi
  ownership, giữ nguyên kết quả hội tụ.)

## 2026-12-01 — fix(billing): Giấy báo nợ portal hết mất Bill khách — mô tả phí + SO BILL cùng 1 nguồn (SIL-1502)

Repro QA: Long Minh → Giấy báo nợ → tải cả 2 định dạng note 28/11 (4.510.000 ₫)
và note 15/12 (5.086.800 ₫) — PDF chèn mã lô nội bộ "lô SHP-2611-01011 (chốt
từ snapshot khóa lô)" vào CẢ 2 mô tả phí (mất Bill/Booking khách), Excel cột
SO BILL trống trên dòng charge; lặp lại ở note thứ 2 (mã khác, SO BILL vẫn
trống).

- **Cùng một nguồn (BE)** — Bill/Booking khách (shipments.blNumber ??
  bookingRef, tối đa 1 cái/lô) đi vào kênh live-lot claims cạnh BKS/loại xe:
  `DebitNoteLotBillingIdentity.billNumber` được loader cấp và
  `applyLiveLotIdentityToFrozenLine` re-stamp cả `renderData.billNumber` (cột
  SO BILL đọc đúng ô này) lẫn mô tả phí: thân `— lô <mã nội bộ> (chốt từ
  snapshot khóa lô)` thành `— Bill/Booking <ref> (chốt từ snapshot khóa lô)`.
  Dòng lưu KHÔNG đổi (regex claim key giữ nguyên) — chỉ dòng render; re-stamp
  idempotent (route + renderer enrich chồng nhau vô hại). Lô không có ref giữ
  nguyên văn bản đóng băng + SO BILL trống — không bịa ref.
- **Mọi format (BE)** — portal `/debit-notes/:id/export` enrich dòng qua
  `enrichLinesForDebitNoteRender` TRƯỚC khi render mọi format (PDF trước đây
  là đường render thô duy nhất không enrich); 2 renderer XLSX (templated +
  LongMinh) đã enrich sẵn. Tiền đóng băng không đổi.
- **Test** — BE unit 20/20 (10 pin mới `sil1502-debit-note-bill-booking.test.ts`
  + 10 debit-note-live-bks giữ xanh) · `tsc --noEmit` không lỗi ở file touched
  (1 lỗi sẵn có `portal-event-ack-roundtrip.test.ts` app.listen overload —
  ngoài phạm vi diff).

## 2026-12-01 — fix(accounting): CR12-02 — báo cáo Phải trả & drawer "Lô chưa thanh toán" bám cửa sổ đang xem, dòng in trọn (SIL-1463)

Repro QA (build 0a91b366): /accounting/phoi-phieu đặt Từ 01/11 – Đến 30/11
(rows refetch) → bấm Bảng 1 "XE NHÀ — SILVER SEA" — drawer mở với subtitle
"Phải trả · 2026-12-01 → 2026-12-31", party-lots API query THÁNG 12 (0 lô)
trong khi tháng 11 có 9 lô chưa thanh toán; month switcher "Tháng 11/2026"
không refetch Bảng 1 (số liệu 2 view giống hệt). Trước đó (build 8215a7fa)
drawer còn cắt chữ: bảng chuyến giam trong cửa sổ cuộn 130px (373px nội
dung — dòng 1 hiện ~49%, dòng 2 không thấy), ngày "07/09/202" + "6" xuống dòng.

- **Cửa sổ (FE)** — `PhoiPhieuReportSection` hết freeze tại mount: window
  re-seed theo trang (last change wins) — đổi tháng trên chip topbar
  ("Đổi tháng cho toàn bộ báo cáo") refetch cả 2 bảng, và bộ lọc "Khoảng
  ngày hẹn" của board khi đặt sẽ kéo báo cáo + drawer theo đúng dải đó.
  Sửa tay trên picker của báo cáo vẫn giữ tới lần đổi window kế tiếp.
- **Drawer (FE)** — bảng chuyến bọc wrapper `ppc-lots-table-wrap`
  (overflow-visible) — flex auto-minimum của vendored `div.overflow-x-auto`
  về 0 là nguyên nhân squeeze 130px; dòng in trọn, drawer body giữ cuộn.
  NGÀY nới 84 → 104px (mặt chữ live rộng ~11% so harness: sweeper đo content
  75px vs 72px cell) — DD/MM/YYYY luôn 1 dòng. Floor: 1092px per-party /
  1204px batch (pinned 1018 = 44 select + ladder, Ghi chú ≥74).
- **Test** — `sil1463-window-sync` 2/2 (month chip refetch + board window kéo
  report & drawer) · styles pin cập nhật (floor 1092/1204, rows-whole
  wrapper) · scoped cluster 8 files 76/76 · toàn surface kế toán
  (pages+features/accounting) 104 files 907/907 · FE tsc 0 lỗi.

## 2026-12-01 — fix(accounting): sao kê nhà xe TRA ghi tên nhà xe là bên nhận trong header (SIL-1510)

Repro QA: batch payable T12 đã close (QA-DEC-LCL-GRP2-C/D) → xuất sao kê nhà
xe — preview gọi đúng "nhà xe: QA UI Carrier 1128" nhưng workbook chỉ 1 sheet,
header + cột khách hàng đều là Long Minh; tên nhà xe không tồn tại trong file
→ khi forward, người nhận không rõ bên nhận sao kê.

- **Header (FE)** — workbook TRA (BẢN KÊ CÔNG NỢ NHÀ XE PHẢI TRẢ) đổi định
  danh header sang bên nhận kèm nhãn "nhà xe: <tên>" (đúng ngữ cảnh preview
  dialog); khách hàng chỉ còn là dữ kiện từng dòng shipment (cột KHÁCH HÀNG).
  Không giải được nhà xe → "nhà xe: —", không bịa tên. Hướng THU (GIẤY BÁO NỢ)
  giữ nguyên: khách là định danh header.
- **Wire (BE)** — round preview mang thêm `carrierLabel`, cùng luật đặt tên với
  bảng TỔNG HỢP đợt chốt, để header workbook dùng đúng tên nhà xe preview
  dialog hiển thị (không suy đoán tên).
- **Số liệu đã verify giữ nguyên** — 0₫ / 120.000₫, VAT 0%, BKS thực
  15C-991.49, "Xe 2.5 tấn"; shape 1 sheet 5 cột không đổi.
- **Test** — FE `debit-note-export.test.ts` 3 pin (TRA header nhà xe + không
  nhận diện khách ở header, thiếu tên → "nhà xe: —", THU nguyên vẹn) · BE
  `debit-round-payable-ledger.test.ts` pin wire `carrierLabel` (PLATE + CUST
  carrier key).

## 2026-12-01 — fix(portal): in sao kê từ browser ra đủ dòng giao dịch + số phiếu thu (SIL-1501)

Repro QA: Sao kê công nợ Long Minh → In từ browser (điện thoại) — ra đúng 1
trang: header + kỳ + 2 phép đối chiếu + thẻ Cần theo dõi; mất toàn bộ mục
"Chi tiết giao dịch" (gồm dòng phiếu thu 17.454 ₫ + số dư chạy). PDF/XLSX
tải riêng vẫn đủ 7 trang.

- **Nguyên nhân (FE)** — 2 lớp clip khi in: (1) root chain
  `html, body, #root { height: 100%; overflow: hidden }` (base.css — "app root
  giữ 844px + hidden overflow", QA-2: override riêng shell KHÔNG đủ) và
  (2) shell khách ≤1023px là flex column cao cố định 100dvh với
  `.customer-shell__content` là scrollport (`overflow-y: auto`). Browser print
  cắt cả hai theo khung nhìn nên nội dung dưới nếp gấp không được phân trang.
- **Print layout (FE)** — `@media print` scoped `body:has(.portal-ledger)` +
  `html:has(.portal-ledger)`: trả root chain + shell về normal flow khi in
  (đủ dòng giao dịch + số phiếu thu + số dư chạy, hết kẹt 1 trang summary);
  bỏ control tương tác + thẻ "Cần theo dõi" khỏi bản in (QA-2 verified
  direction: bản in = 2 phép đối chiếu + Chi tiết giao dịch), giữ nhãn
  "Kỳ đã áp dụng"; thead hết offset dính; dòng không cắt giữa trang. Bảng
  ledger KHÔNG bị ẩn khi in (contract pin).
- **Test** — FE portal 60/60 (10 files, 5 pin mới
  `PortalStatementPage.sil1501-print.test.tsx`) · `tsc -b` clean · smoke
  Playwright print-emulation 390px với root chain thật: screen kẹt
  (root 844px + hidden, scroller 786/6.231px — đúng defect QA-2), print đủ
  40/40 dòng + ẩn chrome/cards + thead static.

## 2026-12-01 — fix(accounting): bảng kê NCC hết chèn dữ liệu lạ, đúng vai trò 2 bên, VAT theo nguồn (SIL-1482)

Repro QA: tạo bảng kê NCC 38.157 ₫ / 48.263 ₫ → Xuất Excel — workbook chèn
biển số 15H-174.23 + tuyến KCN Đồng Văn (không có trong preview), NCC ghi "Bên
thuê dịch vụ" / Silver Sea ghi "Bên cung cấp dịch vụ" (đảo vai trò), và tính
VAT 8% (K22 = K21×0,08) dù form không có ô thuế.

- **Dữ liệu lạ (BE)** — dòng khấu hao NCC mang `sourceId` là id SỔ CÁI
  (`expenses.id`), không phải `trip_expenses.id`; enrich trước đây tra bảng
  trip_expenses theo id này nên va chạm id gắn nhầm biển số/tuyến của chuyến
  khác vào bản xuất. Bên AP không tra bảng đó nữa (AR giữ luật sửa dòng phí
  legacy); dòng NCC khai báo renderData trống — biển số/tuyến/mã chứng từ để
  TRỐNG khi nguồn không có (documentCode chỉ trám khi khóa thiếu, bản khai
  null giữ trống).
- **Vai trò (BE)** — mẫu bên NCC: NCC = "BÊN B (BÊN CUNG CẤP DỊCH VỤ)",
  Silver Sea = "BÊN A (BÊN THUÊ DỊCH VỤ)" — theo cấu trúc hợp đồng (A = bên
  thuê, B = bên cung cấp) nên câu đối chiếu "Bên B đã hoàn thành cung cấp cho
  Bên A" đúng cả hai chiều; AR giữ nguyên.
- **VAT theo nguồn (BE)** — hết `*0.08` và nhãn "THUẾ GTGT 8%" chết cứng: ô
  thuế = thuế tổng chứng từ tự mang (net/tax/gross dòng), nguồn không có thuế
  thì nhãn + ô + biến mẫu để TRỐNG (luật 0-vs-missing); nhãn suất lấy từ thuế
  suất dòng khi nguồn mang.
- **Preview = workbook** — dòng không mang định danh không gộp: nguồn không có
  dữ kiện "cùng chuyến" thì mỗi khoản mục giữ một dòng như bản xem trước.

Tests: unit source-scan `backend/src/tests/unit/sil1482-supplier-statement-export.test.ts`
(8 pin — renderData trống, không tra trip_expenses bên AP, documentCode null
giữ trống, ô render ?? null, không gộp dòng không định danh, vai trò 2 bên,
VAT không `*0.08` và trống khi nguồn không thuế; không import chuỗi db).

## 2026-12-01 — fix(accounting): trả NCC bắt quỹ chi + phân bổ vào chi phí + đúng 1 dòng Sổ quỹ (SIL-1477)

Repro QA: thanh toán NCC 38.157 ₫ (QA-DEC01-COMPANY-PAY-38157) — AP đóng về
0 ₫ nhưng chi phí vẫn "Ghi nợ" sau reload, Sổ quỹ/XLSX không có dòng mới, form
thiếu ô quỹ chi và chọn khoản chi.

- **Bắt quỹ chi (BE)** — `/payments/vendor` và `/payments/carrier` từ chối
  TRƯỚC khi ghi khi thiếu nguồn quỹ/mã giao dịch thực tế ('Chọn quỹ, ngày và
  mã giao dịch thực tế.' — cùng luật với createExpenseVoucher). Đủ ba trường
  ⇒ đúng MỘT dòng Sổ quỹ (insertTreasuryMovement đã có chốt chặn unique).
- **Hộp Ghi thanh toán (FE)** — thêm ô Quỹ chi (bắt buộc) + chọn khoản chi
  chưa thanh toán của NCC (tổng phân bổ phải bằng số tiền); body mang
  treasuryAccountId/valueDate/physicalReference + allocations. Khoản được
  chọn và đủ phân bổ chuyển "Đã trả" (+ settledByPaymentId) — thanh toán một
  phần thì phần còn dư giữ nguyên "Ghi nợ" (đúng mô tả sẵn có trên form chi
  phí). BE đã có sẵn machinery (settleExpensesForPayment) — trước đây form
  không gửi gì nên không dòng Sổ quỹ, không phân bổ.

Tests: story DB 1/1 (thiếu quỹ → 400; có quỹ + phân bổ → 1 dòng Sổ quỹ, chi
phí chọn chuyển Đã trả, phần dư giữ Ghi nợ; thanh toán một phần không tất
toán) · payment neighbors 30/30 · PayableDetailPage 2/2 · tsc FE+BE.

## 2026-12-01 — fix(accounting): phiếu chi áp khoản trả vào nghĩa vụ nhân viên, chặn trả 2 lần (SIL-1476)

Repro QA: phí 29.371 ₫ (QA-CASH-DEC01-1710) trả bằng phiếu chi — Sổ quỹ + ví
OPS đúng — nhưng "Còn phải hoàn ứng" vẫn −94.376 ₫ (kỳ vọng −65.005 ₫) và vẫn
mời Lập phiếu hoàn ứng cho toàn bộ (nguy cơ trả 2 lần).

- **paidOut — thành phần thứ năm của công thức** (Folio ch.6): `Còn phải hoàn
  ứng = Tổng đã ứng − ĐNTT − Đã nộp lại − Đã tất toán qua phiếu + Đã chi tiền
  mặt`. Khoản trả bằng tiền thật (phiếu chi FORWARDER OUT đã áp vào chi phí —
  expenseCashAllocations) làm GIẢM nghĩa vụ của đúng nhân viên. Một nguồn cho
  canonical balance, Tồn tạm ứng và roster quyết toán; báo cáo + drill mang
  đủ thành phần (thêm cột "Đã chi tiền mặt" ở Quỹ cá nhân, thêm nhóm giao
  dịch trong drill; Σ nhóm = ô click).
- **Chặn trả 2 lần**: phần đã trả tiền mặt không claim/đòi lại lần hai —
  claim lát chi phí của phiếu chi-bù trừ phần đã trả (getExpenseCashTotalsBatch);
  picker khoản chi + validator từ chối chi phí đã thanh toán; phiếu cân đối số
  dư vượt "số còn phải hoàn ứng" bị 400 — không đẩ số dư sang phía đối diện.
- Đảo phiếu/REVERSED tự khôi phục (luật theo status); ví OPS, Sổ quỹ và nhánh
  cấn trừ (phiếu hoàn ứng không phát sinh tiền quỹ) giữ nguyên hành vi.

Tests: story DB 1/1 (−94.376 → −65.005 → refund −94.376 bị chặn → phiếu
−65.005 claim đúng 1 lát 65.005 → dư 0) · sil1420 7/7 · hàng xóm DB 15/15 ·
unit 49/49 · FE 40/40 · tsc FE+BE 0 lỗi.

## 2026-12-01 — fix(accounting): chặn thanh toán lương vượt số dư payable CÒN LẠI trước khi post (SIL-1475)

Repro QA: kỳ còn 84.761 ₫, nhập 84.762 ₫ + quỹ tiền mặt R2-F2 → thanh toán
vẫn post (Treasury/XLSX 84.762 ₫ ra, Payroll 100.001 ₫ đã trả, còn −1 ₫).
Hai lỗ hổng, nay bịt cả hai TRƯỚC khi post:

- **Guard BE nới +1 làm tròn** — `recordDriverPayoutTx` chặn `amount >
  balance + 1` nên vượt đúng 1₫ lọt qua. Nay strict `amount > balance`
  (Folio ch.6: "hệ thống chặn chi vượt số tiền còn phải trả"); nhập 84.762
  với 84.761 còn lại bị 422 nêu tên lái xe + số dư, số dư không đổi.
- **Hộp Ghi thanh toán lương không đối chiếu số dư** — `overLimit` chỉ chặn
  mốc 1 tỷ. Nay chặn `amount > payable` đúng số "Còn được thanh toán" đang
  hiển thị: hiện lỗi "Số tiền vượt số dư còn phải trả (còn X ₫)", khóa nút
  Ghi nhận, không gọi API.
- **Khoản thanh toán ghi nhận kỳ lương mà nó thuộc về** — note mang
  "Kỳ lương MM/YYYY" theo ngày chi (`payoutPeriodLabel`, cùng luật với
  bucket backend).

Failing-first: FE hộp thoại 2 fail trước fix → 9/9; guard unit 8/8 (kèm
case 85.762 với 85.761); integration sil1419 3/3 trên DB thật (kèm case số
dư không đổi sau từ chối); payout stream 7/7; FE salary family 44/44.
` tsc -b` FE 0 lỗi; BE `tsc --noEmit` không lỗi mới.

## 2026-11-30 — fix(dispatch): 'Đổi nhà xe/BKS' per-lot — 3 nhánh còn lại của QA 30/11 (SIL-1397 DSP-06)

QA fail 30/11 02:47 (build ecb72b26, lot QA-R13-LCL-A, shipment 1762) còn 3
lỗi trên form per-lot; cả 3 đã sửa kèm pin:

- **BKS thực bị 409 «Lô hàng đã khóa chi phí» trên lô đã khóa** — POST
  `/shipments/lcl/truck` chặn nhầm BKS pair (BKS thực/BKS báo khách là danh
  tính xe «đổi được nhà vận tải/xe/tài xế/moóc», KB §4.1.9 — không phải số
  liệu tài chính). Khóa chi phí (FB-093 «giữ nguyên số liệu» — tổng phải
  thu/trả, nhóm chi phí, nhãn cảng, QuyTrinhO2C §Khóa lô) nay chặn đúng
  COST fields (giá cước, loại xe tính cước, chi phí) với nguyên văn copy mở
  khóa; BKS write đi qua, Debit Note đọc snapshot khóa nên không đổi hồ sơ
  đã phát hành. ⚠️ RULING cần owner xác nhận: xem Concerns của báo cáo
  lane — nếu owner veto, re-gate riêng `billingTruckNo` bằng một assert.
- **Type-ahead «KHÁCH TỰ VC» không ra lựa chọn** — tên nhà xe trong catalog
  mang ký tự zero-width (paste từ chat/tài liệu: ZWSP giữa các chữ, vô hình
  trên màn hình) nên MỌI query đều miss kể cả gõ đúng tên. Chuẩn hoá tìm
  kiếm (UUI combobox + SearchableSelect/MultiSelect) nay fold zero-width/
  format chars (ZWSP/ZWNJ/ZWJ/bidi/BOM) cùng case/diacritics cũ — gõ
  'KHÁCH', 'TỰ VC', 'KHÁCH TỰ VC' đều thấy.
- **Form chỉ sửa được 1/2 thành viên nhóm** — thành viên ở trang khác bị
  loại khỏi form («không chỉnh trong form này»). Thêm GET
  `/shipments/lcl/cost-group/:groupId/members` trả đủ thành viên sống của
  nhóm COST (mọi trang, kèm seeds nhà xe/BKS), form ghép vào — «2 lô đổi
  được riêng» trong MỘT form, mỗi lô lưu độc lập.

## 2026-11-30 — fix(accounting): phiếu hoàn ứng nói rõ cấn trừ không phát sinh tiền quỹ, truy được lịch sử quyết toán/đảo phiếu (SIL-1450)

PT-2611-0034 (QA UI qaops 1128): Sổ quỹ/Excel không truy được giao dịch
43.648 ₫ + bút toán đảo. Business truth là offset-only 'chi bù' (Ch.6 §6.4:
công ty còn nợ nhân viên 43.648 ₫) — thiếu dòng Sổ quỹ KHÔNG phải mất tiền
(71 dòng không đổi across 4 giai đoạn là đúng nghiệp vụ):

- **Slip + bản in/XLSX nêu rõ 'Không phát sinh tiền quỹ — cấn trừ tạm ứng'**,
  thêm diễn giải nghĩa số tiền: ai nợ ai (hình chi bù → 'công ty còn nợ nhân
  viên 43.648 ₫', nhãn 'Còn dư chưa hoàn' → nhân viên đang giữ tiền ứng),
  tiền thật đi qua Phiếu thu / Phiếu chi (dòng Sổ quỹ tại ngày thu/chi), link
  sang mục **Lịch sử quyết toán / đảo phiếu** (sự kiện ai/lý do/thời điểm +
  bút toán ghi/đảo đối ứng, tổng Nợ − Có = 0 ₫).
- **Bản in/XLSX của phiếu hết đảo chiều**: dùng chung luật
  `settlementBalanceSummary` với FE (SIL-1420) — shape cân đối số dư refund âm
  hiện 'Tiền công ty chi bù' + 'Công ty thanh toán hoàn ứng' + 'Chiều tiền:
  Công ty trả — Nhân viên nhận', không còn 'Còn dư (phải hoàn)' buộc nhân viên
  hoàn trả ngược báo cáo.
- **Sổ quỹ giữ nguyên 0 dòng ma** (đúng nghiệm thu — không bịa dòng quỹ): pin
  static-scan đường ghi phiếu hoàn ứng không ghi treasuryMovements; dòng đảo
  credit âm hiển thị hướng Nợ đúng quan hệ đối ứng.

## 2026-11-29 — fix(/accounting/ghep-bo-debit): Debit Note đợt Lần 12 · 2026-11 không xuất được — khóa lô trừ phụ phí dầu vào "Chi phí đã duyệt", hai dòng tổng preview tự mâu thuẫn (SIL-1404)

Đợt chốt "Lần 12 · 2026-11" (lô QA-E2E-1128-28265) 409 mãi: tổng khóa lô
3.998.800 ₫ lệch đợt đã chốt 4.638.000 ₫, [Lưu]/[Lưu và tải file XLSX] tắt.
Ba nguyên nhân gốc, mỗi mục một fix:

- **"Chi phí đã duyệt" phía khóa lô = 20.800 − 660.000 = −639.200** — công
  thức đọc lúc so khớp derived `bucket − phụ phí` bằng phụ phí dầu của bảng
  điều động LIVE, trong khi bucket đóng băng không chứa nó (bản khóa trước
  khi Tổng TC kịp cộng phụ phí): phí dầu bị TRỪ vào chi phí đã duyệt. Nay
  bản khóa lô chụp hai dòng riêng của chính nó (`fuelSurcharge` /
  `approvedCost`, từ `debitMergeReceivableSplit` — cộng kênh riêng, KHÔNG
  trừ phụ phí dầu) và bảng đối chiếu đọc đúng hai dòng đóng băng đó; bản
  khóa cũ (thiếu key) giữ luật unknown cũ — bucket nguyên khối dưới chi phí
  đã duyệt, phụ phí dầu đọc "—", không bao giờ ra số âm. Khóa mới (Mở khóa →
  Khóa lại, mỗi lần Khóa lô chụp lại toàn bộ số từ bảng) ra số đúng:
  3.978.000 + 660.000 + 20.800 = 4.658.800 ₫.
- **Hai dòng tổng preview lệch nhau một khoản đã tính** — dòng "Tổng trước
  thuế" đọc Σ dòng trước VAT (4.658.800) còn dòng "Tổng" đọc tổng GHI NHẬN
  (4.638.000, đã lệch chính chi phí đã duyệt 20.800). Nay "Tổng" = "Tổng
  trước thuế" + VAT ngay trên các dòng của bảng (VAT 0 → hai dòng bằng
  nhau); số ghi nhận chỉ còn ở dòng cảnh báo + cổng đối chiếu, không đội lốt
  tổng dòng.
- **Chuỗi tiền + ký hiệu VND (owner ruling 29/11)** — banner "Tổng Debit Note
  lệch…" in số trần `3998800 + VAT 0 = 3998800 ₫`; nay mọi số qua
  formatVND() ('3.998.800 ₫'), prompt đối chiếu hết '₫ ₫' đôi, ô tiền XLSX
  Debit Note là number cell định dạng '#,##0" ₫"', và 'đ' trong ô tiền bản
  kê statement đổi thành ₫ (₫ là ký hiệu VND duy nhất). Hướng dẫn sửa trong
  banner nêu rõ Mở khóa → Khóa lại chụp lại số (bản khóa cũ không tự đổi).

Test: `sil1404-debit-note-lock-split.test.ts` (snapshot formula theo số
ticket — chi phí đã duyệt 20.800 không trừ phụ phí, tổng khóa = tổng chốt =
4.658.800; hai dòng tổng nhất quán; ₫ formatVND; relock recompute) +
`DebitNotePreviewDialog.test.tsx` (footer "Tổng" = trước thuế + VAT hai
bên) · scoped accounting debit/settlement/lock + tsc.

## 2026-11-28 — fix(/shipments-debit): Tổng phải trả K2.74 rơi dòng cho lô khóa và lô cước trả thiếu chân (SIL-1238, QA bounce build 61999831)

Dải QUYẾT TOÁN sau 65cd5d70 vẫn trống '—' 716/769 lô; API `payableTotal` null
707/765 (92%) — hệ thống: 0/45 lô KHÓA có tổng dù dòng tiền nằm ngay trong
response (MATS8322408000 ops 1.600.000₫, TPOEBKK202609017 carrier
1.800.000₫…). Hai nguồn rơi dòng, mỗi mục một nguyên nhân gốc:

- **Lô khóa chỉ đọc khóa snapshot `payableTotal`** — key được đóng băng theo
  luật cũ "hai bên phải cùng known" (thiếu một bên ⇒ null) và khóa cũ thiếu
  hẳn key ⇒ 45/45 lô khóa đọc null dù cột split (Chi hãng tàu / Chi nội địa)
  vẫn live mang tiền. Nay Tổng phải trả là knowns-sum của các **dòng** chi
  phí bên trả (cước trả ĐV `trip_carrier_info` + chi hộ ops
  `ops_expense_entries`) cho **mọi** lô, không phân biệt trạng thái khóa —
  mọi ghi tiền đều qua `assertShipmentCostUnlocked` nên dòng live chính là
  dòng tại thời điểm khóa (KB §7.9 "giữ đúng tại thời điểm khóa" vẫn đúng).
  QA repro MATS8322408000: ops 1.600.000₫ → TỔNG PHẢI TRẢ 1.600.000,
  CHÊNH LỆCH 5.682.000 − 1.600.000 = 4.082.000 (suy tự động phía FE).
- **Cột cước trả rơi hết dòng khi một chân thiếu giá** — luật
  known-iff-every-trip ném toàn bộ cước trả đã biết của lô partial. Nay cộng
  theo dòng: dòng có số tiền thì cộng, dòng thiếu không được bịa giá; null
  chỉ khi KHÔNG có dòng nào known (24/10 — không bịa 0).

Luật receivable giữ nguyên (kể cả nhánh freeze của lô khóa theo SIL-814/1022).
Seam pure `composeLotPayableCosts` trong `shipment-debit-summary.service.ts`
được pin behavioral trong `shipment-debit-summary-sil1238-payable.test.ts`;
contract chú thích của `carrierCostTotal`/`payableTotal` cập nhật theo luật
dòng.

## 2026-11-28 — fix(/config/quotations): nhãn lọc lệch dòng, bảng danh mục phí tràn ở 390px, cột đều 163px, trạng thái trống lệch tâm, và từ kỹ thuật "engine"

Năm phát hiện QA trên build 0c3e10f9 (SIL-1228…SIL-1232), mỗi mục một nguyên nhân gốc:

- **Nhãn lọc lệch 30px (SIL-1228)** — trong cùng thanh lọc, `UuiSelectField` đặt
  nhãn CẠNH ô chọn (dòng nhãn của band) còn `BufferedUuiDateInput` đặt nhãn
  TRÊN ô nhập → hai kiểu đặt nhãn trong một hàng. `UuiSelectField` nay có
  `labelPlacement="stacked"`: một select trong `FilterBar` có thể opt-out khỏi
  dòng nhãn cạnh và dùng đúng giải pháp xếp nhãn của form (nhãn trên, control
  dưới). Mặc định của band KHÔNG đổi cho mọi màn khác.
- **Bảng danh mục phí tràn ở 390px (SIL-1229)** — khối bao `.quotation-fees`
  không có vùng cuộn, nên bảng 480px tràn ra ngoài viewport và cột THAO TÁC
  không tới được. Bảng nay nằm trong host cuộn ngang dùng chung `.table-scroll`.
- **Bảng chia 7 cột đều 163px (SIL-1230)** — `.tt-table` là `table-layout: fixed`
  không khai báo bề rộng cột nên mọi cột chia đều: STT chiếm 163px cho 1–2 ký
  tự, PHÂN LOẠI quấn 3 dòng. Bảng danh mục phí khai báo bề rộng theo nội dung
  (STT hẹp, PHÂN LOẠI rộng) và tiêu đề bọc dòng thay vì bị cắt giữa chữ.
- **Trạng thái trống lệch tâm (SIL-1231)** — pane rỗng chỉ cao 240px nên khối
  trạng thái neo ở đỉnh cột chi tiết. Trang giờ lấy đúng chiều cao scrollport
  và pane rỗng giãn hết hàng → khối trạng thái căn giữa cả hai chiều.
- **Từ kỹ thuật "engine" (SIL-1232)** — dòng "Độ trễ áp giá dầu" dùng từ nội
  bộ; nay đọc "hệ thống tra giá dầu kỳ (ngày vận chuyển − độ trễ)".

## 2026-11-28 — fix(QA-Astra 28/11): chín phát hiện staging — Debit Note đoán lại một luật tiền, duyệt phí không hóa đơn, chốt đợt nhóm lô phụ 0₫, và 6 sửa UI

Báo cáo QA staging 28/11 (AstraQAReport28Nov.docx, lô 1514–1526, trip 696/699).
Chín findings, mỗi mục một nguyên nhân gốc đã dí xuống code:

- **01 Debit Note ≠ đợt chốt (HIGH)** — hai bảng tiền đọc HAI luật khác nhau:
  chốt đợt cộng `Tổng thu` (cước + phụ phí dầu + Lạch Huyện + phát sinh,
  KHÔNG chi hộ) còn bản khóa/Ghép bộ Debit cộng `Tổng TC` (cước + PS thủ công
  + chi hộ, KHÔNG phụ phí dầu/Lạch Huyện) — lô 1514 lệch đúng 660.000 −
  20.800 = 639.200₫, xuất Debit Note 409 mãi mãi. Một luật duy nhất giờ:
  `debit-receivable-arming.ts` đưa `opsChargeReceivableContribution` +
  `ZONE_SURCHARGE_CODE` thành seam chung; bảng chốt
  (`accounting-debit-close.service.ts`) gộp chi hộ vào Phát sinh cus và đọc
  thêm derived-recharge với đúng scope live (fulfillment-not-null +
  standaloneDebitTripRevenue — không đếm trùng OPS-projected);
  `debitMergeTongTcUnlocked` nhận thêm `psAutoKnownTotal` +
  `zoneChargeKnownTotal`. Khóa/chốt/xuất giờ cùng một tổng; đợt ĐÃ chốt cũ
  vẫn 409 (đợt bất biến — chốt đợt mới sau khi khóa lại).
- **02 Duyệt phí không hóa đơn (HIGH)** — cổng bằng chứng SIL-1097 mâu thuẫn
  luật duyệt 22/11 (Folio ch6: "bấm được nút duyệt ngay cả khi chưa đính kèm
  đủ hình ảnh chứng từ"). Gỡ cổng ở cổng duyệt duy nhất
  (`expense-accounting-write.service.ts`), mở nút Duyệt từng dòng + hàng loạt
  trên Chi phí Ops, bỏ lọc bằng chứng trên Đối soát chi phí và
  `isConfirmableEntry`; bằng chứng vẫn HIỂN THỊ, không bao giờ chặn.
- **03 Đợt mới thiếu ở picker (MEDIUM)** — Chọn Debit trên Ghép bộ Debit không
  invalidate `DEBIT_SETTLEMENT_ROUNDS_KEY` (bảng chot-debit đã làm); picker
  giờ tự tươi và đặt sẵn đợt vừa chốt (`initialRoundId`).
- **04 Banner SHP code (MEDIUM)** — banner "đã phân xe đủ" gọi Số Bill/Booking
  trước, SHP code chỉ là fallback cuối (`lotBannerReference`).
- **05 e-POD "eligible" cạnh nút chết (LOW)** — đủ chứng từ + thiếu mốc hành
  trình thì hàng cảnh báo đỏ nêu đúng mốc còn thiếu ngay cạnh nút, không bao
  giờ in "Đủ điều kiện hoàn thành chuyến." bên cạnh nút disabled.
- **06 Quy cách đếm "bắt buộc" (LOW)** — Folio LCL-04: bỏ ghế Quy cách đóng
  gói khỏi counter (LCL 10→9, ad-hoc LCL 7→6); chip và hint "Còn thiếu" không
  còn gọi trường vẫn save-blank là thiếu.
- **07 Trùng phí "Tiếp tục lưu" rồi chặn cứng (LOW)** — hộp trùng PHÍ KHÔNG
  HÓA ĐƠN (409 `OPS_EXPENSE_TYPE_CONFLICT` hoặc probe trúng loại không hóa
  đơn) giờ là hộp CHẶN: chỉ [Kiểm tra lại], nêu cont giao nhau, không còn nút
  hứa "tách thanh toán" mà server từ chối. Phí có hóa đơn giữ nguyên question
  + confirm.
- **08 Lái xe thiếu phí lưu cont DEM/DET (MEDIUM)** — catalog
  `CONTAINER_DEMURRAGE` ("Phí lưu cont (DEM/DET)") vào picker lái xe, lớp chi
  hộ có hóa đơn, và vào bộ phí bắt buộc biên lai (SIL-769 set: nâng/hạ/lưu
  bãi/lưu cont). CR-011.2 Q4 ghi "photo-optional" cho khoản này — report 28/11
  ghi rõ "Require the driver receipt for that fee"; luật mới thắng, comment
  shared đã ghi vết.
- **09 Lô phụ 0₫ chặn Chọn Debit (HIGH)** — `insertRevMergeSnapshot` chủ đích
  ghi trace-id = 0, guard "freeze chưa giá" (SIL-814) nuốt mất dòng member
  zero của nhóm ghép → lô phụ đọc "Chưa xác định" → chốt 2 lô 400. Cả hai
  grain loop (bảng chốt + Ghép bộ Debit) miễn ngoại dòng có note nhóm ghép
  (`isRevGroupNote`): lô phụ còn trong nhóm đọc 0₫ đúng spec §4, lô RỜI nhóm
  vẫn "Chưa xác định" qua FB-145 (1).

- **Test** — BE unit 1861/1861 (tự cập nhật pin: sil1128 import pin, K2.120
  arming pin, sil769 set = 4 phí, live-scope/sil1072 import seam) · BE
  integration: qa1128-confirm-evidence-optional (đổi tên từ sil1097-…, 4/4
  trên dev DB) + debit-merge-route-regression 1/1 · BE tsc 0. FE: 769/769
  (create + expense-accounting + ops + driver) + accounting pages, merge
  export/view/tach-nhom, dispatch hook 63/63, e-POD 34/34 (thêm case finding
  05) · frontend tsc 0.

## 2026-11-28 — fix(SIL-1082): lý do hạn thanh toán gọi tên NCC/nhà xe đã xóa và hiện trước khi chốt (K2.45, retest R3)

QA R3 (comment 8974, staging 23a8fa17): cảnh báo hạn mức ĐÃ hiện (toast +
banner /trips/:id) nhưng VẪN FAIL vì (a) câu chữ chung chung "nhà xe chưa có
nhà cung cấp liên kết" — không gọi tên hồ sơ đã xóa (QA45-NT04 / NCC 54 /
KH 74), (b) dialog xác nhận hoàn thành không có cảnh báo, (c) /shipments/:id
không có lý do. K2.121 đã PASS (lô 547 tự tính 500.000₫ từ
port_zone_surcharges — giữ nguyên, tests pin sẵn).

- **Lý do gọi tên (BE)** — `carrier-payment-term.service.ts`: facts đọc thêm
  tên + tombstone của carrier và NCC liên kết. Hình QA (xóa CẢ HAI hồ sơ):
  hook xóa NCC chỉ null `customers.linked_supplier_id`, nhưng tombstone
  supplier vẫn giữ `suppliers.linked_customer_id` → lý do hồi phục TÊN qua
  back-pointer đó: «nhà cung cấp liên kết đã bị xóa ("QA45-NT04" (#54))»;
  carrier customer tự tombstoned được gọi tên thêm («hồ sơ nhà xe
  "QA45-NT04" (#74) cũng đã bị xóa»). Link còn nhưng supplier đã xóa → tên
  nguyên văn («nhà cung cấp liên kết "HATECO" (#54) không còn tồn tại»);
  hard-delete không dấu vết giữ câu #id/generic cũ. Batch read (debit-board,
  shipment workspace) cùng luật — thêm đúng 1 query, chỉ khi trang có nhà xe
  mất liên kết.
- **Lý do TRƯỚC khi chốt (FE)** — dialog xác nhận hoàn thành xe ngoài trên
  /dispatch-detail fetch `GET /trips/:id` (đã mang paymentTermWarning) khi mở
  và trích lý do vào message; hủy dialog xóa trạng thái. /shipments/:id: strip
  PHÂN XE (ShipmentExternalPlateSection) hiển thị pill lý do theo dòng từ
  trường workspace line có sẵn; line khỏe mạnh im lặng.
- **Hoàn thành KHÔNG bị chặn** — giữ luật KB §2.2.5 bước 5 + FB-018
  (ac13e8b4): liên kết đứt không được giết một chuyến; lý do hiện rõ thay vì
  chặn. Quy tắc chấm "bị chặn" (comment 8799) nhường owner chốt — QA R3 mục 6
  cũng ghi hành vi hiện tại khớp KB.
- **chot-debit pill** — đã render từ commit trước (Phương tiện cell, test pin
  AccountingDebitClosePage 600-609); QA R3 nhìn "không hiện" nhưng token
  dungnv là DISPATCHER — bảng `/accounting/chot-debit` là officeStaffOnly
  (ADMIN/MANAGER/ACCOUNTANT), cần retest bằng tài khoản văn phòng.
- **Test** — BE scoped `carrier-payment-term-warning` + `lach-huyen-zone-config`
  + `wave5-rerun-fixes` + `debit-board-rate-overrides` 34/34 · backend tsc 0.
  FE scoped DispatchDetailPlanPage (dialog trích lý do, im lặng khi null) +
  ShipmentExternalPlateSection (pill + silent) + useDispatchDetailPlan 90/90.
  frontend tsc: 2 lỗi tồn tại sẵn trên HEAD 6edd5690 từ lane khác
  (TripPodSubmission.sil1210 / combobox) — chứng lập bằng stash: không diff
  này vẫn đúng 2 lỗi đó.

## 2026-11-27 — fix(SIL-1102): báo cáo thu thấy phiếu thu theo NGÀY GIÁ TRỊ — kể cả khoản lái xe khai và phiếu ghi ngày cũ (K2.124, KB §2.4.8)

Owner firsthand 27/11 (build 23a8fa17, ĐÃ chứa fix as-of wave5): phiếu thu
`CP-1-IN-PHOI-PHIEU-OPS:1-204` 300.000₫ valueDate 10/11 trên chuyến 204
(departure 20/12, khoản lái xe khai DRIVER_SHIPMENT) → báo cáo THU
`/phoi-phieu/report?kind=THU` = 0₫ ở MỌI ngày. Hai coupling: (1)
`reportSources` chỉ đọc OPS — nguồn DRIVER không bao giờ vào báo cáo dù phiếu
thu SIL-1099 lập được trên chính nguồn đó; (2) tiền ĐÃ THU bị chặn theo cửa sổ
`departureDate` của chuyến — phiếu 10/11 trên chuyến 20/12 không thuộc cửa sổ
nào chứa 10/11.

- **Nguồn DRIVER vào phải thu (BE)** — `reportSources(kind, …)`: THU đọc thêm
  nguồn lái-xe-khai RECORDED + đã duyệt, group DRIVER_SHIPMENT (predicate
  board/phiếu lockstep; tiền đường DRIVER_ROAD vẫn loại); phải thu = số thu
  khách (`customer_charge_amount` — đúng số bút toán phiếu thu đặt vào), bucket
  PS khác; TRA giữ OPS-only (hoàn-ứng flow nguyên vẹn).
- **Tiền theo ĐỐI TƯỢNG + ngày giá trị (BE)** — cash ĐÃ THU/TRẢ gom theo party
  từ `reportCashRowsAsOf` (as-of ngày chốt, luật đảo expense reads: allocation
  đếm khi valueDate ≤ chốt & voucher RECORDED, hoặc REVERSED với đảo SAU chốt);
  scope kế toán vẫn chặn (SELF/UNASSIGNED không leak), cửa sổ departure không
  chặn tiền — phiếu ngày giá trị 10/11 hiện ở mọi chốt từ 10/11. Cash-only
  party tự tạo dòng (phải 0 + đã thu X; con lại âm = over-pay annotation sẵn
  có của FE). Party-lots drill-down + expense-accounting asOfDate giữ luật
  as-of wave5 (không đụng).
- **Test** — integration `sil1102-thu-report-driver-asof.test.ts` 3/3
  (RED trước sửa: báo cáo 0 dòng ở mọi chốt — đúng triệu chứng owner; pin:
  chốt 10/11 thấy 300.000, cửa sổ 20/12 phải-thu/đã-thu/còn-lại = 300.000/
  300.000/0, đảo 26/11 giữ chốt 15/11 và xóa chốt 30/11) + testplan
  `2026-11-27-r43a-sil1102-thu-report-value-date.md`.

Gates: BE integration sil1102-thu-report-driver-asof — 3/3 pass, 0 fail; BE
integration phoi-phieu family (card170/phoi-phieu-party-lots/own-fleet/
tien-duong-separation/unattached-trips-window/sil1099/sil1102-as-of/historical-
reporting-as-of) — 45/45 pass, 0 fail; FE vitest PhoiPhieuControlPage.report-
section/.reports + PartyMonthlyProductionSummary + PhoiPhieuDialogs +
AccountingWorkInbox — 62/62 pass, 0 fail; npx tsc --noEmit (backend) = 0 errors.

## 2026-11-27 — fix(SIL-1061): hoàn cược từng phần ghi được ĐỢT 2 — mã giao dịch kho quỹ xoay theo từng đợt (-2/-3) (K2.118, K2.150)

Owner firsthand 07:31Z 27/11 (build 23a8fa17): tick 500.000₫ trên cược
2.000.000₫ → 200; tick tiếp phần còn lại 1.500.000₫ → 409 'Mã giao dịch thực tế
đã được ghi nhận trên tài khoản này' — mã movement `HOAN-CUOC-{id}-{bill}` cố
định theo DÒNG, trong khi khóa uniqueness kho quỹ là account + direction +
physicalReference nên đợt 2 đâm trùng đợt 1; deposit kẹt bán-đã-hoàn.

- **Mã xoay theo đợt (BE)** — `deposit-refund-tracker.service.ts`: helper thuần
  `depositRefundPhysicalReference(row, installment)` — đợt 1 giữ mã gốc
  (R1–R3 regression nguyên vẹn), đợt n ≥ 2 xoay `{base}-{n}` (cùng luật xoay
  -R2/-R3 của phoi-phieu, a6cdb613); `markDepositRefunded` đếm movement POSTED
  của đúng dòng cược (prefix `HOAN-CUOC-{id}-`, khớp base hoặc hậu tố `-số`)
  ngay trong tx đang khóa dòng FOR UPDATE → count-then-post không race; mỗi đợt
  một movement đúng số tiền đợt đó, ledger ADJUSTMENT credit-only
  `DEPOSIT_TRACKER:{id}` giữ nguyên (§3).
- **PATCH /dates (API 2)** — kiểm firsthand local HEAD + staging ce561f5f: PATCH
  có 404 NGHIỆP VỤ 'Không tìm thấy dòng theo dõi hoàn cược.' (route sống, 2
  trường recoveredAmount/refundReceivedDate hoạt động từ 070fdbb0); 404 catch-all
  'Không tìm thấy API' KHÔNG tái hiện trên 2 môi trường — không có lỗi route tại
  HEAD; contract được pin thêm test (giảm số đã hoàn sau movement → 400).
- **Test** — integration `deposit-refund-installments.test.ts` (RED→GREEN: trước
  sửa đợt 2 chết đúng 409 owner) + unit pin mã xoay -2/-3 trong
  `deposit-refund-partial.test.ts`; testplan
  `2026-11-27-r43a-sil1061-r4-installments-patch-dates.md`.

Gates: BE npx tsx --test deposit-refund-installments (integration) — 2/2 pass,
0 fail; BE npx tsx --test deposit-refund-partial/deposit-intake-laws/deposit-bill-suggestions —
42/42 pass, 0 fail; FE vitest DepositRefundTrackerPage(.test/.helpers/.alerts/.styles)
+ accountingCommandRetry — 70/70 pass, 0 fail; npx tsc --noEmit backend 0 error;
npx tsc -b frontend 0 error. Live HTTP probe (backend cục bộ HEAD, rung 2):
201 → 500k 200 → PATCH dates 200 → PATCH giảm 400 → 1.5tr 200 (flip ĐÃ) → đợt 3
409; DB in đúng 2 movement `HOAN-CUOC-112-QA-R43A-LIVE-1061B` (500.000) +
`…-2` (1.500.000); fixture QA-R43A dọn sạch.

## 2026-11-27 — fix(SIL-1164): chân trang Chi tiết lô — chú thích lô khóa kế toán theo đúng chữ KB Ch.10 §10.2.1 (DoD-02, HOT-02)

Owner (build 2881141d, vai tiepvv + admin): nút [Sửa lô hàng] tắt ĐÚNG nhưng
chú thích hiển thị là "Lô hàng đã khóa kế toán — không thể sửa thông tin lô."
(gạch ngang thay chấm phẩy, thừa đuôi "thông tin lô") — lệch chữ KB: "lô đã
khóa kế toán thì [Sửa lô hàng] tắt kèm chú thích 'Lô hàng đã khóa kế toán;
không thể sửa.'".

- **FE copy** — `ShipmentViewActions.tsx`: visible caption
  `.csc-actions__lock-reason` đổi đúng chuỗi KB "Lô hàng đã khóa kế toán;
  không thể sửa." Chỉ đổi copy; logic disabled (editLocked/deleteLocked),
  aria-label "Sửa lô hàng — lô đã khóa kế toán" và các chuỗi lỗi edit-form
  khác (prefill "…không thể sửa thông tin…") giữ nguyên — không mâu thuẫn KB,
  chỉ phần chú thích hiển thị là acceptance. Pin test copy cập nhật theo
  (`ShipmentCreateWorkspace.sil789-lock-reason.test.tsx`, LOT_REASON).

Gates: FE scoped vitest 7/7 (ShipmentCreateWorkspace.sil789-lock-reason
2/2 + ShipmentViewActions.sil688-delete 5/5); `pnpm exec tsc --noEmit`
(frontend) = 0 errors.

## 2026-11-27 — fix(SIL-1162): /accounting/phoi-phieu — 4 cột Ghi chú 66px→160px, body wrap trọn vẹn (không cắt ngang ký tự)

Owner đo ở 1440px (build 221b9c0d): cột GHI CHÚ và GHI CHÚ CHI PHÍ OPS chỉ
~66px rộng trong khi nội dung cần 83px (`QA-RB-1017-PP 26/11 18:15` bị cắt
ngang) và cảnh báo đỏ "Phơi chưa được nhận (Quá hạn 57 ngày)" dồn 5 dòng.
Nguyên nhân: sàn `--ppc-w-ghichu: 66px` của thang chốt SIL-988 + luật ô body
`overflow-wrap: normal` rút break khẩn cấp → token dài hơn ô bị clip thay vì
wrap.

- **Thang chốt re-base (FE)** — 4 sàn Ghi chú (Ghi chú / vận tải / chi phí
  OPS / lái xe — chung một col class, một luật) 66→160px (dải 160–200px của
  ticket; token rộng nhất đo được 83px nằm trọn một dòng); `--ppc-fixed-sum`
  1142→1518; 10 share % re-base theo base mới (vẫn 2dp, tổng khai báo
  99.95% < 100%). Các cột khác giữ NGUYÊN sàn px — không cột nào đổi layout,
  mọi cột render đúng sàn của mình (khi tràn, bảng cuộn theo `--ppc-min`).
- **Wrap wins trên body (directive 25/11)** — ô `.ppc-board td.ppc-col--ghichu`
  giữ `white-space: normal` + `word-break: keep-all`, đổi
  `overflow-wrap: normal`→`anywhere`: wrap tại dấu cách là luật chính, anywhere
  chỉ là lưới khẩn để token rộng hơn cả ô wrap thay vì clip — không truncate,
  không cắt ký tự. Không đụng logic cột/ẩn hiện (SIL-1043/1085/1110 nguyên vẹn).
- **Đánh đổi đã công bố** — tổng sàn đủ đọc (mặc định 12 cột = 1358px) vượt
  canvas 1440 sidebar-open (≈1129px): bảng đi sàn cuộn ngang của wrapper
  (hint "Vuốt ngang" sẵn có) — kết quả wrap-compliant duy nhất khi 10 sàn còn
  lại đã khóa và sạch; canvas rộng hơn (sidebar đóng/1920) không cuộn.

Gates: FE scoped vitest 142/142 (11 file: PhoiPhieuControlPage.styles
27/27 gồm pin mới cho luật wrap; .test, .selection, .sil783, .sil807,
.sil1085, .phoi-warning, .report-section, .reports, PhoiPhieuDialogs,
PhoiPhieuTienDuongDialog cùng xanh); `pnpm exec tsc --noEmit` (frontend)
= 0 errors.

## 2026-11-27 — fix(SIL-1092): bản kê nhà xe phải trả (TRA) đọc tiền bảng điều động Tổng 1 — kênh thu đóng băng không đối chiếu được đợt trả

Live-verify trên staging (đợt TRA thật lần 1 · 2026-11, lô Long Minh nhà xe
Xe công ty, 110.000 ₫) bung lỗi luật tiền của đợt TRA: preview cộng dòng
**thu** đóng băng (`buildFrozenShipmentDebitLines` → `documentVatTotals`)
rồi đối chiếu với `round.amount` — nhưng [Chọn Debit] chiều TRA chốt theo
ladder **trả** của bảng điều động (Σ Tổng 1 = cước trả ĐV + lạch huyền ĐV +
phát sinh ĐV, merge override). Hai kênh chỉ trùng khi cước thu == tổng trả,
nên đợt TRA với data thật luôn 409 "Tổng Debit Note lệch với đợt chốt"
(snapshot 0 ₫ vs chốt 110.000 ₫) — CONCERN r34 "chưa verify live vì staging
0 đợt TRA" đúng là che khuất bug này.

- **TRA preview đọc cùng ladder lúc chốt (BE)** — `getDebitNoteRoundPreview`:
  chiều TRA đọc lại `getAccountingDebitBoard` với đúng `dateFrom/dateTo` của
  đợt, lấy `tra.tong1` từng lô làm `net`; totals = Σ net + `vatForAmount`
  theo `round.vatRate`; `assertRoundIssuanceTotals` giữ nguyên làm cổng tiền
  (bảng đổi tiền sau khi chốt → 409 nêu rõ chiều TRA cần xem lại đợt, hint
  mới dạng tham số optional — message THU giữ nguyên text cho unit pin).
  Dòng THU không đổi: vẫn dòng thu đóng băng, preview ≡ [Lưu] phát hành.
  Lô TRA không còn chạy builder dòng thu — lô chỉ có tiền trả không còn vấp
  guard unpriced-freight của kênh thu.
- **Test** — `debit-round-payable-ledger.test.ts`: lô TRA seed cước trả ĐV
  qua chuyến (600k xe nhà + 400k thuê ngoài = 1.000.000 Tổng 1) khớp
  round.amount; pins source-scan cập nhật theo call shape mới
  (`debit-note-round-vat`, `debit-note-money-law`).

Gates: BE scoped 47/47 unit (merge-note, live-bks, round-attach/vat,
money-law) + payable-ledger integration 2/2 (real DB); FE scoped 61/61
(DebitNotePreviewDialog, DebitMergeGrid, DebitMergePage.export); `tsc -b`
FE 0; BE `tsc --noEmit` — files của fix 0 lỗi (1 lỗi còn lại thuộc WIP
khác đang mở trên tree, không thuộc phạm vi fix).

## 2026-11-27 — fix(SIL-1059 r3): /ops/orders — hộp vàng trùng phí mở TRƯỚC khi lưu (probe trùng đọc cùng luật 409), không chạm luật ghi

Mở lại sau PASS r2 (build d1691f07, fix 3c6544f4): hộp vàng chỉ mở SAU khi
bấm [Lưu] trúng 409 — QA 8574 (lô QBDP-2511-01, tab PHÍ KHÔNG HÓA ĐƠN, "Đảo
vỏ" 1.000 ₫ trên QBDP2511004+QBDP2511010, đã có Nguyễn Huy Hoàng nhập trước)
đã điền phí + tiền rồi CHỜ: hộp không mở, [Lưu] vẫn bật, chỉ dòng inline và
409 của server xuất hiện. AC đòi hỏi hộp mở trước khi lưu.

- **Probe trùng chỉ đọc (BE)** — `GET /api/ops/expenses/duplicate-check`
  (guard EXPENSE_DECLARERS + assertCusLotVisible, nhận `shipmentId` +
  `expenseTypeCodes` CSV tối đa 20 + `containerIds` CSV) chạy ĐÚNG hàm
  `findLiveDuplicateOpsExpenses` của cổng ghi: cùng loại phí + cùng phạm vi
  giao tập cont (chung lô = tập rỗng, không giao gì — đúng luật POST). Không
  ghi, không cờ bypass — 409 của POST vẫn là luật cuối cùng.
- **FE hỏi trước khi lưu** — khi dòng chi đã chọn loại phí, hộp thoại probe
  (một call cho mọi loại phí trong nháp, query key gộp codes+ids đã sort) và
  mở CÙNG hộp vàng "CHI PHÍ CÙNG LOẠI ĐÃ ĐƯỢC NHẬP TRƯỚC ĐÓ" nêu tên loại
  phí đầu tiên; [Lưu] bị khóa kèm lý do cạnh nút cho tới khi trả lời:
  [Kiểm tra lại] đóng hộp + gọi lại probe; [Tiếp tục lưu] gửi cả lô với
  `duplicateConfirmed: true` — nhóm có hóa đơn ghi đè được, nhóm KHÔNG hóa
  đơn vẫn bị chặn cứng 409 như cũ (rơi thành dòng inline, hộp không mở lại).
  Đổi loại phí/phạm vi cont hỏi lại; sửa ô khác (tiền, ghi chú) giữ nguyên
  câu hỏi đang mở. Probe lỗi = không cảnh báo, như cont-claimants.

BE scoped: `ops-expense-declare-roles` 2/2 (thêm guard duplicate-check);
`tsc --noEmit` 0 error. FE scoped vitest 5 file modal (sil1059 +13 gồm 5 test
r3, containers, receipt-photo, sil1105, catalog-recovery) 56/56; `tsc -b`
0 error.

## 2026-11-26 — fix(SIL-1094): Debit Note mang chú thích "Ghép xe cùng Bill [Số Bill Lô 1]" + lưới Ghép bộ Debit ghi "Ghép cước cùng Bill" (KB §3.6.5 K3.87, §6.3 K6.32)

QA (build d568cbae, staging, /accounting/ghep-bo-debit): lô ghép R39B1-LCL01
— cột THÔNG SỐ ghi "Lẻ · Trả: CONT20.LIGHT / Ghép cùng Bill R39B1-LCL02"
(thiếu chữ "cước"); bảng xem trước Xuất Debit Note chỉ có 4 cột, không có
chú thích ghép ở đâu cả (xem trước lẫn file XLSX); "Ghép xe cùng Bill" 0
lần trong bundle frontend.

- **Cột GHI CHÚ trên Debit Note (THU)** — dòng lô ghép (thành viên nhóm rev,
  order > 1) mang chú thích "Ghép xe cùng Bill [Số Bill Lô 1]" (ref Lô 1 =
  Bill → booking → mã lô, đọc từ rev group LIVE — luật card 161026232439).
  Cột GHI CHÚ nằm trước cột Tiền trên bảng xem trước Xuất Debit Note và file
  XLSX [Lưu và tải file XLSX]; lô không ghép để trống (absence is not data).
  Chiều TRA (bản kê nhà xe) giữ nguyên — đó không phải Debit Note gửi khách.
- **Dòng phát hành mang note vào renderData** — buildFrozenShipmentDebitLines
  dập `renderData.note` (cùng live-lot law với BKS/loại xe): [Lưu] phát hành
  (1 lô + gộp kỳ) và preview cùng một luật — GHI CHÚ của mẫu giấy báo nợ
  (biến `note`) in đúng chú thích; re-stamp live giữ nguyên note (chỉ
  plate/vehicleType bị override). Một luật duy nhất ở
  rev-group-merge-note.service (nháp theo chuyến, dòng đóng băng, preview
  đều dùng chung).
- **Lưới Ghép bộ Debit (Chứng từ)** — ô THÔNG SỐ của lô ghép ghi đúng câu
  KB "Ghép cước cùng Bill [Số Bill Lô 1]" (bỏ chữ "thiếu 'cước'").

BE scoped: `rev-group-merge-note + debit-note-money-law +
debit-note-unpriced-freight-guard + lcl-gop-hang-money-wiring +
debit-note-round-vat` 54/54; `tsc --noEmit` 0 error. FE scoped vitest
`DebitNotePreviewDialog + DebitMergePage.export + DebitMergeGrid` 61/61;
`tsc --noEmit` 0 error.

## 2026-11-26 — fix(SIL-1093): Debit Note in BKS thực khi CUS để trống BKS báo khách (KB §3.6.5 K3.87, §9.5 K9.14, §8.1.3 K8.16)

QA (build d568cbae, staging): 930 lô có BKS thực đã gán nhưng BKS báo khách
trống → Debit Note (xem trước + file XLSX) in "—" ở cột BKS thay vì BKS thực
(VD lô 1265 W4A-K313-01 — thực 99H-999.99; lô 1264 W4A-LCL-07 — thực
15E-018.83). Màn Kiểm soát lô hàng biết "Thực: …" nhưng Debit Note không
dùng — cơ chế thay thế billing→BKS thực không tồn tại cho các lô này (luật
GAP-3 cũ chỉ cho non-LCL in BKS báo khách hoặc để trống).

- **Luật BKS báo khách = billing ?? BKS thực ?? trống (mọi cargoMode)** —
  `effectiveBillingPlate` (shared) bỏ điều kiện LCL-only: CUS để trống ⇒ in
  BKS thực do Điều vận gán để báo khách; có nhập ⇒ lấy của CUS; cả hai
  không có ⇒ để trống (K6.32 — không đoán biển số). Áp đồng bộ mọi nơi in
  BKS báo khách: dòng đóng băng (snapshot khóa lô → file XLSX/PDF), nháp
  giấy báo nợ theo chuyến (non-LCL giữ chuỗi cũ "biển xe chạy chuyến" làm
  bước chót), re-stamp live khi xuất lại. Dòng legacy không renderData
  (issued trước FB-094) giữ luật cũ — không áp retroactive (ruling Review
  M2). Lõi luật + preview wire nằm trong commit d1691f07 (lane SIL-1092/1089
  sweep).
- **Preview đợt chốt** — cột BKS BÁO KHÁCH của bảng xem trước Xuất Debit
  Note đi qua luật trên; item mang `actualTruckNo` (đối chiếu cột "Thực:" của
  Kiểm soát lô hàng) + `vehicleType` theo luật chiều THU/TRA của SIL-1092.
- **Guard repin** — hai guard GAP-3 cũ (non-LCL blank ⇒ trống) repin theo
  luật mới; guard SIL-172 R2/R3/R4/R5 (xóa/đổi BKS ảo, dòng legacy) và các
  guard tiền (SIL-855/SIL-693) giữ nguyên.

BE scoped: `lcl-gop-hang-split-law + debit-note-live-bks +
lcl-gop-hang-money-wiring` 42/42; `debit-note-round-vat +
debit-note-round-attach + debit-note-money-law` 31/31; `tsc --noEmit` 0
error. FE scoped vitest DebitNotePreviewDialog 9/9.

## 2026-11-26 — fix(SIL-1084): chot-debit K2.23 — sửa Cước thu lệch giá engine/hợp đồng phải ghi lý do + bảng hiện giá hợp đồng đối chiếu

QA (build d568cbae, staging, Kế toán hoapt, lô R3K-J3 AUTO 3.952.000 ₫): sửa
ô Cước thu thành 4.100.000 ₫ + Lưu → toast thành công, KHÔNG hỏi lý do; bảng
không hiện giá hợp đồng để đối chiếu; audit `DEBIT_RATE_OVERRIDE_SET` không
có trường lý do (lô R3K-J1 MANUAL chưa có giá cũng không được hỏi).

- **Hộp lý do bắt buộc (FE)** — sửa ô Cước thu LỆCH giá tự tính/hợp đồng →
  hộp "Nhập lý do" (prompt nhà `useReasonPrompt`) nêu cả hai số trước khi
  lưu; Lưu mở sau khi gõ lý do có nội dung, Hủy không gửi gì. Lô chưa có giá
  tự tính (R3K-J1) thì mọi số gõ tay cũng được hỏi; nhập ĐÚNG giá tự tính
  thì không hỏi, không gửi. Manual override GIỮ quyền thắng — chỉ thêm lý
  do + đối chiếu; công thức J = I × (1 + % chia sẻ) của SIL-1074 không đụng.
- **Giá hợp đồng cạnh ô nhập (BE + FE)** — wire bảng thêm `cuocThuAuto`
  (giá ô Cước thu TRƯỚC override — kênh tự động) + `cuocThuAutoFormula`
  (nhãn công thức từ freight snapshot, nếu có); dòng mờ "HĐ: 3.952.000 ₫"
  dưới ô nhập, công thức lên tooltip. Optional trên wire — deploy cuộn an
  toàn; wire cũ giữ nguyên đường lưu SIL-805.
- **Audit lý do (BE)** — `rateOverrideSchema` nhận `reason` (trim 1–500,
  optional); service ghi `reason` verbatim vào payload
  `DEBIT_RATE_OVERRIDE_SET` bên cạnh before/after. Không đổi khóa
  Idempotency-Key (cùng rates = cùng kết quả = luật replay).

BE scoped: `npx tsx --test src/tests/unit/sil1084-debit-rate-reason.test.ts`
8/8 (schema + source pins); `tsc --noEmit` 0 error. FE scoped vitest 20/20
(sil1084 mới 6 case + sil805/sil1075/sil814 giữ nguyên); full
`src/pages/accounting` + `tsc --noEmit` — xem commit body.

## 2026-11-26 — fix(SIL-1059): /ops/orders — hộp vàng trùng phí mở cho cả bounce cứng phí không hóa đơn (OPS_EXPENSE_TYPE_CONFLICT)

QA re-run (build d568cbae, lô QBDP-2511-01, tab PHÍ KHÔNG HÓA ĐƠN, phí "Đảo
vỏ" 1.000 ₫ trên 2 cont QBDP2511004+QBDP2511010 — đã có Nguyễn Huy Hoàng nhập
trước): hộp vàng "CHI PHÍ CÙNG LOẠI ĐÃ ĐƯỢC NHẬP TRƯỚC ĐÓ" không mở, [Lưu]
vẫn bật. Gốc: Ticket 18/11 Task 4.1 tách 2 họ — bounce cứng của phí KHÔNG hóa
đơn trả 409 mã `OPS_EXPENSE_TYPE_CONFLICT`, trong khi FE chỉ nhận mã
`OPS_EXPENSE_DUPLICATE` của họ hóa đơn → lỗi rớt xuống dòng inline thường.

Nay: FE nhận CẢ 2 mã — cùng hộp vàng nêu tên loại phí đầu tiên (KB §5.7.2),
2 nút [Kiểm tra lại]/[Tiếp tục lưu], khóa [Lưu] khi hộp mở. Luật BE GIỮ
NGUYÊN (KB §5.4.2 chặn cứng): [Tiếp tục lưu] gửi lại kèm duplicateConfirmed,
hộp cứng từ chối lần hai thì lỗi nói rõ "…phí không hóa đơn không cho phép
lưu trùng trên cùng phạm vi." hiện inline, hộp KHÔNG mở lại (chống vòng lặp).
Họ phí có hóa đơn giữ nguyên warn-then-confirm.

FE scoped vitest 39/39 (sil1059 + containers); `tsc --noEmit` 0 error.

## 2026-11-26 — fix(SIL-1073): Lớp 2 bộ hồ sơ chứng từ gốc lên mạng — Còn thiếu · Đang bổ sung · Đã đủ + Người nhận/Ngày nhận thực tế + màn "Nợ chứng từ" (K3.104)

QA (build b9ab12e1): trạng thái chứng từ thiếu 2/3 lớp — Lớp 1 e-POD đã sửa ở
`4542a7c8` ("Đã lưu"/"Chưa đọc được"); Lớp 2 (bộ hồ sơ gốc của lô) không tồn
tên: API document-custody 404/403, không màn "Nợ chứng từ", không chỗ nào ghi
Người nhận / Ngày nhận thực tế. Đợt này dựng Lớp 2 theo KB Ch3 §3.5.4:

- **Trạng thái Lớp 2** — bảng `shipment_document_set_facts` (append-only,
  latest-wins như custody facts; migration `20261126150000` + journal idx 178,
  đã chạy trên DB dev). Lô không có fact nào = **Còn thiếu** (mặc định KB —
  thiếu bản ghi CHÍNH là nợ). **"Đã đủ" chỉ ghi được khi có đủ Người nhận +
  Ngày nhận thực tế** — server 400 với đúng lý do KB, FE card mirror cùng câu.
  Ghi: ADMIN/MANAGER/CUS (bộ ba sửa lô), lô khóa kế toán chặn (409),
  optimistic version, idempotency envelope như custody, audit diff từng
  trường (`documentSet.*`) cho luật sửa hộ nhóm.
- **Hiển thị** — chi tiết lô `/shipments/:id` có card "Bộ hồ sơ chứng từ gốc"
  (chip 3 trạng thái + Người nhận + Ngày nhận thực tế + danh mục tài liệu
  thiếu + form ghi cho bộ ba ghi); ngăn trượt `/shipments` có ô "Hồ sơ gốc"
  cạnh ô Lớp 1 "Phơi phiếu" (hai lớp không bao giờ gộp).
- **Màn "Nợ chứng từ"** `/shipments/document-debt` (nav: Vận hành của
  ADMIN/MANAGER/ACCOUNTANT, "Nghiệp vụ Chứng từ" của CUS) — mỗi dòng một lô
  chưa "Đã đủ", nêu TÊN tài liệu thiếu (KB: không đồng nhất hóa đơn/biên
  lai/thuế), kèm Người nhận/Ngày nhận đã ghi; lô ngoài phạm vi của CUS tự
  khuất qua `cus-visibility.service`. Không ghi danh mục vẫn hiện dòng với
  "Chưa ghi nhận danh mục" — không bịa tên.

BE scoped: `npx tsx --test src/tests/unit/sil1073-document-set.test.ts` 11/11;
`tsc --noEmit` 0 error; migration áp DB dev — 9 cột khớp schema, index
`shipment_document_set_facts_shipment_idx` có mặt. FE scoped vitest 37/37
(card + Nợ chứng từ + drawer + parity vocab) + 36/36 (prefill/clerk fixtures),
nav-sweep 7/7 role; `tsc --noEmit` 0 error. Ghi chú: 4 test
TC-CUS-FACTORY-SEARCH của ClerkShipmentCreatePage fail trên main — trả lời
đúng luật mới của SIL-1080 (dialog "Giữ nguyên/Đổi khách hàng"), lane SIL-1080
sửa pin; không thuộc ticket này.

## 2026-11-26 — fix(SIL-1082): phí Lạch Huyện tự tính theo cấu hình cảng (K2.121) + hoàn thành chuyến khi xoá NCC nói rõ hạn thanh toán (K2.45)

QA wave-5 re-run (26/11), 2 defect trong 1 ticket:

- **K2.121 — phí Lạch Huyện KHÔNG BAO GIỜ tự tính.** Cả hai bảng ("Kiểm soát
  lô hàng" `/accounting/chot-debit` và "Ghép bộ Debit" `/accounting/ghep-bo-debit`)
  chỉ đọc `ops_expense_entries` (ZONE_SURCHARGE — phí nâng/hạ khai tay) và bỏ
  qua `port_zone_surcharges` (giá 500.000₫/đầu ở cảng Hateco), nên ô Lạch Huyện
  trống trên mọi lô: lô 547 hạ Hateco (1 đầu) và các dòng Sep 58 / Oct 154 /
  Nov 213 không có một giá trị tự tính nào. Nay `resolveLotPortZoneConfigBatch`
  đọc cấu hình theo lô (2 query) và đếm MỖI đầu nâng/hạ theo container (nâng ở
  cảng lấy + hạ ở cảng trả) → ô Lạch Huyện tự nhảy đúng số đầu × mức phí.
  Bản ghi Ops (tiền thu khách) vẫn thắng, lô không có cấu hình vẫn để trống
  ('—', không bịa 0₫). Ô trả-ĐV đi kèm vì phí nâng/hạ là chi phí chuyển tiếp:
  chỉ điền một vế thì Lợi nhuận lệch 500.000₫ mỗi lô có nâng/hạ.
- **K2.45 — hoàn thành chuyến sau khi xoá "Nhà cung cấp liên kết" không hiện
  lý do nào.** Xoá bản ghi nhà cung cấp làm `customers.linked_supplier_id`
  thành NULL → hạn thanh toán của khoản phải trả nhà xe mất âm thầm và UI
  im lặng. Nay lý do có tên đi kèm response (`paymentTermWarning`: "Chưa xác
  định hạn thanh toán: …") và mọi màn hình hoàn thành của điều vận/CUS hiện
  ra. Bản thân việc hoàn thành VẪN thành công — FB-018 (`ac13e8b4`) đã chốt
  liên kết đứt không được giết một chuyến, nên nay chỉ LỜI LÀ hiện ra, không
  chặn.

BE scoped: `npx tsx --test src/tests/unit/carrier-payment-term-warning.test.ts
src/tests/unit/lach-huyen-zone-config.test.ts` 10/10; unit suite 1639/1639;
`npx tsc --noEmit` 0 error. FE scoped vitest 63/63
(`useDispatchDetailPlan`), `npx tsc --noEmit` không có lỗi mới (lỗi còn lại của
main là lane khác).

## 2026-11-26 — fix(SIL-1083): Quỹ cá nhân đọc CHÍNH số dư tất toán — 'Số dư quỹ' bỏ công thức riêng, khớp 'Còn phải hoàn ứng' (K2.160)

QA wave-5 re-run (26/11, build b9ab12e1 — bằng chứng comment 8496 trên SIL-1056):
Báo cáo đối soát tự mâu thuẫn trong 1 response (Vũ Đình Cường `remaining`
23.210.000 bên cạnh `remainingSigned` 0), /advance-balances bỏ hẳn Cường khỏi
danh sách, Sổ quỹ vẫn hiện 'Tạm ứng OPS còn tồn 23.210.000 ₫' → ba nguồn số dư,
ba đáp án cho một người. Luật ở BE đã hợp nhất từ `c6bdc486` (17:29, SAU khung
QA đo 16:53–17:40 trên build cũ); đối soát còn MỘT mặt tự tính riêng nên vẫn
lệch: bảng "Quỹ cá nhân từng nhân sự" (/accounting/hoan-ung) tự ra 'Số dư quỹ'
= ĐÃ ỨNG − ĐNTT ở FE, BỎ QUA "đã tất toán qua phiếu" → Vũ Đình Cường hiện
+23.210.000 "cá nhân còn giữ tiền" trong khi thẻ Báo cáo hoàn ứng và cửa sổ lập
phiếu đọc 0.

- **FE** `CostReconciliationPage.tsx` — cột 'Số dư quỹ' + 'Cảnh báo' đọc
  `remainingSigned` (số dư tất toán CÓ DẤU của backend) thay vì tự tính
  `advancedRecorded − dntt`; dòng giải thích ghi đúng luật (đã ứng − ĐNTT − đã
  tất toán qua phiếu) và nói rõ đây là cùng số với thẻ Báo cáo hoàn ứng + cửa
  sổ lập phiếu. Một người, một số, một chiều dấu.
- **BE + FE** `ops-reconciliation-report.service.ts` /
  `opsReconciliationReportClient.ts` — doc của `remaining` / `remainingSigned` /
  `outstandingSigned` viết lại theo luật ĐANG CHẠY (doc cũ còn mô tả công thức
  đã bị thay — chính là nơi mặt đối soát trôi sang luật thứ hai).
- **BE** `sil1083-advance-balance-consistency.test.ts` (mới) — pin chéo 4 mặt
  đọc cùng một số: Báo cáo đối soát ≡ /advance-balances ≡ /advance-balances
  (?includeAll=true) ≡ Sổ quỹ 'Tạm ứng OPS còn tồn', đúng hình dữ liệu QA (đã
  ứng 25.000.000 − ĐNTT 1.790.000 − tất toán 23.210.000 → 0) + hình chi bù âm.

BE scoped: `npx tsx --test src/tests/sil1083-advance-balance-consistency.test.ts
src/tests/reconciliation-report-remaining.test.ts src/tests/sil911-advance-held-parity.test.ts`
14/14; unit suite 1630/1630. FE scoped vitest 33/33 (`CostReconciliationPage` +
`OpsReconciliationReportPage`), `npx tsc --noEmit` 0 error, eslint sạch.

## 2026-11-26 — fix(SIL-1056): /advances QA bounce — 1 công thức số dư trên mọi mặt (Ví Ops + /advance-balances + Báo cáo), drill-down K2.117, khoá dấu phiếu chi bù

QA CR-011.1 bounce (build 5c2a7a03): 4 nhóm lỗi gốc đã xong, còn 4 điểm —
công thức số dư chưa hợp nhất tới /advance-balances và Ví Ops, response Báo cáo
tự mâu thuẫn (`remaining` 23.210.000 bên cạnh `remainingSigned` 0), ô 'Còn phải
hoàn ứng' không mở được danh sách giao dịch (KB K2.117), và phiếu chi bù nhập
số dương quay dấu thành phiếu nhân viên hoàn lại (bảng refetch −246.000 khi
server truth 0).

- **BE** `advance-shared.service.ts` (`getOutstandingAdvanceBalances`) — luật
  held mở rộng trừ thêm **ĐÃ TẤT TOÁN QUA PHIẾU** (`advance_settlements.
  refund_amount` RECORDED, đúng dấu: phiếu hoàn lại dương trừ, phiếu chi bù âm
  cộng lại). /advance-balances (Tồn tạm ứng), Ví Ops ('theo kế toán' + cờ
  khớp), Sổ quỹ 'Tạm ứng OPS còn tồn' và `remaining` của Báo cáo đọc cùng một
  authority settlement như `remainingSigned` → `remaining == max(0,
  remainingSigned)` luôn đúng theo cấu trúc (shape wave-5 không còn khả năng
  xuất hiện).
- **BE** drill-down `GET /api/expense-accounting/reconciliation-report/
  drill-down` — danh sách giao dịch tạo nên số của MỘT nhân viên: unscoped =
  Đã ứng − ĐNTT − Đã nộp lại − Đã tất toán (canonical, whole-book); scoped đợt
  = phân bổ − ĐNTT đợt. Footer đọc `signedBalance` từ authority để khớp 100%
  số trên bảng.
- **FE** Báo cáo hoàn ứng: ô 'Còn phải hoàn ứng' thành nút mở dialog drill-down
  (nhóm giao dịch + dòng khớp/chưa khớp); nút thu hồi ẩn khi dòng đã tất toán
  (`remainingSigned == 0`) — đủ số dư → 0đ + tự ẩn nút.
- **FE** dialog Lập phiếu hoàn ứng: phiếu KHÔNG gắn tạm ứng/khoản chi bị KHOÁ
  DẤU theo số dư canonical — ô nhập magnitude, nhãn ('Tiền hoàn lại' /
  'Tiền công ty chi bù') mang hướng, payload mang dấu; số dương gõ nhầm dưới
  nhãn chi bù không thể quay dấu phiếu nữa (phiếu gắn item giữ trường có dấu
  FB-100).

BE scoped: `npx tsx --test src/tests/reconciliation-report-remaining.test.ts`
4/4, `src/tests/sil911-advance-held-parity.test.ts` 5/5, unit suite 1605/1605;
`npx tsc --noEmit` 0 error. FE scoped vitest 24+37 test pass, `npx tsc
--noEmit` 0 error, eslint sạch.

## 2026-11-26 — fix(SIL-1061): hai mặt tiền của hoàn cược đọc cùng luật "còn lại" — cảnh báo quỹ + biểu đồ tuần (K2.118, K2.150)

Phần lane r31a (commit `070fdbb0`) sửa bảng theo dõi hoàn cược nhưng BỎ SÓT hai
mặt tiền khác vẫn đọc TRẠNG THÁI dòng (`DA_HOAN_CUOC` / `CHUA_HOAN_CUOC`) nên
lệch với bảng ngay khi một lô được hoàn từng phần:

- **Cảnh báo "Container chưa hoàn cược"** (`/accounting`, card 370 R4 "cảnh báo
  phải trùng bảng theo dõi hoàn cược"): cộng TRỌN số cược của mọi lô chưa hoàn
  cược → lô cược 2.000.000 đã hoàn 500.000 vẫn bị tính nợ 2.000.000 trong khi
  banner của bảng ghi 1.500.000. Nay cả hai dùng chung một luật: tiền còn nợ =
  số cược − số đã hoàn (`unrefundedDepositsTotal`).
- **Series "Đã hoàn cược"** của biểu đồ cột cược container theo tuần
  (`/accounting`): chỉ tính dòng `DA_HOAN_CUOC` và cộng trọn số cược → lô hoàn
  một phần không vào series nào (tiền đã về bị báo bằng 0), lô hoàn trọn lại
  ghi cả số cược thay vì số đã nhận. Nay series = TIỀN ĐÃ VỀ (`depositReceived`
  = số đã hoàn; dòng legacy chưa có cột đã hoàn nhưng đã hoàn cược trọn vẫn
  tính trọn số cược).

BE `npx tsx --test src/tests/unit/deposit-refund-partial.test.ts` — 37/37 pass,
0 fail; `npx tsc --noEmit` backend 0 error.

## 2026-11-26 — fix(SIL-1062): banner quá hạn nộp công văn hoàn cược đếm đủ lô không có ngày cược (K2.151)

GET /api/accounting/deposits trả `cvOverdueCount` thiếu lô: JH202609258
(23/09/2026, 64 ngày chưa nộp CV) bị bỏ qua vì `depositDate = null` — banner
hiện "02 lô hàng" trong khi có 03 lô quá 7 ngày chưa nộp công văn
(JH202609258, TOPL2609008, NOSTC26HF67962).

- **BE** `deposit-refund-tracker.service.ts` (`isCvOverdue`): mọi lô quá 7
  ngày chưa có ngày nộp CV đều được đếm — mốc tham chiếu là ngày cược khi có,
  nếu không có thì lấy ngày tạo lô (đúng ngày cột NGÀY đang hiển thị trên
  bảng), thay cho luật cũ SIL-914 bỏ qua lô chưa ghi ngày cược. Unit test
  ghim đúng case `depositDate` null (64 ngày → đếm; lô mới → chưa quá hạn;
  biên ngày 7/8 giống lô có ngày cược).

## 2026-11-26 — fix(SIL-1061): hoàn cược ghi được số đã hoàn từng phần + ngày nhận thực tế (K2.118, K2.150)

Trước đây nút "Đã hoàn cược" chỉ có hộp xác nhận — hoàn trọn bộ ngay, không
nhập được số tiền/ngày thực tế; POST /api/accounting/deposits chặn
recoveredAmount/refundReceivedDate ("Unrecognized keys").

- **BE** `deposit-refund-tracker.service.ts` + migration
  `20261126140000_sil1061_deposit_partial_recovery.sql`: 2 cột mới
  `recovered_amount` / `refund_received_date` trên `deposit_refund_trackers`.
  Luật K2.118/KB §2.4.7: 0 ≤ đã hoàn ≤ số cược (vượt bị chặn 400); đã hoàn > 0
  BẮT BUỘC có ngày nhận thực tế; còn lại (số cược − đã hoàn) > 0 → dòng giữ
  trạng thái chưa hoàn hết. POST /:id/refund nhận thêm
  `recoveredAmount` + `refundReceivedDate` (lần tích đầu prefill trọn bộ —
  legacy body rỗng vẫn hoàn đủ và đóng dấu ngày hôm nay như cũ); lô đã tích
  từng phần vẫn tích tiếp đợt còn lại, còn "hoàn 2 lần" trên dòng đã đủ vẫn
  409. Bút toán quỹ giữ nguyên: ledger ADJUSTMENT credit-only + movement IN
  mã `DEPOSIT_TRACKER:{id}` (không phải doanh thu vận tải), mỗi đợt một
  movement IN đúng số tiền đợt đó. PATCH /:id/dates nhận sửa 2 trường này
  (không giảm được số đã hoàn sau khi bút toán đã chạy); cảnh báo "Chưa hoàn
  cược số tiền" đếm phần CÒN LẠI thay vì trọn số cược.
- **FE** `/accounting/deposit-tracker`: nút "Đã hoàn cược" mở hộp nhập
  SỐ TIỀN ĐÃ HOÀN (prefill phần còn lại) + NGÀY NHẬN THỰC TẾ (prefill hôm
  nay), chặn nhập vượt; hộp "Cập nhật hoàn cược" thêm đúng 2 ô này (đã hoàn
  > 0 mà thiếu ngày bị chặn trước khi gửi); dòng lô hoàn từng phần in
  "Đã hoàn X · Còn lại Y ₫" dưới Số tiền cược.

## 2026-11-26 — fix(SIL-1059): /ops/orders — mã Bill/Booking trọn 1 dòng, tên KH là tên ngắn, khóa [Lưu] khi cảnh báo trùng, placeholder 0

QA 26/11 (ops hoangnh/duongtt; booking YMJAW492344960 / EGLV149607019417 /
NOSTC26HF67810): 4 điểm trên bảng "Kế hoạch làm hàng" + hộp thoại "Khai báo
chi phí".

- **BE** `ops-orders.service.ts`: cột KHÁCH HÀNG đọc luật tên ngắn vận hành —
  `operationalName(customers.short_name, customers.name)` ('Long Minh' thay
  tên pháp lý đầy đủ), đúng luật nhà đã áp cho bảng phơi phiếu (SIL-877) và
  bảng chi phí kế toán (SIL-895). Ô tìm kiếm "Khách hàng" cũng tra theo tên
  ngắn (tên trên màn hình phải là tên tra được).
- **BE** `phoi-phieu-control.service.ts`: khối **Ngoài chốt** trên màn phơi
  phiếu đọc CÙNG tên ngắn (spec §10.8.1) — trước đây đọc tên pháp lý thô,
  vỡ chữ giữa dòng.
- **FE** `OpsOrdersPage.css`: ô Bill/Booking in trên **1 dòng**
  (`white-space: nowrap`, không cắt, không ellipsis) và cột rộng **240px** —
  đo bằng chính font của app (12px/600): mã 24 ký tự dài nhất hiện có =
  182.6px, chip ' LẺ' = 28.1px, gutter 24px → 234.7px. Design law §4: mã là
  MỘT token, phải nở chứ không gãy giữa chuỗi; bảng fixed-layout mà cột
  hẹp thì mã sẽ vẽ đè lên ô kế bên.
- **FE** `OpsExpenseFormModal.tsx`: hộp cảnh báo trùng phí vàng **khóa nút
  [Lưu]** (không gửi lặp) và nói rõ lý do ngay cạnh nút; tiêu đề hộp là
  `CHI PHÍ CÙNG LOẠI ĐÃ ĐƯỢC NHẬP TRƯỚC ĐÓ` và mỗi dòng nêu **TÊN loại
  phí trước** ("Phí nâng vỏ — đã có Trần Thiên Dương nhập 1.500.000 ₫ · ngày
  25/11/2026 · TGHU1234567"); câu trùng Số hóa đơn đổi thành "Trùng số hóa đơn
  trong cùng lần nhập — không thể lưu trùng." (một câu dùng chung cho dòng
  + footer); ô Số tiền giữ placeholder `0` — không bao giờ mang giá trị 0.
  Ký hiệu tiền giữ `₫` như mọi ô tiền khác trong hộp thoại.
- Spec §10.6.3 ("ô Loại phí giữ nguyên chữ đã chọn trong lúc đang lưu, không
  trắng trơn") và "Ô Số tiền không điền sẵn số 0" **đã đúng trên main** — chỉ
  thêm test chốt lại, không sửa code.
- Tests: `OpsExpenseFormModal.sil1059.test.tsx` (6 case: khóa [Lưu], tên
  loại phí trong hộp trùng, câu trùng Số hóa đơn, placeholder 0, chữ Loại
  phí giữ khi control bị vô hiệu hóa ở CẢ hai hình dạng control) ·
  `OpsOrdersPage.sil1059.styles.test.ts` (luật 1 dòng + độ rộng cột suy từ
  token) · BE `sil1059-ops-orders-short-name.test.ts` (DB thật: tên ngắn ở
  cả plan list và khối Ngoài chốt; khách KHÔNG có tên ngắn vẫn hiện tên
  pháp lý; ô tìm kiếm tra được theo tên ngắn) · 2 pin cũ cập nhật ở
  `OpsExpenseFormModal.containers.test.tsx`. tsc backend + frontend exit 0.

## 2026-11-25 — fix(SIL-915a): chặn Kế toán khỏi /users theo KB §1.2.1 (thu hồi seat QA2-001)

KB §1.2.1 (audit 24/11, bản chốt 13:16 24/11 — "quy tắc đã chốt tại đây
thắng") chốt: "vai Kế toán mở màn quản lý người dùng bị chặn"; §1.3.1 xếp
/users vào màn hình Quản trị. Trước đó QA fail 3 vòng liên tiếp trên mục (a)
card SIL-915: hoapt/ngocntm (Kế toán) vẫn mở được /users + đọc danh sách 61
tài khoản + khối Nhóm CUS (seat mở bởi ruling 19/11 — nay KB thắng, thu hồi).

- **BE casbin** `policy.csv`: xóa `p, ACCOUNTANT, users, read` — GET
  /api/auth/users + GET /api/auth/cus-groups trả 403 cho Kế toán ngay ở máy
  chủ (KB: máy chủ là nơi chốt quyền, không chỉ ẩn giao diện).
- **BE grants** `middleware/authz-grants.ts`: xóa bypass `/cus-groups`
  POST/PUT cho ACCOUNTANT (không còn khách của bridge).
- **BE** `routes/auth.ts`: `requireCusGroupManager` thu về ADMIN + MANAGER;
  4 message 403 bỏ cụm "hoặc kế toán".
- **FE**: `usersPageOnly` bỏ ACCOUNTANT — gõ thẳng /users được đưa về trang
  chủ kế toán (DeniedRedirect, không trang lỗi đỏ); nav kế toán bỏ mục
  "Người dùng" (Hệ thống còn Nhật ký người dùng); `UsersPage` gate
  `canManageCusGroups` về ADMIN/MANAGER.
- Tests: `App.accounting-routes` admit→refuse /users cho kế toán (kết thúc ở
  /accounting); `Layout.test` ma trận nav kế toán bỏ "/users" (2 pin);
  `authz-grant-registry` count pin 20/18/2 + describe mới "bridges nothing
  for ACCOUNTANT"; nav-sweep 7 vai pass. tsc backend + frontend exit 0.
- MANAGER nguyên trạng (users read/write từ trước QA2-001); Đơn vị phụ trách
  vẫn ADMIN-only; các mục (b) 403-redirect và (c) TRP-* của card đã PASS từ
  build 7af2f97d, không đổi trong lần này.

## 2026-11-24 — fix(SIL-923): lô đã khóa — [Mở khóa lô] trực tiếp theo ruling 24/11, xóa luồng [Đề nghị điều chỉnh]

Trước đó (QA fail 20:45 24/11, staging df7b2a73): /shipments-debit vẫn gửi
[Đề nghị điều chỉnh] cho Chứng từ trên lô đã khóa (hộp thoại «Nhập lý do đề
nghị điều chỉnh 1 lô đã chọn» + [Gửi đề nghị] — luồng ticketing bị PM/PO
REJECT là Scope Creep, ngoài SRS V6.0); nút mở khóa của Kế toán mang nhãn
«Mở khóa» (sai — phải là [Mở khóa lô]); Chứng từ chưa thấy tooltip chuẩn.

- **FE** toolbar Ghép bộ Debit (`DebitMergeGrid`): khe sau-khóa = [Mở khóa lô]
  (Giám đốc · Kế toán · Quản trị viên) hoặc nhãn «Đã khóa» + tooltip đúng
  chữ «Liên hệ Kế toán hoặc Quản trị viên để mở khóa nếu cần điều chỉnh»
  (Chứng từ — không nút khóa/mở nào, không ticketing).
- **FE** drawer Chốt giá bán (`ShipmentDebitWorkspace`): lô khóa thay cụm
  nút bằng [Mở khóa lô] (bộ mở khóa) hoặc nhãn «Đã khóa» + tooltip (Chứng
  từ); hộp thoại lý do bắt buộc «Lý do mở khóa» → mở khóa ngay qua POST
  /shipments/:id/unlock (service sẵn có) + audit log.
- **BE** `shipment-cost-lock.service.ts`: audit log mở khóa ghi đủ người mở
  (role) + lý do + thời điểm; gỡ nốt dòng PENDING của bảng đề nghị khỏi
  unlock; xóa schema `shipment_cost_adjust_requests` + migration drop bảng
  (`20261124110000_drop_shipment_cost_adjust_requests`) — luồng gửi đề nghị
  không còn route/handler/service/bảng nào.
- Tests: `DebitMergeGrid.test.tsx` (khe [Mở khóa lô] / face «Đã khóa» +
  tooltip đúng chữ, không nút đề nghị) · `ShipmentDebitWorkspace.test.tsx`
  (Chứng từ chỉ thấy nhãn + tooltip, không nút khóa/mở; bộ mở khóa thấy
  [Mở khóa lô], lý do bắt buộc, unlock gọi đúng API) ·
  `ShipmentDebitPage.test.tsx` (Kế toán [Mở khóa lô] trên toolbar, reason
  required → unlock) · BE unit `shipment-cost-unlock-direct.test.ts` (không
  còn route/handler/service/bảng gửi đề nghị; audit unlock mang role + lý do
  + timestamp).

## 2026-11-24 — fix(SIL-946,SIL-947): thẻ lệnh + chi tiết lệnh lái xe theo KB Ch.10 §10.4.2 / §10.4.5

Trước đó (QA 24/11, build df7b2a73, tài khoản btdung):
- Thẻ lệnh (`/my-trips`): dòng ngay dưới tên nhà máy hiện ĐỊA CHỈ nhà máy
  («KCN Quế Võ, Nam Sơn, Bắc Ninh») thay vì TUYẾN; không có dòng nhiệm vụ /
  ghi chú lái xe; lệnh Kẹp 2 container (R3P-677-R) gộp cả 2 cont trên 1 thẻ
  với 1 nút, không có số chì, không có dấu hiệu cùng cặp (R3P-677-P1/P2).
- Chi tiết lệnh (`/my-trips/322`): thiếu dòng tuyến dưới tên nhà máy; nhóm sai
  thứ tự KB (Số cont & seal sau Ghi chú; lộ trình / cảng nâng-hạ lồng trong
  Thông tin lệnh trước Thông tin hóa đơn); chỉ có «SĐT kho» + nút Gọi kho,
  không có tên người liên hệ.

- **BE** `driver-journey-board.service.ts`: nhãn TUYẾN của thẻ = `routes.short_name`
  («KCN QUẾ VÕ, BẮC NINH») qua `operationalName(shortName, name)` — cùng helper
  với trip payload nên thẻ và chi tiết lệnh luôn khớp 100%; tên tuyến dài
  (trùng địa chỉ) không còn lên thẻ.
- **FE** thẻ lệnh: dòng «Ghi chú» của lái xe LUÔN có mặt (lô chưa có ghi chú →
  «Chưa có ghi chú»); lệnh ghép-kẹp mang 2 container tách thành 2 thẻ, mỗi thẻ
  có số cont + loại + SỐ CHÌ (thiếu → «Chưa có số chì») + khối lượng + nút
  «Sửa số cont i/n» riêng; badge «Cặp 1/2» / «Cặp 2/2» đánh dấu 2 thẻ cùng cặp
  (2 lệnh Kẹp P1/P2 lẫn 2 thẻ container của một chuyến ghép-kẹp).
- **FE** chi tiết lệnh: tuyến có dòng riêng ngay dưới tên nhà máy; thứ tự nhóm
  theo KB §10.4.2 — Bill/Booking → lịch & địa điểm (lịch · nhà máy · địa chỉ
  giao hàng · NGƯỜI LIÊN HỆ + tên + SĐT bấm gọi được) → xuất hóa đơn → hàng hóa
  (Số cont & seal) → lộ trình (Cảng nâng/hạ + chặng) → nhiệm vụ & ghi chú →
  bằng chứng & hành động; dòng «Người liên hệ» mang tên (lô chỉ có điện thoại
  → tên dự phòng «Liên hệ nhà máy», cùng quy ước `operationalSiteContacts`).
- **FE** deep-link sửa container: nút «Sửa số cont i/n» trên thẻ mở chi tiết
  lệnh với `?cont=N` — trang chi tiết cuộn tới đúng container và nháy 1,6s
  (tôn trọng `prefers-reduced-motion`), rồi xoá tham số để không lặp khi
  back/forward.
- Tests: `DriverTaskInfoSections.test.tsx` (lưới lịch & địa điểm + lưới lộ
  trình tách, dòng Người liên hệ, tên dự phòng) · `DriverTripHeader.test.tsx`
  (dòng tuyến) · `DriverTripDetailPage.test.tsx` (thứ tự nhóm KB, deep-link
  `?cont=N`) · `DriverTripsPage.test.tsx` (thẻ 1 cont/thẻ, badge Cặp i/2, dòng
  ghi chú) · BE unit `driver-journey-board-route.test.ts` (nhãn tuyến thẻ).

## 2026-11-24 — fix(SIL-923): lô khóa chi phí có đường đi tiếp — [Đề nghị điều chỉnh] / [Mở khóa] thay chỗ [Khóa lô]

Trước đó: khóa lô xong, thanh công cụ Ghép bộ Debit vẫn chỉ còn [Khóa lô]
(disabled «Các lô đã chọn đều đã khóa») + [Chọn Debit] + [Cột hiển thị] — lô
khóa xong kẹt vĩnh viễn trên UI; Quản trị không thấy [Mở khóa] ở lưới.

- **BE** bảng mới `shipment_cost_adjust_requests` (migration
  `20261124100000_shipment_cost_adjust_requests.sql`): đề nghị điều chỉnh
  trên lô ĐANG KHÓA — lý do bắt buộc, replay theo Idempotency-Key, status
  PENDING/RESOLVED.
- **BE** `POST /api/shipments/:id/cost-adjust-requests` — gate mirrors /lock
  (CUS · Kế toán · Quản trị), CUS scope law `assertCusLotVisible`; ghi audit
  + thông báo cho bộ mở khóa (`targetRoles` ADMIN/MANAGER/ACCOUNTANT).
  `GET /api/shipments/cost-adjust-requests/pending` — gate mirrors /unlock
  (SIL-721: Quản trị · Giám đốc · Kế toán).
- **BE** `unlockShipmentCost` giải quyết mọi đề nghị PENDING của lô trong
  cùng transaction (resolved_by/resolved_at/resolution_note = lý do mở khóa)
  — không có bước "duyệt" riêng, hành động xử lý duy nhất là mở khóa có lý
  do (tiền lệ reopen-request 2026-09-10).
- **FE** `DebitMergeGrid`: khi MỌI lô được chọn đều Đã khóa, ô [Khóa lô] trong
  toolbar được THAY — [Mở khóa] cho bộ mở khóa, [Đề nghị điều chỉnh] cho người
  còn lại (hộp thoại lý do bắt buộc); cột Trạng thái gắn chip «Đề nghị ĐC» cho
  lô đang có đề nghị chờ. Không wire → giữ nguyên [Khóa lô] disabled cũ.
- **FE** `/shipments-debit` + `/accounting/ghep-bo-debit`: giữ selection sau
  khi khóa (nút thay chỗ ngay lập tức), mutation mở khóa / gửi đề nghị với
  hộp thoại lý do dùng chung, nạp hàng chờ đề nghị cho bộ mở khóa.
- **FE** drawer Chốt giá bán (`ShipmentDebitWorkspace`): lô đã khóa với CUS có
  nút [Đề nghị điều chỉnh] (lý do bắt buộc); bộ mở khóa thấy hàng chờ đề nghị
  ngay trên mục Lịch sử khóa, [MỞ KHÓA] xử lý.
- Tests: `DebitMergeGrid.test.tsx` +5 pin (slot swap/chip/fallback) ·
  `ShipmentDebitPage.test.tsx` giữ selection sau khóa → nút thay chỗ ·
  `ShipmentDebitWorkspace.test.tsx` +4 pin (CUS gửi đề nghị, prompt chặn,
  hàng chờ theo lô, nhóm không khóa không thấy nút) · BE unit
  `sil923-cost-adjust-requests.test.ts` (6 static source pins).

## 2026-11-24 — fix(SIL-919): dàn trải hiển thị KB 24/11 — tab lô hàng, cont/loại tách, kg→tấn, ngày DD/MM/YYYY

Audit KB 24/11 mục 3.2/6.5/7.1/3.9/10.4 (§3.1.5, §3.1.7, §6.4, §7.2.1, §10.1.1,
§10.3.2, §10.8.1, §10.8.4).

- **FE** `pages/ShipmentsPage.tsx`: Tổng quan lô hàng có thanh thẻ **Tất cả lô
  hàng** (đang chọn, kèm số lô) + **Hóa đơn kết hợp** (vị trí dựng sẵn —
  disabled, không phải liên kết chết), dùng đúng primitive Tabs dùng chung.
- **FE** `features/shipments/cus/CusShipmentRow.tsx`: thêm cột **Tổng thu Khách
  (Không Hóa đơn)** (`finance.customerNoInvoiceTotal`, null → `—`, không bịa
  0). Thang độ rộng cột (chốt ladder) chia lại: 7 cột còn lại nhận 89% số
  phần cũ, cột mới nhận 11% — **cả hai băng** (mặc định + ≥1024px) vẫn cộng
  đúng 100% (pin mới trong `ShipmentsPage.test.tsx` + `table-sort.styles.test.ts`).
- **FE** `pages/ShipmentsPage.tsx`: gợi ý ô tìm kiếm **Bill, Book, Cont, Tờ
  khai...** — bỏ "Mã lô" (mã kỹ thuật nội bộ, §1.4.3).
- **FE** `pages/AccountingInvoiceTrackingPage.tsx`: cột CONT & CHỨNG TỪ tách
  số container và loại container bằng dấu " · " thật trong DOM
  (`MNBU0006614 · 40'DC`, không dính thành `MNBU000661440'DC`).
- **FE** `features/dispatch/master-plan/MasterPlanCellValues.ts` +
  `pages/OpsOrdersPage.tsx`: bảng Kế hoạch Tổng quát và Kế hoạch làm hàng KHÔNG
  in "Chưa có cont" nữa — nêu đúng sự thật thiếu: **"Chưa có số container"**
  (lô hàng lẻ vẫn hiện số kiện / khối lượng / thể tích; bảng XLSX dùng chung
  một hàm nên đổi theo).
- **FE** `pages/accounting/PhoiPhieuControlPage.tsx`: bảng Kiểm soát phơi phiếu
  in trọng lượng theo **tấn** (`28,2 tấn`) qua `formatWeight` dùng chung, không
  phải `28.200kg` (CUS-08 / §7.2.1).
- **FE** luật ngày (§10.8.4): mọi màn trong phạm vi dùng hàm dùng chung
  `formatISODate` / `formatDate` — cột NGÀY của Chi phí - Quyết toán và Ghép bộ
  Debit, caption kỳ của Kiểm soát phơi phiếu và Kiểm soát lô hàng, cột Ngày
  của Đối chiếu chấm công (kèm nhãn a11y của ô Chỉnh lệch), và 3 cột ngày
  của Theo dõi hoàn cược (bỏ dạng rút gọn DD/MM/YY).
- Tests: `ShipmentsPage` 135/135 · `src/features/dispatch` + `OpsOrdersPage`
  977/977 · `AccountingInvoiceTrackingPage` 45/45 · `DebitMergeGrid` +
  `TimesheetReconciliationPage` + `DepositRefundTrackerPage` 87/87 ·
  `PhoiPhieuControlPage.weight-tan` 1/1 · FE/BE typecheck 0 lỗi.
- Rung UI (Chrome thật, local :7175): `/shipments` có 2 thẻ (thẻ thứ hai
  disabled) + cột Tổng thu Khách (Không Hóa đơn) + placeholder mới; ô CONT &
  CHỨNG TỪ đọc `WHSU8417023 · 40'HC · Xuất`; `/dispatch` + `/ops/orders` hiện
  "Chưa có số container", không còn "Chưa có cont"; `/timesheet/doi-chieu` =
  18/11/2026; `/accounting/deposit-tracker` = 23/09/2026;
  `/accounting/chot-debit` = kỳ 01/11/2026 – 24/11/2026; `/accounting/ghep-bo-debit`
  cột Ngày = 18/11/2026. Probe 390/768/1440 × 10 route: `horizontalOverflow = 0`
  mọi màn, không giá trị bị cắt ở các màn đã sửa.

## 2026-11-24 — fix(SIL-916): Danh sách nhân sự đủ 64 người + nút Lập phiếu thu ở Báo cáo thu/trả phơi

Audit KB 24/11 mục 6.9/6.3 (§6.4, §6.5, §6.1, §6.2).

- **BE** `services/user.service.ts`: projection `/auth/users/roster` bỏ lọc
  role DRIVER, chỉ loại `CUSTOMER` (tài khoản portal khách hàng không phải
  nhân sự) → payload có **64** nhân sự (41 lái xe + 23 văn phòng: Chứng từ, Điều
  vận, Giao nhận, Kế toán, Quản trị) thay vì 41 dòng chỉ có lái xe. Ruling
  09/10 ("chấm công chỉ dành cho lái xe") giữ nguyên phạm vi: `/timesheet`,
  `/salary` và attendance service KHÔNG đổi.
- **FE** `pages/HrRosterPage.tsx`: cột **Bộ phận** nêu đúng một bộ phận —
  tên đơn vị phụ trách ACTIVE khi dòng có liên kết đơn vị, nếu không thì tên
  vai trò chuẩn (`ROLE_LABELS`: Lái xe / Vận hành / Kế toán / Chứng từ / Điều
  vận / Quản trị viên); bộ lọc **Bộ phận** liệt kê đúng các bộ phận bảng đang
  mang (đơn vị ACTIVE + vai trò), nên bộ lọc và cột luôn nói cùng một điều.
- **BE** `services/phoi-phieu-control.service.ts` + `routes/expense-accounting.ts`:
  `GET /expense-accounting/phoi-phieu/report/party-lots` nhận `party` TUỲ CHỌN
  — không truyền = lô chưa thanh toán của MỌI đối tác trong kỳ (hàng loạt),
  truyền = lô của đối tác đó (như cũ); mỗi dòng lô mang `party` để bảng
  hàng loạt biết tiền của ai.
- **FE** `PhoiPhieuPartyLotsDrawer.tsx`: chế độ hàng loạt — thêm cột **Đối
  tác**, mở toàn màn hình (bản dùng chung `drawer--expanded`) để 12 cột vừa
  canvas 1440px không sinh cuộn ngang ảo; bản theo đối tác giữ nguyên bề rộng
  2/3 và cách hiện cũ. `components/UI.tsx`: `Drawer` nhận `defaultExpanded`.
- **FE** `PhoiPhieuControlPage.reports.tsx`: phần **Báo cáo thu / trả phơi** có
  đủ hai nút **Lập phiếu thu** và **Lập phiếu chi**; mỗi nút xoay báo cáo về
  chiều nó tên và mở danh sách lô chưa thanh toán của cả kỳ để kế toán lập
  phiếu (vẫn qua `createPhoiPhieuVoucher`).
- **BE** `tests/unit/phoi-phieu-party-lots-batch.test.ts` (mới): pin lô đọc
  theo đối tác và theo hàng loạt là hai chế độ của cùng một động cơ.
- Tests: `HrRosterPage` 6/6; `PhoiPhieuControlPage.report-section` 8/8 (3 case
  mới cho hai nút + mở worklist hàng loạt + giữ drill-down theo đối tác);
  `PhoiPhieuControlPage.styles` 26/26 (pin thang độ rộng bảng hàng loạt);
  `src/pages/accounting` 356/356; `src/tests/unit/*` 1414 pass; BE typecheck 0
  lỗi.
- Rung UI (Chrome thật, local :7175): `/hr/roster` render **64** dòng với cột
  Bộ phận theo vai trò; `/accounting/phoi-phieu` hiện caption
  "Báo cáo thu / trả phơi — Ngày 01/11/2026 – 24/11/2026" + 2 nút, bấm "Lập
  phiếu thu" mở ngăn "Lô chưa thanh toán — tất cả đối tác" rộng 1440px, không
  tràn ngang, không lỗi console.

## 2026-11-19 — feat(auth,cus): nhóm CUS — giamdoc + ketoan quản cùng admin

User ruling 19/11/2026: thẻ "Nhóm CUS" trên /users không còn ADMIN-only —
QUẢN LÝ (MANAGER) và KẾ TOÁN (ACCOUNTANT) tạo nhóm + sửa thành viên cùng
ADMIN. Hiệu lực nhóm không đổi: thành viên cùng nhóm ACTIVE thấy lô hàng +
debit của nhau (một luật ở cus-visibility.service.ts).

- **BE** `routes/auth.ts`: 4 route `/cus-groups*` đổi `requireAdmin` →
  `requireCusGroupManager` (ADMIN + MANAGER + ACCOUNTANT), message 403 cập
  nhật theo bộ vai mới.
- **BE casbin** `policy.csv`: thêm `p, ACCOUNTANT, users, read` — kế toán mở
  được /users (bảng người dùng ở chế độ đọc-scoped: listUsers ẩn dòng ADMIN +
  assignment metadata) và roster CUS cho member editor. users WRITE vẫn
  casbin-denied (tạo/sửa/xóa người dùng vẫn 403 cho kế toán).
- **BE grants** `middleware/authz-grants.ts`: bypass mới — POST/PUT
  `/cus-groups(/:id(/members))?` cho ACCOUNTANT, bridge đúng bề mặt nhóm CUS
  (MANAGER đi qua users read/write sẵn có; ADMIN qua wildcard).
- **FE**: guard `/users` nhận thêm ACCOUNTANT (`userAdminOnly` →
  `usersPageOnly`, guard + policy.csv đổi cùng nhau theo luật QA2-001); nav
  kế toán thêm mục "Người dùng" (Hệ thống); `UsersPage` tách gate
  `canManageCusGroups` — bảng người dùng read-only cho kế toán, card nhóm CUS
  operable; Đơn vị phụ trách vẫn ADMIN-only.
- Tests: `App.accounting-routes` deny→admit kế toán; `Layout.test` matrix nav
  kế toán +"/users"; `authz-grant-registry` count pin 20/18/2 + describe
  bridge mới (scope chặt: users write khác, role khác, pattern lệch đều
  undefined); nav-sweep — mục /users mở được cho kế toán qua route table thật.
  RBAC proof qua enforcer thật (141 policies): ACCOUNTANT users read=true,
  write=false + bridge khớp; MANAGER nguyên trạng; DISPATCHER vẫn denied.
- tsc sạch backend + frontend; eslint sạch các file đổi.

## 2026-11-16 — fix(ops): SIL-844 (id 973) — Popup Khai chi phí: mở khóa chọn Số Cont + [Chọn tất cả], hạch toán theo cont kể cả cont chưa có số

KH 15/11: "đợt trước em chọn được, đợt này không ấn được — bắt buộc vì chi phí
sẽ tính theo số cont" (cả 2 tab Phí không HĐ + Phí có HĐ). Probe staging
16/11 (`qa/2026-11-16_sil844-picker-probe.log`): **52/138 lô (38%)** có picker
disabled — mọi lô có dòng cont nhưng số chưa cập nhật (FCL ở giai đoạn điều
phối) đều bị khóa vì `/ops/orders` chỉ project containerIds từ cont CÓ số.

- **BE** `ops-orders.service.ts`: payload thêm `containers` = ĐỦ mọi dòng cont
  của lô (id + number nullable, order by id xác định). Cặp
  containerIds/containerNumbers giữ nguyên luật SIL-601 (chỉ vỏ có số) — cột
  "Cont" trên bảng không đổi.
- **FE** `OpsExpenseFormModal`: picker đọc `containers` (payload cũ fallback
  zip ids/numbers) — cont chưa có số hiển thị "Cont N (chưa có số)" vẫn chọn
  được; [Chọn tất cả] + checkbox từng dòng bật với mọi lô có dòng cont. Lô
  CHƯA có dòng cont nào (LCL, FCL pre-container) thì không có id để hạch toán
  — picker khóa CÓ GIẢI THÍCH ("Lô chưa có dòng cont để gắn chi phí — khoản
  ghi theo phạm vi chung lô"), hết khóa câm. Lưu gắn `shipmentContainerId`
  đúng từng cont đã chọn (per-cont task giữ nguyên từ A3).
- ShipmentsPage drawer (SIL-748) mapping cũng gửi `containers` đầy đủ.
- BE unit mới `ops-orders-expense-containers.test.ts` (3 case source-scan);
  FE `OpsExpenseFormModal.containers.test.tsx` 19/19 (thêm S1: cont-chưa-số
  chọn được + chọn-tất-cả gán đúng 879/880; S2: lô không cont → khóa kèm
  hint); OpsOrdersPage 21/21; tsc sạch cả hai gói.

## 2026-11-16 — fix(ops): SIL-843 (id 972) — /ops/orders hiện TẤT CẢ lô đang hoạt động mặc định, tìm kiếm xuyên ngày

KH 15/11: "Cho phép hiển thị tất cả các lô hàng, tìm bằng kính lúp sẽ hiển thị
ra luôn lô hàng mà không cần chọn ngày giao hàng dự kiến." Trước fix, ô
"Ngày giao dự kiến" mặc định hôm nay ⇒ trang trống khi hôm nay không có lô,
và gõ tìm kiếm vẫn bị lọc kẹt theo ngày đang chọn.

- **Mặc định xuyên ngày**: FE khởi tạo ô ngày RỖNG (không còn tự điền hôm nay),
  request không gửi `date`; BE `GET /api/ops/orders` bỏ fallback
  `formatLocalDate()` — thiếu param ⇒ trả mọi lô đang hoạt động (loại lô xoá
  mềm + lô CANCELED như cũ). Có param thì vẫn validate YYYY-MM-DD (sai shape
  vẫn 400). Chọn ngày vẫn thu hẹp đúng 1 ngày khi ô tìm kiếm trống.
- **Kính lúp tra cứu xuyên ngày** (AC 2): luật nằm ở service
  (`ops-orders.service.ts`) — có từ khóa (q) thì bỏ hẳn điều kiện
  `expectedDeliveryDate`, bất kể ngày để trống hay đã chọn ngày khác; mọi
  client gọi API đều được semantics này. `response.date` = `null` khi danh
  sách là phạm vi xuyên ngày.
- **Meta + empty state nói rõ phạm vi**: "N lô · tất cả các ngày" / "N lô ·
  ngày DD/MM/YYYY" / "N lô · tìm "…" — tra cứu tất cả các ngày"; thông báo
  trống của tìm kiếm bỏ chữ "trong ngày đã chọn" (không còn gắn ngày).
  `/ops/overview` giữ riêng scope "kế hoạch hôm nay" (pin date=today cố ý).
- BE unit mới `ops-orders-cross-date.test.ts` (4 case, source-scan đúng mẫu
  house) + FE `OpsOrdersPage.test.tsx` 21 case (pin wire không-date mặc định,
  tìm-kiếm-xuyên-ngày, chọn-ngày-chỉ-thu-hẹp-khi-hết-từ-khóa, empty state).

## 2026-11-16 — fix(timesheet): SIL-842 (id 971) — /timesheet mở cho Điều vận, lưới tháng tự khởi tạo khi mở trang

CR-008 Task 2.2 (P0). Điều vận (dungnv) mở /timesheet dính
"Bạn không có quyền truy cập trang này." + "Chưa có bảng chấm công — Kế toán
mở bảng trước" (luật cũ FB-102). Code land qua commit `db51be93` (wip snapshot
lanes V3/V6, đã push main).

- **Route + backend mở cho Điều vận**: guard `timesheetStaffOnly`
  (ADMIN/MANAGER/DISPATCHER/ACCOUNTANT) thay office-staff; BE `POST
  /api/timesheet/months` đổi `accountantOnly` → `boardOpeners` (+DISPATCHER).
  PATCH …/mode và đối chiếu vẫn là việc riêng của Kế toán.
- **Tự khởi tạo lưới tháng**: effect auto-init gọi `createTimesheetMonth`
  (không gửi `salaryMode` — service chốt theo chế độ mặc định của lái xe,
  FB-103) khi tháng chưa có bảng; dialog "Mở bảng chấm công" giữ làm đường mở
  tay cho mọi vai trò thao tác. Kế toán vẫn xem lưới read-only.
- FE `App.timesheet-route.test.tsx` + `TimesheetGridPage.test.tsx` (19 case);
  BE `timesheet-auto-symbol.test.ts` 6 case; tsc sạch cả hai gói.

## 2026-11-13 — fix(accounting): SIL-805 (id 933) — Kiểm soát lô hàng: kế toán sửa trực tiếp 8 ô giá/chi phí trên dòng, Lợi nhuận cập nhật ngay sau Lưu

Lane u1 trên `fix/u1-805-chot` (base `08e11d7b`). Trước fix, các ô tiền của
bảng `/accounting/chot-debit` chỉ đọc (trừ ô "Chi phí ngoài" từ SIL-771) và
Lợi nhuận chỉ đổi sau khi tải lại trang.

- **8 ô giá/chi phí nhập trực tiếp trên dòng** (cả tab FCL + LCL): cước thu,
  Lạch Huyện, phụ PS, phát sinh (CUS), cước trả ĐV, Lạch Huyện ĐV, phát sinh
  ĐV, phí RU — bảng `shipment_debit_rate_overrides` (một dòng mỗi lô,
  numeric(15,0)) lưu giá trị kế toán gõ; ô ghi đè thay giá trị tự động của
  ĐÚNG ô đó TRƯỚC khi roll Tổng thu/Tổng trả, nên Lợi nhuận
  (= Tổng thu − Tổng trả − Chi phí ngoài) luôn đọc đúng số trên bảng; ô ghi
  đè = 0 vẫn là KNOWN (một con số 0 tài chính là một giá trị, card
  20261002_293). Lô đã khóa chi phí / khóa sổ: server chặn 409 (same asserts
  external-cost) và hàng render text — không còn ô nhập sau khóa.
- **Lợi nhuận cập nhật ngay sau Lưu** (không tải lại trang): mỗi lần lưu một
  ô, board refetch (cùng luật SIL-771 của ô Chi phí ngoài).
- **Audit Log**: mỗi lần lưu ghi `audit_logs` `DEBIT_RATE_OVERRIDE_SET`
  (before/after + changedFields); lưu lại đúng giá trị máy đang giữ là
  no-op — không write, không audit noise. Gõ lại đúng giá trị đang áp dụng
  trên ô cũng không gửi (không tạo hiệu ứng thứ hai).
- BE unit mới `debit-board-rate-overrides.test.ts` (7 case) + FE
  `AccountingDebitClosePage.sil805.test.tsx` (7 case, trong đó pin luật khóa
  và lợi-nhuận-refresh-ngay); UI drive rung-3:
  `qa/2026-11-13_sil805_ui-driver.log` + 3 screenshot (lot BL-SIL765-2KHO).

## 2026-11-07 — fix(dispatch/shipments): SIL-702 + SIL-719 + SIL-720 (id 822/839/840) — lô hàng lẻ chọn được "Lấy Lẻ", CBM = 0 là giá trị hợp lệ, sửa số tờ khai inline ngay trên trang lô

Lane F3 trên `fix/f3-small` (base `95e2bd13`), 5 ticket (SIL-390 + SIL-703 xác nhận,
không đổi code — xem cuối mục).

- **SIL-702 — dòng LCL chọn được "Lấy Lẻ" (LCL_PICKUP) trong "Chỉnh sửa điều
  phối".** Trước fix, select "Phân loại" của dòng hàng lẻ chỉ có "Lẻ" trong khi
  hint của chính dialog vẫn hứa "Hàng lẻ chỉ chọn Lẻ hoặc Lấy Lẻ" — dòng
  LCL bị thu hẹp vào 06/10 (`007352d6`) vì check DB
  `shipment_fulfillments_lcl_dispatch_classification_check` (thêm **20/08**, tức
  TRƯỚC khi có phân loại "Lấy Lẻ") ghim `LCL_SHIPMENT` vào `'LCL'`, nên lưu
  "Lấy Lẻ" chết với 23514 → HTTP 500; cách vá là BỎ option thay vì mở rộng
  check. Luật đã ghi ở `testplan/flows/02-dieuvan-dispatch.md` §2.13 (03/10) +
  `TC-DV-DISPATCH-053` ("Dòng LCL chỉ chọn được Lẻ/Lấy Lẻ") chưa được làm
  đúng. Fix = migration `20261107094500_lcl_fulfillment_lcl_pickup_classification`
  (chỉ MỞ RỘNG, không restate dữ liệu) + chốt chặn ở write path nới theo cặp
  (module thuần `backend/src/services/dispatch-plan-classification.ts`) + select
  trả lại đủ 2 option. Mô hình cont (Đơn/Kẹp/Kết hợp) vẫn bị chặn 409 như cũ.
- **SIL-719 — nhập CBM = 0 không còn bị chặn.** CBM là trường tùy chọn (SIL-328
  đã bỏ `required`) và contract chung đã chấp nhận số KHÔNG ÂM
  (`shipmentVolumeCbm`); chỉ có readiness của form LCL chặn `<= 0` nên khách
  gõ 0 (ý "không có thể tích") không lưu được lô. Form nay kiểm bằng chính
  schema chung (một chủ sở hữu cho luật) → 0 lưu được, chỉ số ÂM (hoặc giá trị
  sai định dạng) mới chặn, và form không bao giờ gửi giá trị mà API sẽ trả 400.
- **SIL-720 — sửa số tờ khai INLINE ngay trên trang lô (/shipments/:id).** Trước
  fix, ô SỐ TỜ KHAI ở chế độ xem chỉ hiển thị; CUS phải mở "Sửa" (cả form) hoặc
  sang lưới `/shipments-detail`. Nay ô đó là cell inline DÙNG CHUNG
  (`features/shipments/detail/DeclarationInlineCell.tsx` — lưới điều vận đã
  chuyển sang dùng chính cell này; drawer "Chi tiết container" giữ ô
  click-to-edit riêng vì nó sửa SỐ CONTAINER trên cùng tương tác): click để mở
  editor nổi, Enter lưu qua lệnh per-container, Esc hoàn tác. Phần "Ghi chú thêm"
  của ticket (trang lô hiện 2 dòng có số, 1 dòng trống trong khi lưới báo đã
  đồng bộ hết) là do trang lô đọc dữ liệu cũ — nay trang lô tự đọc lại sau khi
  lưu nên hiện đủ (tự điền thêm FB-109 chạy ở server).
- **SIL-390 — KHÔNG đổi code: field-set FCL của "Phân bổ nhà xe" không có ô
  biển số theo contract.** Bản ghi FB-066 lần 3 (card 201026101600, 20/10) đã
  chốt: FCL là "số cont 20'/40' theo nhà xe theo ngày" — biển số của lô cont
  gán ở Kế hoạch Chi tiết ("Xe / biển số", có quick-add); wire contract
  `shipmentCarrierAllocationSchema` cũng không có trường biển số. Nút "+ Thêm
  nhanh" có ở MỌI mặt sở hữu biển số (editor điều phối, Gán xe nhóm,
  `/trips/new`, field-set LCL của dialog phân bổ). Đã ghim lại contract để lần
  quét sau không báo nhầm.
- **SIL-703 — xác nhận: trang quản lý phiên bản chính sách CÓ, ở
  `/config/app-settings` → tab "Chính sách báo cáo" (ADMIN-only).** Trang không
  bị xóa (commit `58557c19` là ancestor của HEAD); SIL-197 đã sửa mô tả Cmd-K
  để tìm được theo từ khóa "Chính sách báo cáo". Đã ghim entry để không mất
  lần nữa.

Evidence: `qa/2026-11-07-lane-f3/` — UI DRIVEN: `driver-sil720-inline-declaration.mjs`
exit 0 (mở ô → gõ → Enter → lưu → tự điền thêm cho container còn trống → hai
dòng đều hiện số trên chính trang lô), `driver-sil719-sil702.mjs` exit 0 (CBM = 0
không báo lỗi và lô LCL lưu được `cargoVolumeCbm = 0.000`; select Phân loại LCL
ra đúng Lẻ + Lấy Lẻ). SIL-702 END-TO-END: `probe-sil702-end-to-end.mjs` exit 0 —
clone DB `silversea_f3` (DB dev KHÔNG bị migrate) + migration của lane + backend
của lane chạy trên clone: PATCH plan của một dòng LCL_SHIPMENT trả **200** với
`classification = LCL_PICKUP`, đọc lại DB thấy `LCL_SHIPMENT | LCL_PICKUP`, còn
mô hình cont vẫn bị **409** ("Phân loại không hợp lệ cho lô Hàng lẻ…"). DB:
`sil702-constraint-probe.log` — check mới nhận `LCL_PICKUP` trên dòng
`LCL_SHIPMENT` thật (mô hình cont vẫn bị check từ chối), ROLLBACK nên DB dev
không đổi. Gates: FE scoped 24/24 + 91/91 + 3/3 + 9/9 · BE unit 973/973 (+1
wiring pin) · BE integration 342/342 · FE tsc 0 · BE tsc 0 · lint 0 lỗi ·
`make build` ✓ · uiux AUDIT Approve (comment 4269 trên SIL-720).

## 2026-11-07 — fix(shipments/accounting): SIL-699 + SIL-701 + SIL-717 (id 819/821/837) — Tổng quan lô hàng mở drawer tại chỗ (không rời trang), cột NGÀY chốt debit hiện đủ DD/MM/YYYY, thêm cont mới copy dòng trên trừ số cont + loại cont

Lane R4 trên `fix/r4-small-ui` (base `25dc1a2e`), 4 ticket khách/QA báo (SIL-700
đã có trong base — commit `0e0079b2`, xác minh lại ở đây).

- **SIL-699 (Spec I.4a) — /shipments là danh sách phẳng + drawer.** Trước fix,
  ô "Khách hàng & nhà máy" của dòng lô FCL điều hướng sang trang riêng
  `/shipments-detail?…` (đo trên dev local: URL đổi hẳn khỏi /shipments). Sau
  fix ô đó mở DRAWER chi tiết lô ngay trên danh sách; URL giữ `/shipments`.
  Bảng chi tiết container (giới hạn theo khách + số tham chiếu của lô) vẫn
  tới được từ chân drawer (nút "Mở bảng chi tiết container") → không mất
  đường sửa nhà máy theo từng container. Tên truy cập của ô đổi theo hành vi
  ("Xem nhà máy theo từng container" cho FCL, giữ nguyên "Sửa ô khách hàng và
  nhà máy" cho LCL).
- **SIL-701 — cột NGÀY chốt debit không cắt chữ.** Đo trước fix:
  `td.debit-col--date` `clientWidth 96` vs `scrollWidth 100` → "01/11/2026" bị
  cắt mất số cuối. Track cứng 96px không đủ cho tick chọn dòng (13.2px) +
  "04/11/2026" (74.3px) + padding (20px) = 109.5px → track 116px, offset sticky
  của cột lô 130px → 150px. Nhãn tiền thiếu ("Thiếu tổng thu") giờ WRAP thay
  vì bị cắt; số tiền vẫn không bao giờ xuống dòng.
- **SIL-717 — "Thêm container" ở drawer Tổng quan CUS theo luật copy-trừ-2-trường
  (SIL-180, card gốc `221026173728`).** Drawer có nút "Thêm container": dòng
  mới copy dòng NGAY TRÊN (trọng lượng, thể tích, tuyến, nhà máy, cảng
  nâng/hạ, ngày giờ đóng trả), SỐ CONT + LOẠI CONT để TRỐNG cho người nhập —
  loại cont gửi `null` tường minh để server không tự copy loại cont của lô,
  còn trọng lượng/thể tích gửi tường minh vì server không kế thừa cargo
  metrics. Luật nằm ở module thuần DÙNG CHUNG `features/shipments/containerCopyLaw.ts`
  (chủ sở hữu duy nhất: cặp trừ, tập field copy, và "dòng ngay trên" = dòng
  cuối) + form dùng chung `features/shipments/ContainerAddForm.tsx`;
  `cusContainerAdd.ts` chỉ là adapter wire của CUS, đi qua
  `POST /shipments/cus-workspace/:id/containers` (đã có sẵn).
- **SIL-700 — đã sửa ở base** (`0e0079b2`): /advances không còn nhãn "PHÊ DUYỆT
  TẠM ỨNG", nút là "Xác nhận giải ngân tạm ứng" (luồng không đổi).

Evidence: `qa/2026-11-07-lane-r4/` — UI DRIVEN: "Chi tiết" mở drawer + URL
giữ /shipments; ô định danh FCL mở drawer, KHÔNG điều hướng /shipments-detail;
form "Thêm container" để trống số cont + loại cont, prefilled trọng lượng 5.000
kg từ dòng trên; sau khi thêm, DB `shipment_containers` có dòng mới
`2228|SILU9865030||5000.00||6|` (container_type_id NULL — loại cont TRỐNG,
cargo_weight_kg 5000.00 + route_id 6 copy đúng dòng trên; dòng test được
driver xoá sau khi chụp bằng chứng); mọi ô NGÀY của chốt debit
`scrollWidth == clientWidth` ở 390/768/1440; /advances chỉ còn nhãn "Xác nhận
giải ngân tạm ứng".
Gates: FE vitest scoped + toàn bộ · FE tsc 0 · lint 0 error · `make build` ✓.
Regression: `testplan/2026-11-07-lane-r4-sil699-700-701-717.md` (R4-01..R4-04).

## 2026-11-04 — fix(economics): SIL-676 r4 + SIL-638 TC3-T3 (id 783/742) — economics cặp hết null lặng: lương/chưa-cấu-hình được ghi thành giá trị tường minh, VETC record 1 lần/cặp có marker lý do

QA pair 30 trên staging e9afda3f (trips 324/325, verdict comment 3832/3833):
OS-PAIR record + costBreakdown + section Chi phí chuyến đã PASS, NHƯNG
driverSalary null cả 2 chân, VETC 0 cả 2 chân, tollOnceLeg null, header
'Chi phí 0'.

- **Root cause** — mọi đường hoàn thành (driver close, POD close, điều vận
  governed close, routine close) ĐÃ chạy materializer của wave-7; cổng no-op
  r3 (`!salary.applied && costDelta === 0`) bỏ qua ghi khi staging chưa cấu
  hình lương nào (route 6 `tolls_stations` null, không setting phụ phí,
  driver chưa có base_salary), và `pairSettlementEconomics` trả
  `tollOnceLeg: null` im lặng cho route không trạm. Local PASS trước đó vì
  mirror đã cấu hình đủ.
- **R10 lương hết null** — `completionEconomicsWrite` (pure): trường chưa có
  giá trị luôn được ghi bằng số luật tính, kể cả 0 (D02: zero tính toán là
  giá trị, null là khoảng trống); stored/governed vẫn thắng; idempotent. Trên
  staging cấu hình đủ: chân 1 = base/26×ngày công, chân 2 = phụ phí
  `salary.pair_surcharge_kep`. (S676-R10)
- **R11 VETC record luôn có** — route có trạm: amount theo cấu hình, không
  nhân đôi; route không trạm: amount 0 + `tollZeroReason:
  'route_chua_cau_hinh_tram'` trên settlements + driver detail, note kèm cảnh
  báo 'Route chưa cấu hình trạm thu VETC — cần nhập để tính'; reconciled
  claim tài xế vẫn thắng và không mang marker. (S676-R11)
- **FE** — section Chi phí chuyến hiện cảnh báo cạnh dòng VETC khi route
  chưa cấu hình trạm (twin constant `VETC_ROUTE_UNCONFIGURED_WARNING`), 0
  CSS mới.

Evidence: qa/2026-11-04-econ-r4/ (pair 37 shape-staging: salary 0 tường minh
+ marker; pair 40 configured: 384.615/200.000 + VETC 110.000 1 lần + header
tổng ≠ 0 + ledger 2 chân; UI DRIVEN 390px 13 PASS/0 FAIL). Gates: BE unit
full 914/914 · scoped 37/37 · FE vitest driver 89 · FE tsc 0 · lint sạch mọi
file đụng (1 tsc error pre-existing tại base, file lane 679 — xem README).
Regression: testplan/2026-11-04-sil676-r4-vetc-salary.md (S676-R10/R11).

## 2026-11-04 — fix(pricing): SIL-676 round-2 (id 783) — snapshot nối giá từ bảng giá dù catalog thiếu lớp xe nền, revenue chuyến hết NO_CARGO_TYPE, /api/settlements đọc được cho admin

QA round-3c trên 386477c2 CONFIRM round-1 đúng 2 phần (/api/pricing
3.800.000 ✓; settlements UI redirect ✓) nhưng còn đúng 2 lỗi: cặp KẸP mới
(pair 25, trips 292/293) snapshot rateTermsId=1 ✓ mà pricingTableId vẫn 0 +
mọi amount 0/null + driver "Chi phí 0", và GET /api/settlements 403 CẢ 3 ROLE
kể cả admin.

- **R6 engine khỏi cần catalog lớp xe** — staging `vehicle_size_classes`
  không có dòng CONT20/CONT40 trần (mirror prod; local seed có 2 dòng nên
  round-1 pass local fail staging): engine cũ hard-return MANUAL
  pricingTableId=0 ngay ở gate catalog, TRƯỚC khi đọc bảng giá. Giờ Step 2
  đọc MỘT lần cả lane và chọn qua pure selection law: dòng keyed của lớp
  được hỏi → lớp nền (kế thừa card _58) → dòng general → GIÁ ĐẦU BẢNG; dòng
  đầu tiên tìm thấy thắng (giá 0 = statement của operator, dừng chain).
  Catalog lớp xe không còn được đọc — norm lookup vốn đã khóa theo CODE
  family. Provenance note ghi đúng nguồn giá (kế thừa / dòng chung / đầu
  bảng). (S676-R6)
- **R7 revenue chuyến nối bảng giá** — dispatch issue không gửi cargoType:
  trip-create cũ rơi vào MANUAL "Chưa có loại hàng" (NO_CARGO_TYPE) nên
  revenue=0 vĩnh viễn (cả pair 25 staging lẫn pair 29 local). Chuyến
  container-keyed thiếu cargoType giờ seed revenue từ bảng giá qua cùng
  pure law /api/pricing — selector là pricingRateKey của điều độ, thiếu thì
  map từ code loại cont (20DC→CONT20 như snapshot), KHÔNG dùng
  containerTypeId (sheet không khóa theo id xe). Chuyến thường giữ nguyên
  hành vi NO_CARGO_TYPE. (S676-R7)
- **R8 alias /api/settlements đúng policy** — round-1 gắn OPS_ONLY cho alias
  nên admin bị 403. Alias giờ gộp hai policy đọc đã tồn tại: OPS → self list
  (policy của /api/ops/settlements), ADMIN → full list (policy của
  /api/ops/admin/settlements); role khác giữ 403 như /api/ops/settlements.
  Route gốc không đổi. (S676-R8)

QA local (qa/2026-11-04-sil676-r2/), lane shaped như staging (soft-delete
CONT20/CONT40 trong vehicle_size_classes, chạy xong restore): cặp KẸP mới
pair 32 (trips 1271/1272, 2 chân CONT20 21t route 6): snapshot AUTO
3.952.000 = 3.800.000 × 1.04, rate_terms_id=1, pricing_table_id=33 CẢ 2
CHÂN; revenue 3.800.000/chân; VETC 110.000 chân 1, chân 2 tollCost 0 +
tollDeduction 110.000; lương 192.308 cơ bản chân 1 + 200.000 phụ phí Kẹp
chân 2; driver earnings LIVE. Before staging (read-only): 4 role đều 403;
after local: admin 200 full list, OPS 200 self-scoped, DISPATCHER/CUS/
DRIVER 403, route gốc OPS 200/admin 403. BE unit full 842/842, backend
tsc 0; round-1 pins giữ xanh (/api/pricing 3.800.000/4.000.000, SPA
redirect sweep). Chi tiết: testplan/2026-11-04-sil676-r2-snapshot-settlements.md.

## 2026-11-04 — fix(pricing): SIL-676 (id 783) — pricing lookup bỏ qua bảng giá keyed: /api/pricing trả giá đầu bảng, snapshot giữ trace id thật, /settlements có route thật

Lookup/linkage hỏng (engine TỒN TẠI, không phải thiếu engine): bảng giá
keyed-only (CONT20/CONT40/tấn…) cho customer × route khiến mọi caller KHÔNG
gửi selector nhận 0, snapshot đổ lỗi "chưa cấu hình" dù terms tồn tại, và
cặp /settlements 404 cả API lẫn SPA.

- **R1 bảng giá keyed** — `resolveTablePrice` chọn qua pure law mới
  `pricing-table-selection.ts`: selector tường minh (containerTypeId /
  pricingRateKey) vẫn exact-match-or-manual (thiếu 15T vẫn 0, không đoán
  chéo hạng); caller KHÔNG selector → dòng general khi có, còn không thì GIÁ ĐẦU BẢNG
  (latest effectiveDate, id nhỏ nhất = CONT20 3.800.000 cho lane 1×6).
  consumers: `GET /api/pricing` + seed revenue khi tạo chuyến
  (trip-create/shipment-shared). (S676-R1/R2/R5)
- **R2 trace id thật** — engine chỉ còn đúng MỘT lối throw 404 (thiếu điều
  khoản cước); thiếu loại xe / định mức dầu / kỳ giá dầu giờ trả MANUAL giữ
  nguyên rateTermsId/pricingTableId/fuelNormId đã resolve + formulaText đóng
  băng lý do cụ thể — snapshot không còn tự đóng dấu "khách × tuyến chưa
  cấu hình" khi terms có thật.
- **R3 VETC dispatch linkage** — trip-create snapshot `tolls_stations` từ
  tuyến khi caller không gửi (dispatch issue không có field tolls); figures
  update GIỮ snapshot đã lưu khi caller bỏ trống — VETC của lô phát lệnh
  hiện được trên mọi surface economics thay vì 0 vĩnh viễn.
- **R4 /settlements** — backend mount alias `GET /api/settlements`
  (settlementsListAliasRoutes, cùng gate OPS_ONLY + self-scoping như
  `/api/ops/settlements`); SPA `/settlements` redirect theo role tới surface
  có thật (OPS → /ops/wallet, CUS → /shipments-debit, DRIVER →
  /my-payslips, DISPATCHER → /dispatch, CUSTOMER portal → portal shipments,
  office trio → /advances?view=settlements) — không tạo page mới.

QA local (qa/2026-11-04-sil676/): before/after HTTP (0 → 3.800.000;
404 → 200), cặp Kẹp mới 2 chân CONT20 route 6: snapshot AUTO
3.952.000 = 3.800.000 × 1.04 với rate_terms_id=1 + pricing_table_id=33,
VETC 110.000 chân 1 + khấu trừ 110.000 chân 2 (VETC 1 lần/cặp), lương
384.615 cơ bản chân 1 + 200.000 phụ phí Kẹp chân 2 (app_settings
salary.pair_surcharge_kep), driver /my-earnings hiện 784.615 đ.
BE unit full 840/840 + FE vitest green; gates chi tiết trong qa/.

## 2026-10-30 — fix(ux): SIL-599 (id 699) — /debt tách bạch "tuổi nợ" và "quá hạn hợp đồng", band hết nháy số liệu

QA Glint: `/debt` tự mâu thuẫn với chính nó và với chi tiết — pill "2 quá hạn",
dòng "Nợ quá hạn / 6 ngày", nhưng band "0 ₫ · 0 KH quá hạn" mọi băng và
`/debt/:id` ghi "Còn nợ trong hạn" 100% ở CHƯA ĐẾN HẠN. Nhãn band "QUÁ HẠN
1–30…" khoác lên dữ liệu TUỔI NỢ (cắt 0–30/31–60/61–90/trên 90 — ruling 29/10);
thẻ "Trong hạn" nháy giá trị trung gian (4.796.430 → 4.972.918 → 5.500.000 ₫)
rồi mới chốt.

Fix (pattern A — webchat gemini 30/10: "không thể đánh tráo bản chất kế toán…
Tách biệt rõ hai khái niệm"; pattern B gộp nhãn sẽ mất tín hiệu cảnh báo nợ xấu):
- C1 band + grid chi tiết đổi nhãn "TUỔI NỢ 0–30 / 31–60 / 61–90 / trên 90
  ngày" (`AR_AGING_RANGES` mới trong `components/debt/aging.ts`); nhãn AP giữ
  nguyên — re-anchor AP là ticket riêng (out-of-scope note SIL-580).
- C2 chữ "quá hạn" chỉ còn ở KPI quá hạn hợp đồng (chip "N quá hạn", trạng thái
  "Nợ quá hạn", cột "Quá hạn N ngày"); tooltip giải thích cả 2 mặt trên cả 2
  trang (tuổi nợ = số ngày từ ngày ghi nhận; quá hạn = hạn xử lý → hạn gốc,
  không có hạn thì đến hạn tại ngày ghi nhận).
- C3 pill `/debt/:id` khớp danh sách: "Còn nợ quá hạn · N ngày" / "Còn nợ trong
  hạn" / "Đã thanh toán đủ" — N lấy CHÍNH `maxOverdueDays` của dòng khách trên
  endpoint aging (giống hệt cột "Quá hạn N ngày"); fallback cold-load tính qua
  `calendarDaysPastDue` trên unpaidTrips (cùng due-date authority, domain hẹp
  hơn — review F1).
- C4 band hiện "—" khi totals chưa tải (pattern band /payables card 071026141620),
  figure hiện giá trị cuối ngay — bỏ count-up 0 ₫ trung gian.

Tests: `DebtListPage.band.test.tsx` (C1 nhãn, C2 "quá hạn" chỉ ở chip + tooltip
title pins, C4 "—"/không count-up), `debt-payable-aging.test.tsx` (C1 grid AR đổi
nhãn / AP giữ nguyên, C3 pill 3 trạng thái + tooltip pins). Sửa pin lạc hậu:
`DebtListPage.filters.test.tsx` (cột share "Tuổi nợ 31–60 ngày"). Case:
`testplan/2026-10-30-sil599-debt-labels-tuoi-no.md`.

## 2026-10-30 — fix(ux): SIL-597 (id 697) — ô "Ngày giờ đóng trả" trong bảng Thông tin hàng value-first, hết lộ khung input

QA Glint: cột NGÀY GIỜ ĐÓNG TRẢ của từng container trên `/shipments/new`
hiển thị trực tiếp 2 khung nhập liệu (HH:mm + DD/MM/YYYY) trong ô, khác cột
SỐ CONTAINER bên cạnh (nhãn + giá trị, không lộ khung input).

Nguyên nhân: ô này là host duy nhất còn bật mode `alwaysVisible`
(`--persistent`) của ShipmentContainerCell — CSS mode này `display:none` lane
display và ép editor opacity 1 mọi lúc.

Fix: bỏ `alwaysVisible` (prop + class + rule CSS `--persistent` — clean
cutover, không còn consumer). Ô đi theo đúng value-first reveal contract của
các ô cùng bảng: trạng thái nghỉ = nhãn (`data-label "Ngày giờ đóng trả *"`)
+ giá trị `formatContainerAppointment` ("HH:mm DD/MM/YYYY") hoặc placeholder
"Chọn ngày giờ"; kích hoạt ô → editor datetime hiện ra (focus vào segment).
Mobile ≤620px giữ nguyên phone-record rule (editors shown continuously).

Tests: `ShipmentCreateWorkspace.appointment-display.test.tsx` (C1–C4: nghỉ
hiển text + không `--persistent`; activate đưa focus vào editor; giá trị sau
nhập đọc được trong display lane; CSS contract editor ẩn mặc định + reveal,
không còn rule forced-frame). Sửa pin lạc hậu: `ClerkShipmentCreatePage.test.tsx`
(assert `--persistent` → assert display lane "09:30 20/08/2026"),
`invalid-required-paint.test.tsx` (bỏ nhánh `--persistent` chết trong helper).
Case: `testplan/2026-10-30-sil597-appointment-cell-value-first.md`.
Gates: scoped FE vitest 559/559 (67 files) · `tsc -b` exit 0 · `make build`
exit 0 · QA-26 full FE suite 5.890/5.892 — fail xoay vòng giữa 2 lần chạy
trên cùng source (numeric-identity.styles.test.ts đòi `dist/assets` của build;
các fail còn lại đúng contention class ghi trong vitest.config.ts QA 26 note,
retry isolated/solo đều xanh, host load 32). Log `qa/2026-10-30_sil597_*.log`.
Review độc lập (code-reviewer 30/10, diff chung SIL-597+599): 0 finding cho
phần SIL-597.

## 2026-10-30 — fix(cus): SIL-595 (id 695) — drawer CUS render giờ hẹn đóng/trả theo ICT (GMT+7), không còn lệch 7 giờ

QA Glint: cột "Đóng / trả" và "Lịch cont" của drawer CUS (`CusLotView`) hiển
thị giờ hẹn lệch 7 giờ so với giá trị nhập (ví dụ nhập 14:30 → hiện "07:30").

Nguyên nhân: `formatTimeShortDate` cắt chuỗi naive trên regex không anchor —
khi `customerAppointmentAt` là instant (`toISOString()`, hậu tố Z), formatter
lấy thẳng chữ số UTC rồi ghép "ICT" nhãn, tạo ra giờ sai + nhãn sai.

Fix: formatter nhận diện zone suffix (Z/±HH:MM) → render wall-clock ICT,
không đổi fallback naive. Theo đúng pattern sẵn có
(`driver-trip-model.formatDateTime` đã instant-aware từ trước). Sweep audit:
các formatter naive còn lại đều được feeding giá trị naive hoặc convert trước
— class lỗi đóng tại shared owner.

Tests: `CusLotView.appointment-tz.test.tsx` (113 dòng) — 3 pin đỏ→xanh
(instant Z render ICT, naive fallback giữ nguyên, "Lịch cont" line đúng);
`shipment-operations.test.ts` +C2b (naive có giây giữ contract; offset '+0000'
vẫn là instant — review finding 4); scoped 8→9 green.
Case: `testplan/2026-10-30-sil595-drawer-appointment-utc.md`.
Review độc lập (code-reviewer 30/10): regex nhận diện zone mở rộng
`[+-]\\d{2}:?\\d{2}` (colon-less offsets) — fix forward trong commit này.
Provenance: formatter fix + tests land qua fleet salvage auto-commit `ca9dedd1`
(append-only); commit này mang attribution + review fix + UI evidence.

## 2026-10-30 — fix(cus): SIL-594 (id 694) — giá trị vừa lưu hiển thị ngay sau save + API transport no-store chống stale read-after-write

QA Glint (build c2d740c5): lưu ô SỐ TỜ KHAI trên /dispatch-detail xong ô vẫn
hiện giá trị cũ; chỉ khi tải lại trang / tìm kiếm lại mới thấy giá trị mới
(cùng họ triệu chứng với drawer Chi tiết container / xóa container — SIL-555).
Người dùng có thể tưởng lưu thất bại và lưu trùng.

Nguyên nhân (evidence 30/10 — local c2d740c5, chromium + webkit, dev + prod
bundle, backend cùng commit): backend write-commit-read hoàn toàn tươi (probe
API ngay sau write trả giá trị mới trên cả 3 endpoint); wiring FE đúng
(`onSaved` → `refresh` → refetch → setItems, requestId guard). Khe hở thật:
(a) ô hiển thị 100% từ row prop nên giá trị vừa lưu chỉ xuất hiện SAU refetch;
(b) transport GET không khai báo cache policy (`cache:'default'`, response
không Cache-Control) — refetch cùng URL sau write có thể bị browser session
cache (Safari/WebKit) hoặc proxy trung gian replay bytes cũ; đúng cơ chế
"reload/re-search là hết stale" (reload = revalidate, search = đổi cache key).

Fix (một nguồn sự thật — "giá trị vừa lưu là sự thật hiển thị"):

- **Transport** (`lib/api/client.ts`): mọi API request mang `cache: 'no-store'`.
- **Server** (`middleware/api-no-store.ts`, mount trên `/api`): mọi response
  API trả `Cache-Control: no-store` — chặn proxy/browser cache end-to-end.
- **Cell** (`DispatchDeclarationCell`): save-echo từ chính kết quả save server
  đã xác nhận — ô hiện giá trị vừa lưu NGAY, tự xóa khi row prop mang giá trị
  khác (refetch/external value luôn thắng); đổi row thì echo không rò sang.

Tests: `api.test.ts` pin `cache:'no-store'` + download GET ·
`DispatchDeclarationCell` 3 pin SIL-594 (hiện ngay sau save, clear → «Chưa có
tờ khai» ngay, server value thắng khi refetch land) + 3 lifecycle pins (C5
double-save race, C6 row-swap leak, C7 external wins) + contract update
assertion seed editor theo giá trị vừa lưu · BE unit `api-no-store` (header +
next + wiring scan mount trước mọi route). Red-at-base → green.
Review độc lập (code-reviewer 30/10, 6 findings): echo key cả 2 giá trị bị
thay (rapid re-save), guard echo theo rowKey chống leak sang row đổi, 3
lifecycle pins, wiring scan, download GETs no-store — tất cả fix forward trong
commit này.
Provenance: phần lớn code land qua fleet salvage auto-commit `ca9dedd1` +
fixture `c6853cce` (agent idle giữa các gate run — append-only, không rewrite);
commit này mang attribution ticket + review fixes + UI evidence.
Evidence: `qa/2026-10-30_sil594_*` (driver log + screenshots + API identity).

## 2026-10-28 — fix(cus): SIL-548 (id 615 QA-FAIL round 3) — editor «Sửa cước thu khách» prefill từ giá trị ĐÃ LƯU + khóa editor trên lô ĐÃ ghép

QA Glint (comment 2360, build 3b2c3bd8): BKS save PASS (không đụng). Hai lỗi:

1. **Prefill sai (regression)** — lưu Xe 5T + 1.600.000 thành công (row +
   /shipments-debit DOANH THU đúng) nhưng mở lại editor: ô giá TRỐNG (cả sau
   reload), cùng session còn hiện class CŨ (Xe 10T). Root cause: editor seed
   từ `row.revVehicleClassCode` (row cache cũ — cùng session chưa refetch) và
   giá nhập tay KHÔNG CÓ nguồn seed nào (`useState('')` cứng) — cả wire lẫn
   save-response đều không được đọc lại.
2. **Lô đã ghép vẫn sửa được** — K1K42452354 «Ghép (2/2)» mở editor sửa được
   toàn bộ, không hint tách nhóm. Root cause: lock đọc `revGroupId` trên row;
   wire Chi tiết lô hàng KHÔNG mang `costGroupId` nên lô ghép chiều TRẢ đọc
   như chưa ghép; unit pin cũ tiêm thẳng field vào fixture nên không bắt được.

Fix (một nguồn sự thật — "editor luôn seed từ dữ liệu đã lưu mới nhất"):

- **Wire** (`shipmentCusContainerFlatRowSchema` + `buildLotFlatRow`): row mang
  thêm `costGroupId` (nhóm ghép chiều trả) + `revFreightManual` (giá nhập tay
  ĐÃ LƯU — đọc qua kênh tiền settlement (`loadRevManualPriceByLot`,
  `revManualPrice` trong `lcl-effective-freight`): note vocabulary
  `isRevManualPriceNote` phân biệt giá nhập tay vs auto-trace; null = auto →
  ô giá trống «Bỏ trống = tự tra»). Assembly kênh snapshot TRÍCH từ debit
  summary vào `revenue-override-read.service` (`loadFreightSnapshotChannelByLot`)
  — 1 luật đọc dùng chung, không kênh song song.
- **Editor** (`LotRevFactsEditor`): seed class từ override-aware code + giá từ
  `revFreightManual`; save response (`freightManual`/`vehicleClassCode`) ghi
  vào self-healing map (luật plate editors) nên reopen CÙNG SESSION thấy giá
  trị vừa lưu; dirty = thay đổi so với seed (prefill không tự trang bị Lưu);
  xoá giá + Lưu = «Bỏ trống = tự tra» (gửi lại class hiện tại để BE tra lại).
- **Lock** (`revOutputGroupLock` — dùng chung Chi tiết + /shipments-debit
  strip): lô đã ghép BẤT KỲ chiều nào (rev «Ghép thu» hay cost «Ghép») →
  editor khóa + hint tách nhóm (Hủy ghép) trước.

Tests: `ShipmentContainerLedger.sil548-rev-facts` (fixture parse qua wire
schema thật + 4 pin mới: reopen cùng session, prefill sau reload, auto-trace
trống, clear-to-auto; case lock mở rộng cả 2 chiều nhóm) · `DebitLotLclFacts`
+1 pin cost-group · BE unit `sil548-rev-prefill-lock` (note vocabulary +
channel precedence + wire source pin) · pin `lcl-unmerge-revert-r39` theo
assembly đã trích. Regression: `testplan/2026-10-28-sil547-548-549-cus-gop-hang.md`
(REG-SIL548-REV-PREFILL, REG-SIL548-GROUP-LOCK).

Not covered: strip /shipments-debit giữ luật prefill riêng («giá bị tiêu khi
lưu») — chưa nối `revFreightManual` vào wire debit; UI DRIVEN rung 3 do QA
retest trên staging.

## 2026-10-28 — fix(driver): SIL-535 chặn mã chuyến lọt lên app lái xe (copy thông báo + tên tệp e-POD)

SIL-535 (ruling PRD ManHinhLaiXe §3.1, card 261022201006c): "Mã chuyến KHÔNG
hiển thị trên app lái xe — danh sách lẫn chi tiết lệnh… chuỗi mã thô
(`TRP-…`, `SHP-…`) không hiển thị. Field mã giữ nguyên ở DB và API payload."

`6a633ed6` (22/10) đã gỡ dòng "Mã chuyến" khỏi thẻ lệnh + lưới chi tiết và
`56f0a775` (27/10) xác minh thẻ lệnh sạch. Sweep toàn driver surface của lane
này tìm ra 2 KHE còn lại, cùng thuộc ruling (chuỗi mã thô lọt lên màn lái xe):

- **Khe A — copy thông báo (bell + /notifications)**: stripper cũ
  (\`/\\s*TRP-\\d{6}-\\d+\\s*/g\`) chỉ khớp shape chuẩn \`TRP-YYYYMM-NNNN\`.
  Backend ghép message thô từ \`trip.tripCode\` (\`trip-command.service.ts:62\`,
  \`dispatch-planning-utils.service.ts:471\`,
  \`adjustment-governance.service.ts:532,593\`), còn DB mang nhiều shape khác
  (audit 21/10 \`testplan/2026-10-21-req07-tripcode.md\`: \`TRP-YYYY-MM-NNNN\` từ
  \`seed-dashboard.ts\`, legacy \`TRP-C12-53-…\`, \`CN-…\`, \`BULK-TR-…\`) — shape
  nào không khớp regex lọt NGUYÊN VĂN vào copy driver đọc được.
- **Khe B — tên tệp e-POD**: \`backend/src/seed/seed-trips.ts:550\` đặt tên tệp seed
  = \`\${trip.tripCode}-\${fileType}\`; \`TripPodSubmission.tsx\` render
  \`file.originalFileName\` thẳng vào text + \`aria-label\` + \`alt\` + tên file tải
  xuống (\`link.download\`) → mã nội bộ lọt lên màn lái xe.

Fix: module mới \`frontend/src/lib/internalCode.ts\` — owner DUY NHẤT của "chuỗi này là
mã nội bộ" (nhận diện + strip mọi shape; \`CN-\` phân biệt mã với "Lô CN-09" trong
địa chỉ bằng nhóm dash-digit). Consumer: \`notificationText.ts\` (copy thông báo),
\`TripPodSubmission.tsx\` + \`DriverTripPodPage.tsx\` (tên tệp e-POD + toast).
UI-only — DB + API payload GIỮ NGUYÊN field mã; màn desktop/điều phối/kế toán
GIỮ NGUYÊN hiển thị mã (không đụng).

Gates: lint 0 lỗi · tsgo -b 0 lỗi · FE scoped 367/367 · FE full 5647 (25 fail
PRE-EXISTING ở \`ShipmentDebitPage*\` — lane SIL-538, đã verify KHÔNG LIÊN QUAN:
cùng 25 fail khi stash sạch trên \`origin/main\`) · \`make build\` EXIT=0.
UI DRIVEN @390px (rung 3, driver \`dvthuc\`, \`qa/2026-10-27_sil535-trpcode/\`):
\`/notifications\` + \`/my-trips/:id/pod\` before → FAIL (mã lộ) → after → PASS
(16/16 assertion, exit 0).

## 2026-10-24 — fix(lcl,dispatch): QA R39 residuals — FB-138 xe tải rule, FB-127 field order, FB-141 BKS clear, FB-145 unmerge rate revert

4 card QA R39 retest (231026162327 / 231026163927×3, testplan/cases/
case-QA-2026-10-23-fb1*.md; artifacts qa/2026-10-24-gomhang-r39/). Design
direction 24/10 (Gemini consult + Untitled UI PRO, chủ duyệt).

- **FB-138 dropdown Loại xe có Xe tải**: các lớp xe tải 1.25T…15T chỉ sống
  trong DEMO seeder dev/staging — staging prod-mirror (chạy migration) không
  có ⇒ dropdown chỉ 4 options Cont. Migration mới `20261024090000_lcl_truck_
  tonnage_classes.sql` hội tụ catalog (idempotent, cùng pattern card58). Dropdown
  Loại xe (ĐV Gán xe nhóm · CUS Gộp xe thu khách · strip per-lot) render
  grouped menu 2 section header "XE TẢI (TẤN)" / "CONTAINER" (RAC ListBoxSection,
  KHÔNG segmented). Đang giữ Đội xe nội bộ mà đổi sang lớp xe tải ⇒ reset nhà xe
  + warning dưới field (không giữ ID mồ côi).
- **FB-127 Số Bill/Booking TRƯỚC Hình thức XNK** (TIEPVU-21, thắng card
  261023093200): "Nhận diện lô" chia 2 cụm divider — "Chứng từ & định danh"
  (Khách hàng · Bill/Booking · Hãng tàu · tờ khai) / "Phân loại nghiệp vụ"
  (Hình thức XNK · Tuỳ chọn). Gate blNumber XOR bookingRef giữ nguyên. Rule
  ghi docs/prd/TaoMoiLoHang.md: thứ tự field chốt theo luồng chứng từ giấy,
  đổi cần approval Lead Ops.
- **FB-141 BKS báo khách để trống = hợp lệ**: schema cho ''/null qua (service
  normalize `|| null` — clear ⇒ fallback BKS thực); FE gửi null khi trống,
  placeholder ghost = BKS thực, hint "Mặc định dùng BKS thực tế nếu để trống".
  Sweep sibling: Phân bổ nhà xe (ĐV) clear BKS ảo giờ cũng gửi null.
- **FB-145 Tách nhóm hoàn cước per-lot**: BE gỡ `revVehicleClassId` của nhóm
  khỏi mọi lô khi tách CẢ NHÓM (flow Tách nhóm CUS; survivor unmerge-theo-lô
  giữ luật C-1) + response trả `vehicleClassId` cho nút [Hoàn tác]. Read rule
  gom về MỘT pure helper `lcl-effective-freight.ts`: citation nhóm
  ("chờ định giá lại", member-zero tail) trên lô ĐÃ TÁCH đọc "Chưa xác định",
  không bao giờ in 0₫ stale (cả debit summary lẫn chốt-debit Kế toán). FE:
  invalidate + skeleton cell cước tới khi bảng mới về; toast "Đã tách nhóm
  cước thành công" + [Hoàn tác] sống ~6.5s re-merge đúng thứ tự + loại xe.

Gates: BE unit 338 pass (`lcl-unmerge-revert-r39.test.ts` mới — pure rule +
wire + source pins), FE full 5542 pass, tsc BE/FE 0, lint 0, `make build` OK,
Playwright before/after 2 phase 0 fail (rung 3, artifacts kèm folder).

GP-03 sweep (audit £100, 24/10 chiều): **xóa ô "BKS báo khách (ảo)" khỏi
dialog "Phân bổ nhà xe" của ĐV** (spec 23/10 §1 — violation sót sau khi
exclusion zone master-plan hết hiệu lực): payload ĐV giờ chỉ
`{shipmentId, actualTruckNo}`; billing của CUS giữ nguyên qua lần write ĐV
("omitted ⇒ untouched"). Test absence theo pattern AssignTruckGroupDialog +
rung-3 driver `qa/scripts/2026-10-24-gp03-sweep.mjs` (0 fail). Auto-copy
ảo↔thực phía ĐV bỏ hẳn (auto-copy logic chỉ còn ý nghĩa phía CUS).

## 2026-10-23 (chiều 2) — fix(lcl,dispatch): gomhang hygiene — CUS bar tấn/CBM, tag gọn, dọn BKS ảo sót, 400-path UI, card status/touch polish

Các dòng còn lại sau wave 60d0c576 (testplan/2026-10-23-gomhang-polish.md,
GP-01…GP-06). Không đụng `pages/MasterPlanPage*` + `features/dispatch/
master-plan/*` (lane khác sở hữu).

- **GP-01 CUS bar mang tổng tấn/CBM như bar ĐV**: wire `shipment-debit-summary`
  thêm `cargoWeightKg`/`cargoVolumeCbm` (shared schema + BE read-side, cùng cột
  dispatch grids đọc); bar CUS nay in «Đang chọn N lô: Tổng X tấn | Y CBM —
  Lô 1 giữ 100%…» — thành phần không lô nào có số liệu thì BỎ khỏi câu (không
  bịa 0). Đóng deviation (a) của wave trước.
- **GP-02 tag "Ghép thu cước cùng Lô 1" gọn**: `shipment-debit-row__freight-note`
  (desktop row + phone card) 1 dòng, truncate + `title` = toàn văn — nghĩa theo
  wire giữ nguyên (không đổi text); strip NHÓM GHÉP (`debit-lot-lcl-facts__groups
  em` "Ghép cùng Bill X") cùng luật 1 dòng + tooltip.
- **GP-03 hết "BKS báo khách" trong dialog ĐV**: bỏ ô + state + auto-copy +
  `billingTruckNo` khỏi payload ở `LclGroupTruckEditDialog` (Đổi BKS nhóm) và
  inline edit badge menu/row menu `DetailedPlanGrid` («Đổi nhà xe/BKS») — chỉ
  còn BKS thực; validation «sửa BKS thực trước khi lưu». Grep toàn
  `features/dispatch`: các hit còn lại là comment luật (AssignTruckGroupDialog)
  hoặc read-only display (`LclGroupTruckLine` "Ảo:", tooltip badge "Báo khách
  X" — spec §1 cấm NHẬP ở ĐV, không cấm hiển thị); `DispatchAllocationLclDialog`
  (master-plan) còn ô BKS báo khách — để lane đó sửa (out of scope).
- **GP-04 đường server-error gộp CUS khác-KH không im lặng**: gate cùng-KH siết
  đúng luật BE (1 customerId KHÁC NULL duy nhất — lô `customerId` null cũng là
  conflict như `findRevCustomerConflict`, chặn TRƯỚC khi gọi API — guard nằm ở
  CẢ `submit()` lẫn `isDisabled`, hết double-click race); BE 400 → inline
  `role=alert` + error toast (footer line một mình trôi khỏi viewport phone),
  dialog giữ nguyên cho retry.
- **GP-05 card mobile status badge**: chip trạng thái 1 dòng (max-width 42% +
  ellipsis, table giữ wrap cũ qua element-level rule), `title` = nhãn đầy đủ
  (StatusText thêm prop `title`), giữ ≥8px tới nút ⋯ (badge co trước).
- **GP-06 touch target ⋯/tick ≥44px mọi card**: trigger ⋯ `min-width/min-height:
  44px` + `flex-shrink: 0` + wrapper `flex: none` (token `--control-touch-h`
  đang 40px — sàn 44px riêng cho tap target trên card); tick = button 44px, hộp
  vẽ 18px chuyển sang `::before` — gồm compact merge-mode head (đầu card thêm
  tick) và tick FCL dim.
- QA rung 3 (`qa/2026-10-23-gomhang-polish/`, driver `qa/scripts/
  2026-10-23-gomhang-polish.mjs`, 390px, READ-ONLY — DB groups trước/sau
  identity): GP-01 bar đúng số liệu wire («Tổng 2,214 tấn | 9,002 CBM» từ lô
  106+107), GP-05 badge gap 8px/1 dòng/title + ⋯ 44×44, GP-06 tick 44×44 cả
  enabled lẫn dim. Gates: root lint 0 · be tsc 0 · be tests · fe tsc -b 0 ·
  fe tsgo -b 0 · FULL FE green (sau `make build`) · make build 0.

## 2026-10-23 (chiều) — feat(lcl,dispatch): FE gộp hàng on-demand — toggle+checkbox+floating bar + popup ĐV 4 trường + CUS gộp thu 3 trường (spec 23/10, cards 231026123901/902/903)

Wave FE của spec 23/10 (BE đã live 71f1468b) — phủ lên nền grid redesign
23/10 (cards <640px + table min-width), không phá layout mới.

- **Card 231026123901 — UI on-demand**: cột CHỌN mặc định ẨN trên cả ĐV (Kế
  hoạch Tổng quát + Chi tiết Xe) và CUS (Chi phí – Quyết toán); nút
  `[📦 Gộp hàng]` (secondary/outline, `LclMergeModeToggle` house token) trên
  thanh Filter bật mode — nút đổi `✕ Thoát gộp hàng`, hiện cột CHỌN đầu bảng
  (ĐV: chỉ dòng LCL tick được, dòng FCL dim/disable; CUS: mọi dòng tick được
  vì tick phục vụ cả xuất Debit Note — gộp vẫn chỉ tính LCL chưa nhóm).
  Floating bar cố định đáy màn hình (`styles/lcl-merge.css` — 1 stylesheet
  dùng chung 3 mặt): ĐV «Đang chọn N lô: Tổng X tấn | Y CBM — Lô 1 giữ 100%
  cước trả ĐV», CUS «Đang chọn N lô — Lô 1 giữ 100% tiền thu khách» (wire
  quyết toán không mang kg/CBM). Thoát/hoàn tất gộp ⇒ tự ẩn cột + clear
  selection. Mobile 390: tick trên card list + bar fixed.
- **Card 231026123902 — popup Gán xe nhóm ĐV đúng 4 trường**: xóa trường
  «BKS báo khách (ảo)» chung LẪN cụm per-lô (state + auto-copy + wire
  `billingTruckNo`/`billingTruckNos` khỏi client); label cước đổi
  «Cước trả ĐVVC (đ)» (blank = auto tra bảng giá trả). Sau lưu: chip
  «Lẻ · Ghép (i/N)» trên row/card; lô đã nhóm bị khóa tick.
- **Card 231026123903 — CUS thu khách**: per-lot (mặc định, expanded lot)
  đủ 3 outputs — Loại xe thu khách · Giá cước thu khách nhập tay
  (`setLclLotRevClass` nhận `freightRevenue`, gửi đúng output đổi) · BKS báo
  khách (có sẵn, blank = BKS thực). Gộp chủ động: CTA «Gộp xe thu khách» dời
  từ header xuống floating bar, popup 3 trường (Loại xe thu nhóm · BKS báo
  khách chung blank=BKS thực · Cước thu Lô 1 blank=auto qua
  `mergeLclRevGroup.freightRevenue`); validation cùng KH giữ (FE chặn rõ,
  BE 400); lưu rev_group độc lập cost_group — Lô 1 100% thu / lô kia 0₫, tag
  ghép dưới CƯỚC VẬN TẢI (BE in dạng "Ghép cước cùng Bill {Lô 1}") + nút
  «Tách nhóm» trên dòng đã gộp; tách nhóm money-neutral restore; copy
  confirm/toast theo luật 100/0 mới.
- QA rung 3 (`qa/2026-10-23-gomhang-fe/`, driver `qa/scripts/
  2026-10-23-gomhang-fe.mjs`): BEFORE (:7175) chốt defect cũ (checkbox luôn
  hiện, popup còn BKS ảo, 75 tick CUS luôn mở) — AFTER (:7183) 41/41 PASS,
  DB trước/sau identity (nhóm cost+rev đều tạo → tách hết, FINAL null).
  Gates: root lint 0 · fe tsc -b 0 · fe tsgo -b 0 · scoped vitest + FULL FE
  green (sau `make build`) · make build 0. Case testplan/2026-10-23-gomhang-fe.md.

## 2026-10-23 — feat(lcl): BE gộp hàng tách biệt cost_group (ĐV) vs rev_group (CUS) + per-lot CUS outputs (spec 23/10, card 261023110000)

Spec khách 23/10 "Điều chỉnh luồng Gộp hàng lẻ" — CHỈ BE (shared contracts/
services/routes/tests); FE grid là wave sau. Luật tiền mới: **ruling 21/10 (thu
per-lot đơn giá×SL) vẫn là DEFAULT** (mỗi lô = 1 chuyến riêng); **100/0 CHỈ
trong nhóm CUS gộp chủ động** (Lô 1 = 100% cước thu nhóm, Lô 2..N = 0₫ + tag
"Ghép thu cước cùng Lô 1" — field/tag trên API). ĐV giữ luật 1 dòng/chuyến
(Lô 1 = 100% cước trả ĐVVC, members 0₫).

- **Tách nhóm 2 chiều**: `costGroupMemberPatch`/`revGroupMemberPatch`
  (`lcl-grouping-law.ts`, pure) chốt cột 2 chiều không bao giờ rò sang nhau —
  gộp ĐV không kéo CUS và ngược lại. Schema cũ giữ nguyên, không phá dữ liệu.
- **ĐV popup đúng 4 trường + THÊM/SỬA**: `assignLclCostGroupSchema` xóa
  `billingTruckNo`/`billingTruckNos` (BKS-báo-khách-ảo là concept CUS — giữ ở
  CUS per-lot + rev group); endpoint mới `POST /api/shipments/lcl/cost-group/
  update` sửa 4 trường của nhóm đã gán — PARTIAL update thật (bỏ trống = GIỮ
  Nhà xe/biểu giá hiện tại; `freightCost` 3-state: số = nhập tay, null = blank
  auto-trace bảng giá trả nhà xe, bỏ qua = giữ nguyên tiền). Nhập tay "Cước
  trả ĐVVC" sống tới phát lệnh qua cột mới
  `shipments.cost_group_freight_manual` (migration additive nullable, không
  backfill) — trước đây giá trị rơi rụng vì assign xảy ra trước khi có
  trip. FB-095 promote chuyển manual theo vương miện như cước trả.
- **CUS per-lot outputs** (`POST /lcl/rev-class`): Loại xe thu (optional) +
  Giá cước thu `freightRevenue` (auto tra bảng giá theo loại + ngày; nhập tay
  = override thắng auto). BKS báo khách per-lot qua `/lcl/truck` với
  `billingTruckNo: null` = xóa (BLANK).
- **BKS fallback (BLANK ⇒ BKS thực ĐV đã gán, in Debit Note)** —
  `effectiveBillingPlate` (shared, LCL only; non-LCL giữ GAP-3 không in BKS
  thực): áp ở draft render + freeze Debit (vật hóa BKS reported vào frozen lot
  lúc freeze — doc mới). Doc đã xuất từ trước giữ nguyên luật render cũ (không
  retroactive đổi nội dung khách đã nhận).
- **Gộp CUS (rev_group)**: validation cùng KH về pure law
  (`assertSameRevCustomer`, 400 liệt kê đủ lô + KH); nhận Loại xe thu nhóm +
  BKS báo khách chung (blank = giữ per-lot, không copy BKS thực) + Cước thu
  Lô 1 `freightRevenue` (blank=auto, nhập tay=override); 100/0 + tag
  `LCL_REV_MERGE_TAG` = stamp + field `revMergeTag` trên wire. Tách nhóm rev
  group = luật FB-093 (100/0-era): cả nhóm ⇒ tiền về pre-merge; Lô 1 rời ⇒
  chuyển 100% cho Lô kế; 1 thành viên về riêng ⇒ giữ cước + lý do chờ định
  giá lại (`restoreRevPreMergeMoney`/`restateRevLeaverMoney` thay
  `keepRevPerLotMoney` của luật 21/10 merge path). "Trạng thái trước ghép"
  là capture riêng `trip_financial_state.revenue_pre_group(_captured)`
  (migration additive) — không dùng `revenue_original` first-override (đi lệch
  qua các lớp override; NULL trước ghép ⇒ khôi phục NULL, không bịa 0₫).
- Tests BE unit-only: `lcl-gop-hang-split-law.test.ts` (độc lập 2 nhóm,
  validation cùng KH, BKS fallback, wire contract) + `lcl-gop-hang-money-
  wiring.test.ts` (100/0 từng nhóm, auto vs override, tách nhóm) — thay
  `lcl-rev-perlot-money-wiring.test.ts` (pin luật 21/10 cho merge path nay bị
  spec supersede). Gates: be-tsc 0 · BE 428 unit + 338 pass · root lint 0 ·
  fe tsc -b 0 · make build 0.

## 2026-10-22 (tối) — fix(cus,driver): filter ngày đúng VN timezone + bỏ mã chuyến màn lái xe (TiepVu 22/10, cards 261022201006b/c)

TiepVu 22/10 tối: (b) lọc theo ngày trên CUS vẫn trả lô ngày khác; (c) app
lái xe bỏ hiển thị mã chuyến (REQ-07 cũ) — UI-only, GIỮ field DB/API.

- **Card 261022201006b — filter ngày leak (2 root cause, repro-first)**:
  probe 3 ngày liền + biên 00:00/23:59 VN (`qa/scripts/2026-10-22-tiepvu-filter-boundary-probe.mjs`)
  bắt được đúng 2 lỗi so sánh ngày:
  1. **EDD arm vô điều kiện** — lot-level filter OR `expectedDeliveryDate`
     giữa khoảng KHÔNG kèm điều kiện fallback, nên lô đã dời lịch cont sang
     ngày khác vẫn lọt về ngày EDD cũ ("lọc ngày A vẫn trả lô ngày khác" —
     fixture lot Z: EDD day1, cont dời day3). Fix: `shipmentTransportDateCondition`
     (cus-workspace-sql.service) — nguồn sự thật duy nhất cho cả Tổng quan CUS
     và master-plan `deliveryDateFrom/To`: ngày của lô = union ngày
     `coalesce(appointment VN, EDD)` của từng cont; EDD cấp lô chỉ là ngày của
     lô KHÔNG CÓ cont nào. Trùng luật với Chi tiết (containerDayTriageCondition).
  2. **UTC window cho cột timestamptz** — `GET /shipments?dateFrom&dateTo`
     (customsCutoffAt) so với `new Date('YYYY-MM-DD')` = cửa sổ UTC: rớt lô
     00:00–06:59 VN của ngày lọc, lọt lô 00:00–06:59 VN của ngày KỀ SAU
     (biên 23:59/00:00 VN). Fix: `businessZoneDayStartInstant` /
     `businessZoneDayEndInstant` (container-date-filter.ts) — cửa sổ ngày
     Asia/Ho_Chi_Minh 00:00:00.000–23:59:59.999.
  FE param format đã đúng `YYYY-MM-DD` (schema `z.string().date()` + test) —
  không đổi FE cho card này. Test: 2 file unit mới (biên 3 ngày + SQL contract
  của điều kiện lọc). Evidence: probe trước fix 8/13 (đúng 5 dòng leak) → sau
  fix 13/13; UI drive Tổng quan CUS 7/7 (rung 3, screenshots + DB proof).
- **Card 261022201006c — bỏ mã chuyến màn lái xe**: ẩn mã chuyến khỏi
  `/my-trips` (journey card), chi tiết `/my-trips/:id` (fact "Mã chuyến") và
  sweep `/my-penalties` (meta vi phạm). `tripCode` GIỮ nguyên trên wire + DB
  (board matching trong DriverTripDetailPage không đổi). REQ-07 formatter
  `driverTripCodeLabel` thành dead code — xóa cùng tests; tests liên quan
  (DriverTripsPage, DriverTripDetailPage, DriverTaskInfoSections,
  DriverPenaltyPage, driver-display) update theo luật mới (assert vắng mặt).
  Evidence UI drive 13/13 (rung 3: screenshots list/detail/penalties + DB/API
  contract proof `trips.trip_code` còn nguyên).
- **Gates**: root lint 0 · BE tsc 0 · BE tests 338/338 · FE tsgo 0 + `tsc -b` 0
  · FULL FE 710 files/5473 tests (sau `vite build` — numeric-identity cần dist)
  · `make build` OK. Trùng scope card 261022201006a (tờ khai) với lane
  `fix-cus-tokhai-cont` đang chạy — card a không thuộc changeset này.

## 2026-10-22 — fix(lcl): Kho lấy hàng (CFS/Cảng) list từ danh mục chung, không lọc theo khách (card 261022093245)

Zalo khách 22/10 09:31: form tạo lô hàng lẻ, ô bắt buộc "Kho lấy hàng
(CFS/Cảng)\*" chỉ list kho gán cho KHÁCH HÀNG của lô — KH chưa có kho thấy
"Chưa có kho cho khách hàng này", buộc bấm "+ Thêm kho". Nguyên tắc khách:
kho CFS/đóng ghép trả hàng là hạ tầng DÙNG CHUNG — phải hiện từ danh mục
kho/cảng chung (active), KHÔNG cần gán khách; chọn xong lưu như bây giờ.

- **BE**: `GET /api/shipments/operational-sites` nhận thêm `?scope=shared` —
  danh mục kho active MỌI khách (`listSharedWarehouseSitesForIntake`, same
  intake roles + ACCOUNTANT giảm projection); `?customerId=<id>` giữ nguyên
  hành vi cũ; thiếu cả hai hoặc scope lạ → 400 như cũ (pure resolver
  `resolveOperationalSitesListQuery`, unit tests 4 case). Bỏ 2 guard
  customer-scope đang chặn kho thuộc khách khác: `loadSiteSnapshot`
  (shipment-fulfillment — chạy trong quick-create) và validate điểm LCL khi
  submit dispatch (shipment-intake): nhà máy GIỮ customer-scope, kho chỉ cần
  WAREHOUSE + active + live.
- **FE**: dropdown Kho (CFS/Cảng) trên `ShipmentCreateLclRouteSection` đọc
  danh mục chung (`listSharedWarehouseSites`, load on mount + refetch khi tạo
  kho, optimistic merge sau "+ Thêm kho"); payload label resolution qua union
  customer-sites + shared catalog (kéo location đúng cho kho thuộc khách
  khác); hint reword "Chưa có kho trong danh mục" — chỉ khi danh mục chung
  rỗng; nút "+ Thêm kho" giữ nguyên, không còn là cách duy nhất.
- **QA (LOCAL, rung 3)**: KH 25282 (0 kho riêng) — BEFORE (trunk 839d0577):
  dropdown 0 option + hint cũ; AFTER: 13 kho active của 5 khách, tạo lô thật
  với kho chung "ICD Hà Nội" (site 442, khách 4) → shipment 312533 /
  SHP-2610-19366, `pickup_warehouse_site_id=442`, pickup/delivery location giải
  đúng label. Regression case
  `testplan/cases/case-QA-2026-10-22-lcl-kho-chung.md`; evidence
  `qa/2026-10-22-lcl-kho-chung/` (API before/after + UI driver + screenshots).

## 2026-10-21 — fix(accounting): FIX CHI PHÍ lần 2 (spec 19/10) — verify 9 mục + money-format sweep

Verify-first trên build `56a5d509` (spec `19.10 - FIX CHI PHÍ.docx` + 3 mục §c
theo PRD `PhanHeKeToan.md` dòng 107/109/113 — QA brief 21/10). **8/9 mục đã
đúng trên build hiện tại** (ảnh Ops tùy chọn; 2 tab "Tiền đường | Chi phí lô
hàng"; BÁO CÁO THU/TRẢ PHƠI + phiếu thu/chi + drawer lô chưa thanh toán; chốt
debit cột/✓/tick theo Ngày; Xuất Debit Note E2E — bug gốc idempotency-key >100
ký tự đã land trước; PHÊ DUYỆT TẠM ỨNG = giải ngân với khớp số tuyệt đối
fund-book ↔ báo cáo hoàn ứng 2/2 thời điểm; hoàn ứng ÂM có cảnh báo thu lại;
phiếu Ops hiện ngay phía kế toán). **1 mục thiếu → fix**: "TOÀN BỘ trường số
tiền định dạng 1,000,000".

- **FE money-format sweep lan 2** (spec mục 2): 23 ô tiền trên ~20 màn trở
  thành `NumberField grouped` (+`signed` nơi FB-100 cho số âm — Thực chi,
  hoàn lại, điều chỉnh, fuel): ops tạm ứng (modal + panel), treasury số dư
  đầu kỳ, expense create/entry/cash, driver correction + fuel, timesheet lương
  (2 màn), shipment-finance (hóa đơn/phí NCC/cược/đã hoàn), debit-note freight
  override + ngưỡng VNĐ/lít, forwarder expense mua/bán + hoàn lại, tire giá,
  salary payout, app-settings (ngưỡng hạn mức, phụ phí kẹp/kết hợp), penalty
  khấu trừ + mức mặc định, payable payment + hoa hồng, debt nhận tiền, trip
  điều chỉnh, carrier/pricing/fuel config, billing-builder mirrors. Ô đơn giá
  VND/lít `step 0.01` giữ nguyên (grouped bỏ decimal — ghi trong qa README).
- **tabular-nums** (cùng mục): shared money primitives (`.money`, `.num`,
  `.record-table .num`, `.ds-field--money input`) khai
  `font-variant-numeric: tabular-nums`; `font-family-contract.test` nới đúng
  4 file này. Đo fontTools: Be Vietnam Pro (bundle v1.002 + Google v12) digits
  proportional, không `tnum` ⇒ declaration inert tới khi owner đổi typeface
  (tiền lệ = 2 trang debit đã ship từ trước).
- **Review độc lập R1** (code-reviewer, REQUEST_CHANGES → đã xử lý): 2 ô
  per-liter decimal (giá dầu gốc, ngưỡng VNĐ/lít — `numeric(12,4)`) GIỮ RAW
  theo đúng rule decimal; refund field bỏ className wrapper gây double chrome
  (verify UI 1440); treasury số dư đầu kỳ +`signed` (schema signed); nits
  (indent, placeholder ví dụ grouped, comment test).
- **BÁO CÁO THU/TRẢ PHƠI**: heading thêm khoảng ngày "— Ngày … – …" theo
  mockup (2.2).
- **Test pins**: `money-format-sweep.chiphi2` CP2-M1..M6; report-section
  heading; các behavioral pin cũ chuyển sang giá trị grouped ('300.000',
  '950.000', '-250.000'…). dev-port contract: comment ví dụ trong
  `2026-10-21-lcl01-lan2-repro.mjs` 3016→3002 (file lane khác, chỉ doc).
- Evidence + coverage §9: `qa/2026-10-21-accounting-fix2/` (UI DRIVEN items
  3/4/5/6/8, DB/API item 7/9, live-typing item 2 — "1234500 → 1.234.500").
  Regression case: `testplan/2026-10-21-accounting-fix2-chiphi-lan2.md`.

## 2026-10-21 — fix(dieuvan): FB-095 — nút "Xóa lô" cho lô chính trên /dispatch-detail (card 211026005623)

Verdict **(a) nút thiếu thật**: surface Điều vận (`/dispatch-detail` →
DetailedPlanGrid, nơi có badge "Lẻ · Ghép (i/N)" + "Tách nhóm") không có
affordance xóa lô cho bất kỳ role nào — nút xóa chỉ sống ở drawer `/shipments`
và header `/shipments/:id` (cùng `canDeleteLot = CUS || ADMIN`). Không tồn
tại gate "phải giải tán nhóm trước" (giả thuyết verdict (b) bị phủ định —
FB095-06: xóa Lô chính khi nhóm còn member là hợp lệ, promote-on-delete).

- **FE** `DetailedPlanGrid`: row action "Xóa lô" (cụm Ghi chú, style danger)
  raised qua prop `onDeleteLot`; `DispatchDetailPlanPage`: flow xóa existing
  (shared `ShipmentActionModal` confirm + lý do bắt buộc → `deleteCusShipment`
  → `DELETE /api/shipments/cus-workspace/:id`) + notice FB-095 trên confirm
  (xóa Lô chính ⇒ chuyển 100% cước trả ĐV cho lô kế tiếp; nhóm 2 lô giải
  tán; xóa thành viên ⇒ Lô 1 giữ cước, survivors renumber).
- **Role law KHÔNG nới** (`requestShipmentDelete` vẫn "Chỉ CUS hoặc Quản trị
  viên" — cards 351/352 + 20261007_396/204710): DISPATCHER/MANAGER bấm nút →
  banner nguyên văn luật service, không dialog, không API (card 20260923_1 —
  affordance trả lời bằng lý do). Guards nhóm LCL giữ nguyên server-side
  (`promoteLclGroupsOnShipmentDelete`/`assertGroupMutable` — BE không đổi).

Evidence: `qa/2026-10-21-fb095/` (UI DRIVEN rung 3 local — 26/26 PASS exit 0:
ui-01-before/ui-02-confirm/ui-03-after/ui-04-grid-after/ui-05-dieuvan-role-law/
ui-06-w390-768-1440 PNG + db-after.json + driver log), driver
`testplan/qa/scripts/fb095-dieuvan-delete-lot-20261021.mjs`, testplan
`2026-10-21-fb095-dieuvan-delete-lot.md` (FB095-UI-05..07). DB proof: host
soft-deleted, survivor `cost_group_id` null (dissolve), audit
SHIPMENT_DELETED + SHIPMENT_LCL_GROUP_UNMERGED (cause DELETE, dissolved).

## 2026-10-20 — fix(ui): FB-045 lan 2 — dialog "Chi tiết container" hết clip cột GIỜ HẸN ở mọi viewport + lối vào (card 202610140000)

Fix lần 1 (bb394516) chỉ floored header cột giờ hẹn của drawer `/dispatch`;
QA R27 vẫn FAIL vì 2 clip channel còn sống:

- `/dispatch` drawer: port `<select>` Nâng/Hạ (min-width 140px) tràn khỏi auto
  slice 114–127px, đè lên VALUE "HH:mm DD/MM/YYYY" ("0 24/09/2037") ở cả 4
  viewport. Fix: cột Nâng/Hạ own `150px` + select `132px`, table min-width
  960px, value pin nowrap — control hàng xóm không còn tràn.
- `/shipments` drawer (`CusContainerLedger`): add-row segmented giờ hẹn input
  bị cột 15% bóp + nút Thêm/Hủy từ cột Thao tác 4% (~46px) tràn đè lên
  "DD/MM/YYYY". Fix: thay doctrine "percentage sum 100%, no scroll" (bị brief
  lan 2 supersede — contract test cập nhật theo) bằng px floor theo content:
  giờ hẹn `164px`, Thao tác `116px`, table min-width `1110px` + scroll-x band
  sẵn có ("scroll-x hợp lý", không chật cứng); value trigger nowrap + ellipsis.

Evidence: `qa/2026-10-20-fb045-lan2/` (before/after/stg-before logs + PNG 4
viewport × 2 drawer), testplan `2026-10-20-fb045-lan2-gio-hen-clip.md`. Staging
(build 106a25e3 pre-fix) tái hiện channel Thêm/Hủy tràn tại 1280/1440/1920;
staging re-drive sau deploy ≥ fix còn nợ. Pins: DispatchContainerDetailDrawer
.styles.test.ts + ShipmentsPage.density.test.ts (px-floor contract).

## 2026-10-17 (chiều) — fix(fb-107): portal Chi tiết lô 2 dòng Nâng/Hạ hết '—'

Card 171026115820 (P2) — phần portal còn lại của FB-107: `/portal/shipments/:id`
vẫn bind 2 cột dormant `pickup_location`/`delivery_location` → 2 dòng trống với
lô FCL và lô tạo trước FB-105 (trang nội bộ đã đổi nhãn Nâng/Hạ ở đợt 17/10).

- **BE** `toCustomerShipmentDetail` chiếu tiếp fact đã có của
  `getShipmentDetail` (cargoMode, tradeDirection, tên kho CFS, nhà máy hiệu lực,
  tên cảng nâng/hạ từng container) — hiển thị, không migration.
- **FE portal** dùng chung luật `resolveLiftDropPoints` như trang nội bộ
  (`PortalShipmentDetailPage.tsx`).
- **Pin:** `PortalShipmentDetailPage.lift-drop.test.tsx` (mới — nhãn + 3 ca
  binding). Test BE projection `shipment-detail-lift-drop-projection.test.ts`
  **không reintroduce** — owner ruling unit-only (`da4d2f0b`).
- Testplan: `testplan/2026-10-17-card-fb107-nang-ha.md`; staging rung
  `qa/2026-10-17_card171026115820_fb107_staging-driver.log` (4/4 PASS).

## 2026-10-18 — LCL spec 18/10: Gán xe nhóm trên /dispatch, BKS báo khách từng lô, Tách nhóm

Nguồn: `181026145000-yeu-cau-tinh-nang-gan-xe-nhom-hang-le.docx` (Gán xe nhóm
hàng lẻ — Điều vận & Ghép cước). Phần lõi (schema, bảng giá, nhảy tiền
100%/0₫, debit note BKS ảo) đã có; wave này đóng các khoảng UI còn thiếu so
với đặc tả 18/10.

- **FE /dispatch — chọn nhiều lô lẻ + "Gán xe nhóm"** (spec §2.1–2.2):
  `MasterPlanGrid` có cột checkbox đầu dòng cho lô LCL (lô đã ghép bị khóa,
  kèm lý do; FCL không có checkbox). Thanh chọn sticky hiển thị
  "Đang chọn N lô: Tổng X kg | Y CBM", dòng "Lô 1 giữ 100% tiền trả nhà xe"
  kèm Số Bill/Booking của Lô 1, nút "Gán xe nhóm" mở đúng popup của Kế hoạch
  Chi tiết Xe (nút <2 lô aria-disabled + lý do là chữ thật).
- **FE popup — BKS báo khách từng lô** (spec §2.3 trường 3): ngoài ô BKS chung,
  mỗi lô trong nhóm có ô combobox/gõ tay riêng; bỏ trống = dùng BKS chung.
  `AssignTruckGroupDialog` nhận một row contract chuẩn hóa
  (`lclGroupRowFromDetail` / `lclGroupRowFromMasterPlan`) nên cả hai bảng
  Kế hoạch dùng chung một popup.
- **BE — `billingTruckNos`** (`assignLclCostGroupSchema`): mảng
  `{ shipmentId, billingTruckNo }` ghi đè BKS chung cho từng thành viên; entry
  trỏ ra ngoài `shipmentIds` bị từ chối 400 trước mọi ghi.
- **FE Kế hoạch Chi tiết Xe — Tách nhóm** (spec §4): nút "Tách nhóm" cạnh tag
  `Lẻ · Ghép (1/N)` trên dòng Lô 1, xác nhận rồi gọi
  `POST /api/shipments/lcl/unmerge-group` (COST), toast kết quả + refresh lưới.
  Hủy ghép từng lô ở màn Chi phí – Quyết toán giữ nguyên.
- Regression: `MasterPlanPage.lcl-grouping.test.tsx` (checkbox LCL/khóa nhóm,
  tổng kg/CBM, mở popup), `MasterPlanGrid.test.tsx` (cột chọn),
  `AssignTruckGroupDialog.test.tsx` (payload `billingTruckNos`),
  `DetailedPlanGrid.lcl-grouping.test.tsx` (một nút Tách nhóm trên Lô 1),
  `backend/src/tests/lcl-grouping.test.ts` (BKS từng lô + từ chối lô ngoài nhóm).

## 2026-10-17 (tối) — FB-114 verify-fail: hãng tàu mới lưu vào danh mục chung trên server

Nguồn: ticket 171026185348 (verify-fail của 171026122150): fix trước chỉ đổi
label + lưu local form — hãng tàu vẫn mất khỏi dropdown sau reload với mọi
người dùng. Yêu cầu thật: tạo record server-side (danh mục chung).

- **BE** — `POST /api/shipments/shipping-lines` (mount `shipments` → casbin
  `shipments:write`, `requireRoles(SHIPMENT_INTAKE_MUTATION_ROLES)` như
  operational-sites): validate trim/non-empty/≤255, dedupe theo TÊN HIỂN THỊ
  (`shortName || name`, trim + case-insensitive — cùng identity với
  derivation `config.service.ts`, nay trim at read), tạo supplier
  `types ['SHIPPING_LINE']`, bust cache `catalogs:bootstrap`. 201 khi tạo;
  200 idempotent khi tên đã là default (echo casing canonical) hoặc đã là hãng
  tàu ACTIVE (không tạo bản sao — verify bằng đếm row theo display name);
  409 khi tên đang thuộc nhà cung cấp khác loại/INACTIVE; 400 validate.
  Race window đóng bằng `lockApplicationOwnedUniqueness` trên display name
  (advisory lock theo pattern application-owned-uniqueness) — select-then-insert
  serialize theo tên. Audit `ENTITY_CREATED` + entityId/Key của supplier mới,
  declareNonMaterialWrite. Role list single-source: `SHIPMENT_INTAKE_MUTATION_ROLES`
  chuyển lên `@tingting/shared` (pattern `FINANCIAL_ROLES`), routes + service
  cùng import — hết drift.
- **FE** — `applyShippingLine` gọi API TRƯỚC, sau đó mới ghi
  `form.shippingLineName` + merge catalog local (`mergeShippingLine`,
  dedupe case-insensitive) + đóng dialog. Persist fail → dialog giữ nguyên +
  hiện lỗi server (không fake success). Hint dưới ô Hãng tàu cập nhật đúng
  scope: "Danh mục hãng tàu lấy từ Nhà cung cấp loại 'Hãng tàu'. Tên nhập tay
  lưu cùng lô hàng này; dùng nút bút chì để thêm vào danh mục chung." (copy cũ
  "chỉ lưu cùng lô hàng này" thành sai; copy trung gian bị overclaim với
  nhập tay — review S2). UX giữ nguyên: Pencil, tiêu đề dialog "Đặt tên hãng
  tàu cho lô này", dialog body giữ nguyên theo yêu cầu ticket, field vẫn
  free-text cho lô.
- Regression: `backend/src/tests/shipping-line-intake-catalog.test.ts` (7
  test qua mount thật: create → 201 + bootstrap liệt kê + row typed
  SHIPPING_LINE; duplicate/case/default → 200 không nhân bản; empty/>255 →
  400; va chạm NCC khác loại → 409; role matrix 403/401);
  `frontend/src/features/shipments/create/ShipmentCreateWorkspace.shipping-line-persist.test.tsx`
  (persist trước close, dropdown mirror, fail → dialog mở + lỗi). Testplan
  `testplan/2026-10-17-card-fb114-hang-tau-plus.md` case
  `2026-10-17-card-fb114-shipping-line-server-persist`; QA
  `qa/2026-10-17_fb114-persist_*`.
- Migration: KHÔNG tạo — dedupe application-level đủ cho form 1 người bấm;
  unique index trên display name cần clean data trước (để lại nếu owner muốn
  siết race window).

## 2026-10-17 (tối) — FB-038/072 verify-fail 3: gán xe trùng lịch còn 2 đường lưu thầm lặng

Nguồn: docx `171026121100-fb038-072-verifyfail3-overlap-silent` (staging,
dungnv/Điều vận). Điều tra staging read-only: cả 2 fix trước đã trên staging
build; lỗi do 2 shape dữ liệu mà guard còn sót.

- **Holder không container vô hình** — dòng Kế hoạch Chi tiết chưa decompose
  (`shipment_fulfillments.shipment_container_id` NULL, slot theo "Ngày giao"
  của lô; staging: ff 198/199 cùng lô 298): `scanPlanRowHolders` INNER JOIN
  `shipment_containers` làm holder biến mất → gán cùng biển số cho từng dòng
  cùng ngày lưu thầm lặng. Fix: LEFT JOIN — holder không container claim LOT
  window như nhánh Lẻ (luật 061026174603), marker `fallbackSlot` giữ evidence
  yếu ở tier WARN.
- **Chuyến COMPLETED chỉ có ngày vô hình** — trip hoàn thành không planned
  timestamps (staging: trip 117 · BLCUSa24BB, departureDate 01/10) bị mọi scan
  tier-completed bỏ qua vì đòi `isNotNull(planned_start_at)` → "Phân xe lại"
  lên biển đó cùng ngày lưu thầm lặng. Fix: 3 scan
  (`assertResourceAvailability` rig rows, `assertTripRigAvailable`,
  `assertPlanRowRigAvailable`) claim nguyên ngày hiển thị theo luật 12fcf20d
  (coalesce plannedStartAt → departureDate tại Asia/Ho_Chi_Minh) — vẫn
  warn-once `RIG_OVERLAP_COMPLETED` + confirm proceed, không hard-block mới.
- **Giữ nguyên** harmonization 11/10 cho DRIVER tier-completed (date-only
  completed row không chứng minh được tài xế bận — vẫn im lặng); test pin cũ
  vẫn pass. Kẹp/Kết hợp exemption, tier hard active, same-lot warn: không đổi.
- Regression: `dispatch-plan-row-rig-conflict.test.ts` (describe mới 5 test
  container-less cùng lô/khác lô), `trip-overlap-warning.test.ts` (2 test edit
  form + fallback reassign vs completed date-only),
  `dispatch-resource-availability-kep-kethop.test.ts` (T15–T17). Testplan
  `testplan/2026-10-17-card-fb038-overlap.md`; QA `qa/2026-10-17_fb038_*`
  (API rung 2 + UI driven rung 3 qua 'Sửa ô điều phối' với dialog "Vẫn lưu?").

## 2026-10-17 (tối) — FB-105/106/107/108 + FB-006 + QA1-007 + FB-086 (verify-fail lần 2)

Nguồn: docx "Điều chỉnh form tạo lô hàng lẻ" 17/10 + 7 card Kanban TODO
(171026113500 · 171026113510 · 171026113520 · 171026115800 · 171026115810 ·
171026115820 · 171026115830).

- **FB-105 (171026115800, P1)** — hàng lẻ: ô "Kho lấy/trả hàng" nhận lại nguồn
  thật (`operational_sites` WAREHOUSE theo khách đang chọn; `df08bd7c` từng ghim
  về `[]`), label + placeholder đổi theo hình thức XNK (Nhập: "Nhà máy (Điểm
  trả hàng) \*" / "Kho lấy hàng (CFS/Cảng) \*"; Xuất: "Nhà máy (Điểm lấy hàng)
  \*" / "Kho trả hàng (CFS/Cảng) \*"), Nhà máy thành bắt buộc (trừ "Lệnh chạy
  ngoài"), CẢ HAI ô chọn danh mục hoặc gõ text tự do, ô Kho chuyển vào card
  "Điểm vận hành & tuyến". Payload ghi điểm nâng/hạ đúng chiều vào
  `pickup_location`/`delivery_location` (2 cột sẵn có — **không migration**,
  `make db-drift-check` vẫn no-op); BE chấp nhận điểm Kho dạng text
  (`shipment-intake.service`: id hợp lệ HOẶC text, lệnh chạy ngoài vẫn được để
  trống). Điều vận: Kế hoạch Tổng quát + Kế hoạch Chi tiết Xe dùng chung
  `resolveLiftDropPoints` → lô lẻ Nhập Nâng=kho/Trả=nhà máy, Xuất đảo lại;
  FCL giữ cặp cảng container (không đảo).
- **FB-106 (171026115810, P2)** — nút "Tạo lô mới" cạnh "Xóa lô" trên chi tiết
  lô, cùng bộ vai trò với route guard `shipmentCreatorOnly`. Điều hướng
  create→chi tiết đã có từ FB-080 (kiểm chứng trên 3 lô lẻ tạo từ form).
- **FB-107 (171026115820, P2)** — "Nơi nhận"/"Nơi giao" thôi đọc 2 cột
  `pickup_location`/`delivery_location` (luôn trống với lô tạo từ form) và in
  Nâng/Hạ thật; BE bổ sung tên kho (short-name authority) vào payload chi tiết.
- **FB-108 (171026115830, P3)** — cụm "Huỷ / Lưu nháp / Tạo lô hàng" lặp ở cuối
  trang nhờ component dùng chung `ShipmentCreateActions`; biến thể footer tự
  định danh ("(cuối trang)") để 2 cụm không trùng accessible name. Phục hồi
  thanh thao tác cuối trang mà mock 11/10 đã bỏ (chỉ thị 17/10).
- **FB-006 (171026113500, verify-fail 2)** — cell "Nhà máy" của dòng container
  thu gọn thật ngay sau khi chọn: bỏ phụ thuộc `:focus-within` (editor rời
  DOM + a11y tree bằng `visibility`, không đổi bề rộng/chiều cao hàng) và
  `activateCell` không còn tự kích hoạt lại cell do click xuyên portal, nên
  menu vừa đóng không mở lại. Lệnh chạy ngoài giữ editor text tự do.
- **QA1-007 (171026113510, verify-fail 2)** — chip "Bắt buộc: N/M" + panel "Cần
  bổ sung" đọc readiness SỐNG (trước đây chỉ đọc danh sách issue sinh ra lúc
  Lưu → form đủ 3 trường nhận diện báo "3/3"); mẫu số theo hình dạng form (FCL
  catalog 9, LCL catalog 10, ad-hoc 7/5). Panel ưu tiên danh sách của lần Lưu
  vừa rồi khi có, để câu chữ khớp đúng trường đang sơn lỗi (DRAFT: "Chọn khách
  hàng để tạo lô hàng.").
- **FB-086 (171026113520, verify-fail 2)** — mục Containers trên chi tiết lô có
  nút "Thêm container" (dialog số cont/loại/trọng lượng/giờ hẹn → endpoint
  composition sẵn có, tự tải lại chi tiết, cổng hiển thị khớp cổng endpoint);
  container tạo qua form nằm đủ trong payload chi tiết (lô 109609: DB + API +
  màn hình đều 1 container, thêm được container thứ 2).
- **Fix kèm lượt này:** (a) bỏ PUT replay thừa ngay sau khi tạo lô — với lô
  lệnh chạy ngoài PUT đó bị 400 "Khách hàng: Giá trị phải lớn hơn 0" nên tạo lô
  xong mà màn hình vẫn báo lỗi, retry lặp lại lỗi; (b) `USearchableField` không
  còn nuốt `hint` dạng ReactNode → empty-state "Chưa có kho/nhà máy" + link
  thêm mới hiện đúng.

Gates: `fe-tsc` 0 · `be-tsc` 0 · FE **653 file / 5034 test xanh** · BE unit
290/290 + nhóm integration liên quan (intake, dispatch detail plan, detail
projection, list projection) 152/152 xanh (suite BE đầy đủ vượt hạn 40' của
phiên chạy, không tính là gate). E2E trình duyệt thật trên dev stack:
109014/109015 (lô lẻ Nhập/Xuất), 109034/109035 (Nâng/Trả 2 màn điều vận +
Nơi nhận/giao), 109609 (FCL containers + thêm container + Tạo lô mới);
chip 0/9→3/9→10/10; cell nhà máy thu gọn ở trạng thái 2×RAF sau cú chọn.

## 2026-10-17 (chiều) — fix(141026230770) v2: /my-advances hết sinh "Đã ghi nhận" lậu + regression (a)(b)(c)

Ticket 141026230770 (P2, hoapt/kế toán, staging 14/10) tái lập: (a) thiếu nút
"PHÊ DUYỆT TẠM ỨNG", (b) thiếu tick "Xác nhận hoàn ứng", (c) báo cáo toàn số 0
+ không xử lý số âm. Mốc mã giải thích triệu chứng staging: `2a64156f` (sinh
PENDING + cột có dấu) commit 15/10 08:15 — SAU buổi QA 14/10; nút duyệt + tick
còn trễ hơn (16/10). Tái kiểm HEAD còn 1 lỗ thật:

- **(a) `POST /api/forwarder/me/advance-requests`** (trang /my-advances "Ghi
  nhận tạm ứng", route opsOnly) sinh thẳng "Đã ghi nhận" với
  `approvedBy = requester` — không qua phê duyệt, không audit → đúng triệu
  chứng ticket với mọi submit đi qua trang này. Sửa: sinh **PENDING** chờ kế
  toán phê duyệt (CPB-03 "OPS submission is born PENDING" + comment của
  `createAdvanceRequest`: chỉ đường tiền đi cùng giao dịch mới được ghi thẳng
  RECORDED — đường này không có bút toán tiền). Copy trang đổi thành "Gửi yêu
  cầu tạm ứng" cho đúng hành động; chủ yêu cầu hủy được PENDING chưa giao tiền
  (licence CPB-03, trước chỉ có cho RECORDED).
- **(a) regression:** R1 — cả 2 đường Ops submit (wallet + forwarder/me) sinh
  PENDING/approvedBy null/chưa có bút toán (`ops-module-routes.test.ts`,
  `q23-forwarder-create-replay.test.ts`; pin "status-removal" 2026-09-15 bị
  KP-148 supersede viết lại theo luật mới); R2 — nút "Phê duyệt tạm ứng" trên
  dòng PENDING (pin FB-100 hiện hữu); R3 — chủ yêu cầu hủy được PENDING chưa
  giao tiền (`AdvanceDraftActions.test.tsx`).
- **(c) regression:** R4 — yêu cầu đã ghi nhận không bị báo cáo về 0
  (`reconciliation-refund-settle.test.ts`: ĐÃ ỨNG hiện số +
  remainingSigned có dấu). Công thức báo cáo + "Đề nghị thu tiền ứng" giữ
  nguyên theo ruling (pin hiện hữu).
- **(b):** tick Option B đã có trên bề mặt tạo phiếu duy nhất
  `/my-settlements/new` (`055105dc`) — không có delta mã; regression pin hiện
  hữu (R5: `ForwarderSettlementCreatePage`, `advance-settlement-deadlock-order`,
  `SettlementPrintPage`).
- **Red-at-head (ngoài FB-100, sửa để gate xanh):** `ops-module-routes.test.ts`
  — 3 fixture cùng loại + cùng lô khai `duplicateConfirmed: true` (sibling
  sweep guard 141026230720 theo tiền lệ `66f724cc`; guard + 4 pin giữ nguyên)
  + fixture date cô lập rác QA tương lai (2031–2033) dò dỉ trong dev DB.

Dữ liệu legacy trên staging (7 yêu cầu "Đã ghi nhận" auto-apply) là dữ liệu,
không đụng trong code — xem testplan card.

## 2026-10-17 — fix(141026230710): Ops mở được /shipments + khai chi phí mọi lô

Ticket 141026230710 (P1, chỉ thị 17/10, spec T3 — mọi Ops khai chi phí mọi lô,
không chia theo cá nhân/xe). Hai chặn của luồng khai chi phí:

- **Route `/shipments`**: thêm casbin rule `p, OPS, shipments, read`
  (backend) + mở `canReadShipmentRoutes` cho `Role.OPS` (frontend) — hết
  redirect + toast "Bạn không có quyền truy cập trang này." cho Ops. Quyền
  write/delete của shipments giữ nguyên; CUSTOMER/DRIVER vẫn bị chặn.
- **Dialog "Lô này không thuộc xe bạn phụ trách."**: đã bị gỡ từ batch
  open-scope trước (grant per-person + endpoint `write-scope` không còn trong
  nguồn); xác minh lại + pin bằng test
  `backend/src/tests/ops-expense-access.test.ts` — Ops tạo được chi phí trên
  lô không có user-link/gán xe/chi phí cũ, kể cả khi trip của lô gán lái xe
  khác; `assertExpenseOwnerWriteScope` chỉ còn scope DRIVER
  (trips.driverId ↔ drivers.userId).

Regression: testplan/2026-10-17-card141026230710-ops-shipments-view-open.md.

## 2026-10-11 (tối) — /shipments/new: dày đặc hơn, hết lệch nhãn trường

Owner báo trang tạo lô "design too shitty" kèm mock `Tạo lô hàng.html` và yêu cầu
UI/UX dày dữ liệu hơn. Đây là lượt làm dày trên chính bản thiết kế "owner mock
11/10" đã có (không đổi cấu trúc 3 section, không đụng bảng container).

- **Nhãn trường hết lệch hàng** (lỗi thật, đo bằng Chromium): ô "Khách hàng" và
  "Hãng tàu" nằm trong khối trường + nút quick-create; khối này canh đáy
  (`align-items: flex-end`), nên khi một ô cùng hàng có hint ("Chọn Hình thức xuất
  nhập khẩu trước") kéo hàng cao lên thì nhãn của nó tụt xuống ~15px so với các ô
  còn lại. Nay trường kéo dài từ đỉnh hàng (`align-self: stretch`), nút vẫn canh
  đáy cạnh input — nhãn đầu hàng thẳng nhau, quick-create vẫn ở một hàng.
- **Lệnh chạy ngoài rời thanh tiêu đề section**: chip nhập chung dải cờ với "Có
  cược container" (+ "Tiền cược dự kiến" khi bật), nằm cuối hàng Hãng tàu và canh
  đáy bằng input. Thanh tiêu đề trở lại là dải mỏng — hết ô nặng nằm lẻ góc phải.
  Thứ tự DOM cờ giữ nguyên hợp đồng (Lệnh chạy ngoài → Có cược container → Đóng
  kết hợp).
- **Hãng tàu / dải cờ chia lại 5–7 cột** (lưới 12 cột) thay vì 6–6: chip không còn
  ngồi nửa hàng trống.
- **Hai ô ghi chú chung một hàng** ở ≥760px (Ghi chú cho khách hàng | Ghi chú cho
  lái xe); điện thoại vẫn xếp dọc. Section "Lịch & ghi chú" cao 368px → 246px, cả
  trang bớt ~110px chiều dọc.
- **Padding tiêu đề section 16px → 12px**; gỡ slot `actions` (và
  `.csc-section__actions`) của `ShipmentCreateSection` — không còn consumer sau khi
  cờ rời tiêu đề.
- Hợp đồng style cập nhật theo: pin span 5/7, căn đáy dải cờ, lưới ghi chú, và
  `align-self: stretch` của khối trường-nút.

## 2026-10-09 (đêm) — reconciliation: origin/main -> prod (kiểm chứng từng file)

Prod `1a1a227e` → merge commit của `origin/main` (`a71bf718`). Main đi trước 81
commit và chỉ có đúng MỘT khối công việc chưa từng lên prod.

- **Lô hàng ops trên mobile thành card liền khối** (20261009_9, port 6da4f6b7 từ
  main): /ops/orders, /ops/wallet, /ops/fleet-tracking — hàng gộp 2 cột nay có viền
  đủ + bo 12px + nền surface; ô trong hàng nền trong suốt nên khoảng hở không đọc
  thành "block xám rời rạc"; trạng thái ghim chỉ còn MỘT accent — dải status brand 3x20
  ở mép trái; hover wash chỉ bật trên con trỏ tinh (hover+fine), không dính hover
  trên touch. Trước đó hàng chỉ có border-bottom nên nền highlight tràn qua mép phải
  card ở 390px.
- **Nền ghim warn giữ nguyên trên bảng desktop, nhưng không được tràn vào card mobile**
  (quyết định reconciliation): tint warn là diện mạo lâu đời của prod (7fa5ae07,
  c9442b2f chỉ đổi màu theo token) nên không đụng. Nhưng selector desktop
  `.ops-orders__table tbody tr.is-pinned` là 0-2-2, mạnh hơn rule card 0-2-0 — nên
  nếu không reset, thẻ ghim ở 390px vẫn nhuốm warn và mang HAI accent cùng lúc (đã
  đo bằng Chromium thật: computed background = warn 7%). Khối container nay có reset
  riêng ở 0-3-0 đưa nền thẻ về `--surface`, dải status brand là accent duy nhất.
- **7 file conflict còn lại lấy phía prod**: `action-error.ts(+.test)`,
  `TripReassignDialog.tsx`, `DispatchPlanEditorCell.test.tsx`,
  `useDispatchDetailPlan.test.tsx`, `lead-qa-harness.mjs`,
  `qa-20261008-leadqa-batch.mjs` — ở cả hai vế lịch sử prod đều là phần mở rộng của
  main, bản main là trạng thái cũ. Sau hợp nhất cây prod lệch origin/prod đúng 4
  file: 3 CSS ops + `OpsOrdersPage.test.tsx` (pin contract mới) + CHANGELOG này — không
  file nào khác bị lẫn nội dung cũ của main.

## 2026-10-09 (tối) — wave: LCL intake & dispatch rulings, money ₫ one text node

Prod `bc305aec` → `6cfe6620` (staging-verified từng bước: `f04497ac` rung intake LCL 16/16 — 38938c50; `3c32994b` rung money ₫ /finance).

### Shipped

- **"Quy cách đóng gói" hàng lẻ có gợi ý sẵn** (091026180800, a692174b): ô "Quy cách đóng gói" trên form tạo lô LCL giờ là combobox gợi ý Pallet / Roll / Carton / Thùng gỗ / Bao / Can — chọn nhanh hoặc gõ tự do như cũ, giá trị ngoài danh sách vẫn lưu nguyên.
- **Form lô lẻ bỏ hai mốc chỉ dùng cho container nguyên** (091026180700, a9c2d57d): khối "Lịch & ghi chú" của lô hàng lẻ không còn "Hạn hạ container tại cảng" và "Thời điểm trả container" (nghiệp vụ tàu/container nguyên); "Hạn hoàn tất hải quan" và "Ngày giao dự kiến" giữ nguyên. Form FCL không đổi.
- **"Thêm kho lấy hàng" gọn ba trường, mã tự sinh** (091026180600, 1dee5f58): khi tạo lô, CUS thêm kho lấy hàng mới chỉ cần Tên đầy đủ / Tên ngắn / Địa chỉ; mã điểm vận hành tự suy ra. Form đầy đủ (loại điểm, liên hệ, Google Maps) vẫn ở danh mục.
- **Tạo lô xong mở thẳng trang lô mới** (091026180900, f04497ac): sau khi lưu, app chuyển đến trang chi tiết của lô vừa tạo thay vì danh sách xếp theo hàng đợi — CUS thấy ngay lô của mình để tiếp tục theo dõi. Bốn thẻ intake (180600/180700/180800/180900) cùng rung một drive 16/16 (38938c50).
- **App lái xe: hàng nhập hiện đúng điểm hạ** (091026190530, f7da4e65): hàng "Cảng hạ/Hạ" của chuyến IMPORT giờ mang điểm hạ thật của công việc — cảng/bãi hạ container theo dữ liệu điều vận (nơi trả vỏ của dữ liệu cũ còn ghi thì vẫn hiển thị trước); bỏ dòng chết "Chưa có nơi trả rỗng" đứng cạnh "Địa chỉ giao hàng" cùng tên bãi. Rung staging `f8db1eea` (972fbc9b).
- **Lái xe nhận rồi vẫn đổi được xe** (091026190520, 6cfe6620): sau khi lái xe nhận việc, Điều vận vẫn chỉnh được phương tiện — đầu kéo/moóc với xe nhà, nhà xe/biển số với xe ngoài — giữ nguyên lái xe đã nhận; đổi lái xe hoặc chuyển giữa xe nhà ↔ xe ngoài vẫn chỉ trong cửa sổ trước khi nhận (máy chủ từ chối "Lái xe đã nhận việc — chỉ được đổi xe, giữ lái xe.", dialog khóa ô lái xe kèm lý do thấy được).
- **Mọi số tiền một text node, ₫ cách khoảng** (20261009_8, 3c32994b): quét 43 vị trí ₫ còn tách node trên toàn app — số và đơn vị nguyên cụm "1 234 567 ₫" ở mọi màn hình, theo luật 2026-10-06; sổ quỹ Ops khớp số trên đúng một node (c4f92fd1).

## 2026-10-09 (chiều) — wave: iOS mobile viewport

Prod `23998fbd` → staging-verified `ef4c1d63`.

### Shipped

- **Hết khoảng trống chết đáy màn hình trên mobile + modal thành bottom sheet** (20261009_3, ef4c1d63): trang Chi tiết lô hàng nhận fill primitive (trước đây thiếu nên hụt chân ~64px trên phone); editor 'Chỉnh sửa khách hàng và lộ trình' trên bề rộng ≤640px portal thành bottom sheet áp đáy (radius trên 16px, đáy phẳng, padding-bottom max(16px, env(safe-area-inset-bottom)), backdrop mờ, dvh budget) qua MỘT implementation dùng chung cả 7 chế độ sửa; desktop giữ neo tại chỗ. 5 pin đỏ→xanh; rung mobile 390/430: sheet dock bottom=0, trang lấp đầy viewport. Thiết bị iOS/Android thật để owner xác nhận cảm giác cuối.
- **Lỗi lint budget về 0** (8f2791f8): 2 dead local (HrRosterPage sau khi chuyển projection server-side; import thừa sau 93455878); testplan/qa/scripts/** vào nhóm driver-scratch không lint như evidence/qa.

## 2026-10-09 (trưa) — wave: retest round 9

Prod `b1fc317b` → `23998fbd` (staging-verified `fba9f508` → `26d3f1f7` → `45993f90`).

### Shipped

- **Picker mở từ toàn bộ ô ngày giờ (lần 2)** (091026091500, fba9f508): hợp đồng mới của host combinedPicker — click/double-click BẤT KỲ ĐÂU trên thân ô (gồm segment input) mở 'Chọn ngày giờ'; gõ bàn phím giữ caret editing (auto-advance); host không-combined giữ nguyên luật caret 20/09 byte-for-byte. Pin cũ 4da7470f được supersede tường minh. Rung staging: segment click → đúng 1 dialog, gõ 08 + auto-advance, double-click vẫn 1 dialog.
- **Header bảng điều phối một dòng** (091026091550, 26d3f1f7): khôi phục luật nowrap toàn cục trên 2 lưới điều phối — /dispatch 8/8 + /dispatch-detail 9/9 header giữ một dòng ở 1280/1440 (đo Range client-rects). Red-first 4 pin; quét plan-board family.
- **Gỡ kẹt 'lịch trình bị khóa sau lưu'** (091026091510, 45993f90 — MiniMax WIP, lead gate + land theo chỉ đạo 'pick the tickets'): rule 'lot READY phải giữ ngày' giờ chỉ chặn lot CÓ live trip (boundary xoá-lô CTO 2026-09-04); lot do chính editor đưa lên READY có thể hoàn tác về 'Chưa chốt ngày' (revert PENDING_DATE + cancel fulfillment). Red-first lead tự quan sát (revert-test đỏ tại HEAD-service); suite 100/100. Rung staging trên chính lô reporter (TEST-LCL-362): set→200/READY, clear→200/PENDING_DATE. Client CUS giữ self-heal 409 cho conflict thật (lot có trip).

## 2026-10-09 (sáng) — wave: HR roster rulings

Prod `e9339ad1` → `fca551ee` (staging-verified từng bước `3a43b3b1` → `fca551ee`).

### Shipped

- **Danh sách nhân sự chỉ còn lái xe** (20261009_1, owner ruling 09/10 'chấm công chỉ dành cho lái xe' / 'no office staff'): roster lọc đúng role DRIVER — pin test đỏ→xanh + rung staging chứng minh 43 hàng = đúng 43 driver theo API, 0 nhân sự văn phòng.
- **Kế toán đọc được roster** (20261009_2): menu Danh sách nhân sự trỏ tới /auth/users vốn 403 role tài chính — giờ có endpoint đọc riêng GET /auth/users/roster (casbin hr_roster: MANAGER + ACCOUNTANT; projection đúng cột roster, không salary/login; driver-only chặn luôn ở server). Rung: hoapt 200 + 43 hàng render, DISPATCHER 403, admin không đổi.

### Rulings

- Owner 09/10: chấm công driver-only vĩnh viễn — bảng văn phòng đã bỏ 06/10 không quay lại; thẻ gốc 051026231606 đóng kèm ruling.
- 'Phơi phiếu' GIỮ NGUYÊN (lead ruling, owner ủy quyền): thuật ngữ kế toán thật, nhất quán mọi bề mặt.
- OPS không vào /fleet + /expenses: KHÔNG có requirement nào đòi mở — giữ nguyên thiết kế; đóng mục.

## 2026-10-09 (rạng sáng) — wave: retest round 8

Prod `371f297f` → `e9339ad1` (staging-verified từng bước: `443f5c14` → `463712eb` → `e9339ad1`).

### Shipped

- **Placeholder ngày giờ gọn đúng format** (081026230520): ô phân đoạn đọc 'HH:mm' / 'DD/MM/YYYY' — bỏ khoảng trắng thừa quanh ':' và '/' ở đúng một chỗ dùng chung (DateTimeSegments.css), phủ mọi bề mặt dùng segmented dates (form lô, popover hẹn giờ, filter DD/MM/YYYY toàn app). Red-first + đo glyph thật. Verdict 09-25 của FB-062 bị lead thu hồi đúng luật (revocation) — placeholder-spacing đã bị phản chứng; re-verdict đi theo thẻ này.
- **Guard chống double-booking xe phủ cả chuyến đang chạy** (081026230530): chuyến ACTIVE thiếu Giờ kết thúc từng VÔ HÌNH với guard phát lệnh/phân xe lại (đòi đủ 2 mốc giờ) — giờ chiếm xe trong 1 ca 8 giờ từ giờ chạy, đúng luật guard plan-row; cả 3 predicate đầu kéo/rơ-moóc/tài xế. Staging rung lead: tái tạo đúng kịch bản round 8 (seed occupant IN_TRANSIT thiếu end) → reassign 409 'Xe đầu kéo đã bị trùng lịch kế hoạch.', không ghi đột biến.
- **Mọi SĐT trên app lái xe bấm gọi được** (081026230540): SĐT liên hệ trên chi tiết chuyến giờ là tel: link; 4 điểm hiển thị SĐT đi qua MỘT pattern chia sẻ TelLink (strip whitespace trong href, hiển thị giữ nguyên) — chốt luôn 2 bug tiềm ẩn href chứa khoảng trắng.
- **Nút Xuất trên /debt + /profit có toast phản hồi** (081026230550 + đóng luôn regression FB-053 061026174602): 'Đã xuất báo cáo… ra tệp Excel.' đúng pattern /finance + /fleet/productivity — nhất quán toàn app.
- **Ô NGÀY GIỜ ĐÓNG TRẢ mở picker từ toàn bộ thân ô** (081026230510): vùng bấm picker đã co còn ~3px (luật caret-click cố ý 20/09 + fix placeholder thu hẹp khung) — click vùng trống thân ô giờ mở 'Chọn ngày giờ' (lịch + lưới giờ); click segment vẫn là caret đúng luật owner. KHÔNG phải regression từ quét toast/date-filter — round 7 pass là may mắn trúng khung.
- **Dọn seed QA khỏi invoice tracking** (081026230560, data staging): dòng fixture card 376 (NCC QA Lead 0510 / LEAD-QA-376-01) xóa qua API + UI verified sạch + đăng ký census. 2 tài khoản treasury ACB id 6/7 KHÔNG phải seed (tạo 29-09 bởi admin, trước wave seed) — giữ nguyên theo census của lead.

### Closes & rulings

- 20260925_46 (FB-062 gốc): verdict thu hồi 08/10 theo phản chứng round 8 — phần evidence 'không còn native date input' vẫn đúng; thẻ đã đóng lại trên evidence của fix.
- Đóng nhầm-premise: 061026174601 (trần 360px topbar search là thiết kế đã QA PASS, không phải regression), 061026174602 (toast export P&L đã có từ fix lớp này — đóng theo evidence chung).
- Ruling owner 09/10: chấm công CHỈ dành cho lái xe, không nhân sự văn phòng ('no office staff') — thẻ 051026231606 đóng kèm ruling; roster 'Danh sách nhân sự' lọc còn đúng lái xe tách thành thẻ 20261009_1. Còn mở: không còn mục mở — wording 'Phơi phiếu' GIỮ NGUYÊN theo lead ruling 09/10 (owner ủy quyền; thuật ngữ kế toán thật, nhất quán mọi bề mặt, trong thẻ 081026072303).

## 2026-10-08 (tối) — wave: fix-all take-over, retest round 7, VAT config

Prod `b90beff2` → `371f297f` (staging-verified từng bước, cuối tại `371f297f`).

### Shipped

- **Toast lỗi theo chính sách trên toàn app** (20261008_6): 63 site còn echo nguyên body lỗi vào toast (27 file) chuyển hết qua module chính sách action-error — toast phân quyền chỉ khi thao tác thật sự bị từ chối và nêu tên thao tác; abort/race không bao giờ ra toast. Bảng disposition từng site trong card.
- **Kế hoạch chi tiết lọc theo kỳ trên cả hai nhánh** (20261008_7): nhánh điều phối (container chưa phân tách tác vụ) trước đó bỏ qua khoảng tháng của topbar; giờ rows và số gán xe cùng tôn trọng kỳ như nhánh fulfillment, cùng cột ngày (ngày hẹn container theo giờ VN, fallback ngày giao dự kiến của lô).
- **Card 'Chứng từ giao hàng' gọn một hàng trên phone** (081026072302; lead landed theo chỉ đạo 'fix all', credit MiMo): trạng thái closed ở ≤640px giữ title một dòng, nút co giãn thay vì title xuống dòng — 56–62px trên 320–430px (trước đây phình ~80px ở dải hẹp); desktop không đổi.
- **Thuế suất VAT của công ty cấu hình được trong app** (081026104400-511): card mới tại /admin-center (0/5/8/10%; lần đầu chưa cấu hình đề xuất 8%), lưu vào bảng singleton mới (migration idx 138), đọc qua /api/vat-config. QA staging phát hiện và sửa 2 bug thật: GET 500 vì postgres.js trả cột timestamp dạng string, và cache 5 phút không evict sau khi lưu (giờ evict trên mỗi lần lưu thật).

### Non-repro closes (retest round 7)

- **'VI PHẠM T10/2026' dính chữ** (081026072301): không tái hiện ở bất kỳ build nào đo lại (local HEAD + staging, 1440/390) — JSX luôn có dấu cách thật; kết quả round 7 là artifact của phép đo text (nối text node kề nhau không chèn cách). Guard test pin nhãn đủ khoảng trắng.
- **5 item dấu/khoảng trắng bề mặt Kế toán** (081026072303): 4/5 không tái hiện ('Theo dõi hoàn cược' đúng, 'Cố định đội xe' nhất quán banner/legend, dòng chia lợi nhuận đủ khoảng trắng); header 'LỆNH' viết hoa đúng skin header toàn app. Không cần sửa code.

### Mở

- Wording nav 'Phơi phiếu' (081026072303 mục 4): house term dùng nhất quán trên mọi bề mặt (nav, tab, route /accounting/phoi-phieu); đổi hay giữ là quyết định product của owner.

## 2026-10-08 (chiều) — wave: 20261008_1–_5 sweep batch

Prod `7b1d0433` → `b90beff2` (staging-verified at `dc599a82`).

- **Ops wallet — Lịch sử chi phí có số full-set** (_2): 4 tab lọc ('Tất cả 15 / Cần bổ sung 0 / Đã ghi nhận 12 / Đã hủy 3') theo census mới native + legacy trip rows; bucket rỗng hiện 0 thấy được.
- **Mọi nút disabled tự giải thích** (_1): /shipments-debit, popover phân bổ, /dispatch-detail — DisabledActionTip (aria-disabled + lý do reachable hover/focus); sweep xong 2 surface live + 21 pin test.
- **Chip lọc điều phối có số đúng nghĩa union** (_3): 'Chưa gán xe 23 / Đã gán xe 19' — số hàng mỗi chip thực sự hiển thị trong view đang lọc (tap chứng minh 1-1).
- **Toast phân quyền nêu tên thao tác** (_4): không echo body lỗi trần; request abort không đẻ toast phân quyền (live-verified); 403 naming pin bằng test.
- **Tabs đọc số có khoảng trắng** (_5, lead-claimed theo chỉ đạo hoàn thành mọi thẻ): aria-label 'Tất cả 147' thay vì 'Tất cả147'; thị giác giữ nguyên. Cross-lane collision với ZAI trên cùng file được reconcile về một bản labelText-based.

## 2026-10-08 — wave: blocker decisions, ops overview, dispatch export, tab counts

Prod `1e688539` → `8897e3f2` (staging-verified at `a1dc8b1f` + QA rungs).

### Shipped

- **/ops — trang Tổng quan Ops** (card 081026095500): 3 chỉ số (lô chờ xử lý trong ngày giao dự kiến, xe đang chạy, số dư quỹ + yêu cầu chờ duyệt) tổng hợp từ endpoint có sẵn, 3 quick link tới /ops/orders, /ops/fleet-tracking, /ops/wallet. Guard opsOnly giữ nguyên; role khác về home của role đó.
- **/dispatch — Xuất file Excel** (card 081026093510): export data-driven — enabled khi có dữ liệu trong phạm vi lọc hiện tại; disabled kèm lý do thấy được (DisabledActionTip). Tệp `ke-hoach-tong-quat-<ngày>.xlsx` đúng dữ liệu lọc.
- **/shipments — tab trạng thái có số full-set** (card 081026093520): mọi tab (Tất cả / Chưa chốt lịch / Chờ điều xe / Chờ đối soát) hiển thị tổng theo filter từ `statusCounts` của API, không bao giờ lấy số dòng trang đang tải; bucket rỗng hiện 0, không để trống.
- **Năng suất — ô phần trăm một dòng by construction** (card 071026141600): token số+đơn vị là một text node nowrap (`NumericUnit`), header mang đủ nhãn. Hardening — lỗi gốc không tái hiện kể cả trước fix.
- **e-POD — nhãn "N tệp" một text node** (card 071026212510): badge đếm file là một span nowrap; sweep 18 vị trí số+đơn vị dính khả năng vỡ node trên toàn app.

### Rulings & closes (owner ủy quyền lead quyết 08/10)

- **Phát lệnh cần nhà xe** (card 397): chưa gán nhà xe thì KHÔNG có nút Phát lệnh — đúng workflow #359; không phải lỗi. Verified 2 chiều trên fixture tự dựng (assigned có fieldset, unassigned không có).
- Non-repro closes: toast 403 admin trên /customers (212000), search không lọc (205300, lần 2, role admin battery), nav race (093500 — chỉ cửa sổ <300ms nội tại, cold-context hiện skeleton ngay).
