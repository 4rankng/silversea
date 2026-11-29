# SIL-1410 (id 1810) — B6: /dashboard chart ~90% trống sau T11 + nhãn đè + header/KPI lệch + /customers công nợ quá hạn

Case ID: TC-SIL1410-01 (chart domain/series + nhãn giá trị) — có fix; TC-SIL1410-02 (header/KPI cùng nguồn, ₫) — có fix; TC-SIL1410-03/04/05 — verify-only (fix đã có trên main).
Feature: /dashboard (biểu đồ doanh thu–lợi nhuận gộp theo tháng, dải KPI, header wf-sum), /customers CÔNG NỢ QUÁ HẠN.

## Đặc tả (nguồn: thẻ SIL-1410, report Silversea Staging Build2 = build 134baa67)
- Revenue chart ~90% trống sau T11; nhãn '185,5Tr'/'181,9Tr' đè lên nhau.
- 52 đầu kéo vs 113 CHUYẾN ĐANG CHAY (trộn phạm vi số).
- Lợi nhuận ròng ▲ 4614.2% khi doanh thu kỳ trước = 0.
- Header 185.5M vs KPI 181.0M lệch.
- /customers CONG NO QUA HAN 5.5tr nhưng Long Minh 83.1tr.
- Fix yêu cầu: trục x/series + nhãn offset; tách số xe vs số chuyến; hiện 'Mới' khi baseline 0; thống nhất SQL aggregation doanh thu + công nợ quá hạn.

## Triage (build 134baa67 → HEAD, chẩn đoán 29/11)
- 'Mới' khi baseline 0 + tách số xe/chuyến: ĐÃ có trên main — `05d1be16` (SIL-1343 · SIL-1314) + `3bb2f21a` (SIL-1314, tính đội xe trên ĐẦU KÉO). Verify xanh @HEAD: utils netProfitMoM 3/3 (case Oct doanh thu 0 / net ~3.8tr → 'Mới') + dashboard-presenters 40/40 (95 chuyến / 49 xe passthrough, caption nêu phạm vi từng số).
- /customers 5.5tr vs 83.1tr: ĐÃ có trên main — `c827776c` (SIL-1316 · SIL-1344): KPI đọc TIỀN quá hạn hợp đồng (Σ overdueAmount — money twin của maxOverdueDays), KHÔNG còn cộng dải tuổi d30+d60+over90; 1 nguồn sự thật với dòng 'quá hạn N ngày · X' + /config/customers + /dashboard. Verify xanh @HEAD: BE aging-overdue-amount + aging-overdue-due-date 6/6 (dải 4.5tr ≠ hợp đồng 83.1tr).
- Header/KPI lệch: hai thẻ đã cùng bind một biến `revenue` ngay trong build — vector gây lệch thực tế là counter animation ghi `el.textContent` giữa chừng (181.0M ≈ frame ~0.64s của đích 185.5M trên outExpo 1200ms; month switch giữa chừng còn có thể kẹt giá trị cũ). Cùng lớp với DebtListPage band (SIL-599 C4: tiền không đi qua count-up). Có fix trong commit này.
- Chart: cơ chế còn sống trên main (slice leading-trim + X mapping + nhãn). Có fix trong commit này.

## Fix (commit này)
- `finance-derived.ts` deriveMonthlyFinanceChart: giữ đủ tháng đầu năm tới tháng cuối có số liệu (bỏ leading-trim) — trục x đúng slot tháng; slice `[T11]` cũ ghim điểm vào lề trái nên ~90% plot trống sau T11. Trailing trim GIỮ: tháng tương lai không được kéo area về 0.
- `RevenueTrendChart.tsx`: nhãn giá trị clamp text-safe band ở MỌI bề rộng (cũ W<640-only — tháng biên canvas rộng đè caption trục y / tràn canvas); cặp rev/gross giữ khoảng cách baseline tối thiểu `LABEL_PAIR_MIN_GAP_PX = 15` quanh midpoint khi hai mark vào dải va chạm (làn cũ Y−9 / Y+16 chồng nhau khi mark chênh ~10–35px — lớp '185,5Tr đè 181,9Tr').
- `DashboardPage.tsx`: KPI tiền render TĨNH — bỏ count-up `animateCounters` + `valueRef`/`kpiRefs` (transient là vector header 185.5M vs KPI 181.0M); đơn vị KPI `<i>đ</i>` → `<i>₫</i>` (₫ là ký hiệu VND duy nhất — không trộn đ/₫).
- `useDashboardAnimations.ts`: xóa `animateCounters` (dead sau khi DashboardPage bỏ).
- `useDashboardQueries.ts` useYearlyPnl: batch 12 tháng seed `qk.dashboard.pnl` từng tháng — chart mark / KPI / header cùng một snapshot ('1 nguồn sự thật' cho doanh thu, cùng phép với c827776c).

## Automated pins (commit này)
- `RevenueTrendChart.sil1410-label-offset.test.tsx` 3/3: cặp va chạm cách đúng `LABEL_PAIR_MIN_GAP_PX` quanh midpoint lane (tham chiếu cy mark); cặp thoáng giữ nguyên làn; tháng biên canvas rộng clamp clear caption + clear canvas, tâm chung theo mark rộng hơn.
- `useDashboardQueries.test.tsx` 2/2: tháng đọc sau batch dùng entry batch (12 fetch, không 13); generation batch mới thay entry tháng — chart/KPI hội tụ.
- `DashboardPage.styles.test.ts` +3: KPI và header cùng bind `revenue`; source không còn `animateCounters`/`valueRef`; đơn vị `<i>₫</i>` không `<i>đ</i>`.
- Cập nhật pin cũ theo hợp đồng mới: `finance-recognized-chart.test.ts` (tháng đầu giữ lại — T1..T10, currentIdx 9), `RevenueTrendChart.sil1360-labels.test.tsx` wide pin (edge clamp thay 'unclamped byte-exact' — interior geometry giữ nguyên).
- Kế cận re-run: chart + dashboard + FinancePage families 8 files / 55 tests PASS · `tsc -b` FE 0 lỗi phạm vi ticket · BE aging 6/6 PASS (verify `c827776c`).

## Quy tắc hiển thị (shipmate-uiux doctrine)
- Con số phải trả lời đúng câu hỏi ('misleads the user' là HIGH): header/KPI cùng một nguồn, render tĩnh — không transient lệch; tiền KHÔNG đi qua count-up (tiền lệ SIL-599 C4 DebtListPage band).
- Nhãn giá trị không truncate/đè (trigger #9/#5 ở lớp nhãn): clamp text-safe band mọi bề rộng + khoảng cách cặp tối thiểu.
- '3.978.000 ₫' — ₫ là ký hiệu VND duy nhất (SIL-1390 family), không trộn đ/₫.
- RULING OWNER 29/11 (Folio 10.209): 16px input / 44px target BỊ BÃI BỎ tuyệt đối — mobile chạm theo mật độ 11px/12px dense; hồ sơ này không thêm bất kỳ yêu cầu 16px/44px nào (KPI 16px value desktop giữ nguyên).

## Not covered bởi hồ sơ này
- Count-up hero ở /profit + forwarder pages (không phải dải KPI tiền dashboard) — nếu owner muốn luật 'tiền không count-up' toàn app → ticket riêng.
- Report items 124 (giám đốc thêm user — đúng KB), 127 (Eye toggle — trùng 110), 128 (chuông — xóa by design): ruling 29/11 — KHÔNG làm, ngoài phạm vi 2 ticket.
- Biểu đồ /finance dùng chung component — đổi theo hợp đồng mới (tháng đầu hiển thị, edge clamp); data SIL-1265 nguyên vẹn.
