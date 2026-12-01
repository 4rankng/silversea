// FB-104 (card 141026230810) — báo cáo Tổng hợp xếp lệnh tháng theo mẫu Excel:
// cột STT/Loại xe/Biển kiểm soát/Hình thức lương/Lái xe, lưới ký hiệu theo ngày
// có màu, cột tổng hợp.
// SIL-775 (khách chốt 09/11/2026): mỗi ngày Q tính 1 chuyến — "Tổng số chuyến"
// = Đ + K + Q, và cột 10 "Tỷ lệ kẹp ghép / ngày (%)" = kẹp / tổng × 100%.
// SIL-774: N = nghỉ tai nạn / nghỉ việc gia đình có phép (nền đỏ chữ trắng),
// P = nghỉ sửa xe / bảo dưỡng định kỳ (nền xám nhạt chữ đen); cột 6 đếm P,
// cột 7 đếm N.
// SIL-781 (id 904): 2 dòng chỉ số toàn đội xe PHÍA TRÊN dòng tiêu đề ngày
// ("Tổng lệnh kẹp/ngày" + "% Tỷ lệ kẹp ghép trong ngày"), 10 cột tổng hợp cuối
// dòng, màu K đậm / Chủ nhật vàng, lái xe INACTIVE có cả chuỗi ngày nền đỏ đậm.

import { render, screen, fireEvent } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SharedModule from '../components/shared';
import type { TimesheetDayCell, TimesheetDriverRow, TimesheetMonth } from '../api/timesheetClient';

const { listDrivers, listMonths, exportReport } = vi.hoisted(() => ({
  listDrivers: vi.fn(),
  listMonths: vi.fn(),
  exportReport: vi.fn(),
}));

vi.mock('../api/timesheetClient', () => ({
  listTimesheetDrivers: (...args: unknown[]) => listDrivers(...args),
  listTimesheetMonths: (...args: unknown[]) => listMonths(...args),
}));
vi.mock('../features/timesheet/monthly-report-export', () => ({
  exportTimesheetMonthlyReport: (...args: unknown[]) => exportReport(...args),
}));
vi.mock('../design-system/hooks/useMonthRoute', () => ({
  useMonthRoute: () => ({ month: 9, year: 2026, goPrev: vi.fn(), goNext: vi.fn() }),
}));
// Xuất Excel reports through useToast — the harness has no ToastProvider.
vi.mock('../components/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof SharedModule>()),
  useToast: () => ({ toast: vi.fn(), dismiss: vi.fn() }),
}));

import TimesheetMonthlyReportPage from './TimesheetMonthlyReportPage';

const day = (dayNumber: number, symbol: TimesheetDayCell['symbol'], isSunday = false): TimesheetDayCell => ({
  id: dayNumber,
  workDate: `2026-09-${String(dayNumber).padStart(2, '0')}`,
  symbol,
  trips: symbol === 'Q' ? 2 : symbol ? 1 : 0,
  isSunday,
  tripAdjustment: 0,
  note: null, source: 'MANUAL', enteredBy: null, enteredAt: null, adjustedBy: null, adjustedAt: null,
});

const salary = (trips: number, workdays: number) => ({
  mode: 'PER_TRIP' as const,
  symbolCounts: { K: 0, Q: 0, 'Đ': 0, L: 0, N: 0, P: 0 },
  symbolDays: { K: 0, Q: 0, 'Đ': 0, L: 0, N: 0, P: 0 },
  trips, workdays, standardDays: 0, paidSalaryDays: 0,
  bonusTrips: 0, perTripPay: 0, extraTripBonus: 0, dailyBasePay: 0, salaryTotal: 0,
});

const monthA: TimesheetMonth = {
  id: 1, driverId: 1, driverName: 'Tài xế A', year: 2026, month: 9,
  salaryMode: 'PER_TRIP', dailyBase: 200000, flatAmount: null,
  status: 'OPEN', reconciledBy: null, reconciledAt: null, reconcileNote: null, warnings: [],
  days: [day(1, 'K'), day(2, 'Q', true), day(3, 'N'), day(4, 'P')],
  salary: { ...salary(3, 2), symbolCounts: { K: 1, Q: 1, 'Đ': 0, L: 0, N: 1, P: 0 } },
};

const monthB: TimesheetMonth = {
  id: 2, driverId: 2, driverName: 'Tài xế B', year: 2026, month: 9,
  salaryMode: 'FLAT_MONTHLY', dailyBase: null, flatAmount: 10000000,
  status: 'OPEN', reconciledBy: null, reconciledAt: null, reconcileNote: null, warnings: [],
  days: [day(1, 'Đ'), day(2, 'Đ', true)],
  salary: { ...salary(2, 1), mode: 'FLAT_MONTHLY', symbolCounts: { K: 0, Q: 0, 'Đ': 2, L: 0, N: 0, P: 0 } },
};

// SIL-841 (15/11, thay SIL-775/SIL-810) — ví dụ chấp nhận của khách: 2 ngày Đ,
// 1 ngày K, 1 ngày Q → Số chuyến quay đầu = 2, Tổng số chuyến = 5,
// Tỷ lệ kẹp ghép = 20%.
const monthAc: TimesheetMonth = {
  id: 3, driverId: 3, driverName: 'Tài xế C', year: 2026, month: 9,
  salaryMode: 'PER_TRIP', dailyBase: 200000, flatAmount: null,
  status: 'OPEN', reconciledBy: null, reconciledAt: null, reconcileNote: null, warnings: [],
  days: [day(1, 'Đ'), day(2, 'Đ'), day(3, 'K'), day(4, 'Q')],
  salary: { ...salary(5, 4), symbolCounts: { K: 1, Q: 1, 'Đ': 2, L: 0, N: 0, P: 0 } },
};

// SIL-781 — lái xe đã nghỉ việc: cả chuỗi ngày phải tô nền đỏ đậm.
const monthD: TimesheetMonth = {
  id: 4, driverId: 4, driverName: 'Tài xế D', year: 2026, month: 9,
  salaryMode: 'PER_TRIP', dailyBase: null, flatAmount: null,
  status: 'OPEN', reconciledBy: null, reconciledAt: null, reconcileNote: null, warnings: [],
  days: [day(1, 'Đ'), day(2, 'N', true)],
  salary: salary(1, 1),
};

const drivers: TimesheetDriverRow[] = [
  { id: 3, name: 'Tài xế C', status: 'ACTIVE', plateNumber: '31L-11111', vehicleClass: 'Đầu kéo', monthId: 3, salaryMode: 'PER_TRIP', monthStatus: 'OPEN', defaultSalaryMode: 'PER_TRIP' },
  { id: 1, name: 'Tài xế A', status: 'ACTIVE', plateNumber: '29H-12345', vehicleClass: 'Đầu kéo', monthId: 1, salaryMode: 'PER_TRIP', monthStatus: 'OPEN', defaultSalaryMode: 'PER_TRIP' },
  { id: 2, name: 'Tài xế B', status: 'ACTIVE', plateNumber: '30K-67890', vehicleClass: 'Xe tải', monthId: 2, salaryMode: 'FLAT_MONTHLY', monthStatus: 'OPEN', defaultSalaryMode: 'FLAT_MONTHLY' },
  { id: 4, name: 'Tài xế D', status: 'INACTIVE', plateNumber: null, vehicleClass: null, monthId: 4, salaryMode: 'PER_TRIP', monthStatus: 'OPEN', defaultSalaryMode: 'PER_TRIP' },
];

function page() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TimesheetMonthlyReportPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  listDrivers.mockReset().mockResolvedValue(drivers);
  listMonths.mockReset().mockResolvedValue([monthA, monthB, monthAc, monthD]);
});

describe('Tổng hợp xếp lệnh tháng (FB-104 + SIL-781)', () => {
  it('mang đủ 10 cột tổng hợp và tên bảng theo kỳ', async () => {
    page();
    expect(await screen.findByText('TỔNG HỢP XẾP LỆNH THÁNG 09/2026')).toBeTruthy();
    await screen.findByText('29H-12345');
    const headers = [
      'STT', 'Loại xe', 'Biển kiểm soát', 'Hình thức lương', 'Lái xe',
      'Tổng lệnh đơn', 'Tổng lệnh kẹp', 'Số chuyến quay đầu', 'Tổng số chuyến',
      'Ngày công thực tế', 'Số ngày nghỉ được hưởng lương', 'Số ngày nghỉ phép', 'Ngày làm CN',
      'Tổng ngày công', 'Tỷ lệ kẹp ghép / ngày (%)',
    ];
    for (const header of headers) {
      // String name = exact match after whitespace normalization — regex would
      // treat the literal "(P)"/"(%)" as capture groups and never match.
      expect(screen.getByRole('columnheader', { name: header })).toBeTruthy();
    }
    expect(screen.getByText('31L-11111')).toBeTruthy();
    expect(screen.getAllByText('Lương theo chuyến (không trốn vé)').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Lương theo tháng (trốn vé)').length).toBeGreaterThan(0);
  });

  it('tổng hợp 10 cột theo dòng (SIL-841: mỗi ngày Q = 2 chuyến; SIL-774: cột 6 đếm P, cột 7 đếm N)', async () => {
    page();
    const rowA = (await screen.findByText('Tài xế A')).closest('tr') as HTMLElement;
    expect(rowA.querySelector('[data-label="Tổng lệnh đơn"]')?.textContent).toBe('0');
    expect(rowA.querySelector('[data-label="Tổng lệnh kẹp"]')?.textContent).toBe('1');
    // SIL-841 — mỗi ngày Q = 2 CHUYẾN quay đầu (thay SIL-810's 1 chuyến/ngày).
    expect(rowA.querySelector('[data-label="Số chuyến quay đầu"]')?.textContent).toBe('2');
    // Tổng số chuyến = Đ + K + 2·Q (ngày) = 0 + 1 + 2.
    expect(rowA.querySelector('[data-label="Tổng số chuyến"]')?.textContent).toBe('3');
    // K ngày 1 (không CN) — Q ngày 2 rơi vào Chủ nhật nên không tính ngày công.
    expect(rowA.querySelector('[data-label="Ngày công thực tế"]')?.textContent).toBe('1');
    expect(rowA.querySelector('[data-label="Số ngày nghỉ được hưởng lương"]')?.textContent).toBe('1');
    expect(rowA.querySelector('[data-label="Số ngày nghỉ phép"]')?.textContent).toBe('1');
    // Q chạy ngày Chủ nhật → đếm vào "Ngày làm CN".
    expect(rowA.querySelector('[data-label="Ngày làm CN"]')?.textContent).toBe('1');
    expect(rowA.querySelector('[data-label="Tổng ngày công"]')?.textContent).toBe('2');
    // 1 ô K / 3 tổng (K + 2·Q) = 33,3%.
    expect(rowA.querySelector('[data-label="Tỷ lệ kẹp ghép / ngày (%)"]')?.textContent).toBe('33.3%');

    // SIL-841 — ví dụ chấp nhận của khách: 2 Đ + 1 K + 1 Q → quay đầu 2, tổng 5, kẹp 1/5 = 20%.
    const rowAc = (await screen.findByText('Tài xế C')).closest('tr') as HTMLElement;
    expect(rowAc.querySelector('[data-label="Số chuyến quay đầu"]')?.textContent).toBe('2');
    expect(rowAc.querySelector('[data-label="Tổng số chuyến"]')?.textContent).toBe('5');
    expect(rowAc.querySelector('[data-label="Ngày công thực tế"]')?.textContent).toBe('4');
    expect(rowAc.querySelector('[data-label="Tỷ lệ kẹp ghép / ngày (%)"]')?.textContent).toBe('20%');
  });

  it('2 dòng chỉ số toàn đội xe nằm TRÊN dòng tiêu đề ngày', async () => {
    page();
    await screen.findByText('Tài xế A');
    const kepRow = screen.getByText('Tổng lệnh kẹp/ngày').closest('tr') as HTMLElement;
    const pctRow = screen.getByText('% Tỷ lệ kẹp ghép trong ngày').closest('tr') as HTMLElement;
    // Cả hai dòng chỉ số phải nằm trong thead, phía trên dòng tiêu đề ngày.
    expect(kepRow.tagName).toBe('TR');
    expect(kepRow.parentElement?.tagName).toBe('THEAD');
    expect(pctRow.parentElement?.tagName).toBe('THEAD');
    // Dòng tiêu đề ngày nằm NGAY DƯỚI hai dòng chỉ số (th trong thead nhận
    // accessible name ghép không khoảng cách — "1T3" — nên kiểm tra cấu trúc).
    const dayHeaderRow = pctRow.nextElementSibling as HTMLElement;
    expect(dayHeaderRow?.tagName).toBe('TR');
    expect(dayHeaderRow?.parentElement?.tagName).toBe('THEAD');
    expect([...dayHeaderRow.querySelectorAll('th')].some(th => (th.textContent ?? '').startsWith('1'))).toBe(true);
    // ngày 1: A=K, B=Đ, C=Đ, D=Đ → 1 kẹp / 4 lệnh = 25%
    expect(kepRow.querySelector('[class*="ts-report__cell"]')?.textContent).toBe('1');
    expect(pctRow.querySelector('[class*="ts-report__cell"]')?.textContent).toBe('25%');
  });

  it('màu ô theo spec REV 2: K đậm, Chủ nhật vàng, N nền đỏ chữ trắng, P nền xám nhạt in hoa', async () => {
    page();
    const rowA = (await screen.findByText('Tài xế A')).closest('tr') as HTMLElement;
    // K ngày 1 — chữ đậm trên nền trắng.
    expect(rowA.querySelector('[data-label="Ngày 1"]')?.className).toContain('ts-report__sym--k');
    // Chủ nhật ngày 2 — nền vàng.
    expect(rowA.querySelector('[data-label="Ngày 2"]')?.className).toContain('ts-report__cell--sunday');
    // N ngày 3 — nền đỏ.
    expect(rowA.querySelector('[data-label="Ngày 3"]')?.className).toContain('ts-report__cell--n');
    // P ngày 4 — nền xám nhạt, chữ đen in hoa (Folio Ch.6 §6.4).
    expect(rowA.querySelector('[data-label="Ngày 4"]')?.className).toContain('ts-report__cell--p');
    // quy ước ký hiệu in đầu báo cáo
    for (const symbol of ['K', 'Q', 'Đ', 'L', 'N', 'P']) {
      expect(screen.getAllByText(new RegExp(`^${symbol}`)).length).toBeGreaterThan(0);
    }
  });

  it('lái xe INACTIVE: cả chuỗi ngày tô nền đỏ đậm (nghỉ hẳn)', async () => {
    page();
    const rowD = (await screen.findByText('Tài xế D')).closest('tr') as HTMLElement;
    expect(rowD.querySelector('[data-label="Ngày 1"]')?.className).toContain('ts-report__cell--quit');
    expect(rowD.querySelector('[data-label="Ngày 2"]')?.className).toContain('ts-report__cell--quit');
    // Chuỗi đỏ đè cả ký hiệu trên dòng nghỉ hẳn.
    expect(rowD.querySelector('[data-label="Ngày 1"]')?.textContent).toBe('Đ');
    // Dòng nghỉ việc in nhãn chữ cạnh tên — nghĩa không chỉ bằng màu.
    expect(rowD.querySelector('[data-label="Lái xe"]')?.textContent).toContain('Đã nghỉ việc');
    // Lái xe ACTIVE không dính class chuỗi đỏ.
    const rowA = (await screen.findByText('Tài xế A')).closest('tr') as HTMLElement;
    expect(rowA.querySelector('[data-label="Ngày 1"]')?.className).not.toContain('ts-report__cell--quit');
  });
});

// SIL-802 review (Major 1) — legend của CHÍNH trang báo cáo đứng NGOÀI bảng
// .ts-report, nên class ts-report__sym--q trên span không bao giờ khớp rule
// (descendant-scoped): chữ Q của legend rơi mực mặc định, đúng lớp lỗi (b)
// của ticket. Chữ Q phải mang class ts-legend-sym--q (rule trong
// TimesheetGridPage.css, được @import ở đây).
describe('SIL-802 — legend Q của báo cáo đội xe đọc xanh dương', () => {
  it('chữ Q của legend mang class xanh trên chữ, không chỉ trên span', async () => {
    page();
    const legendQ = await screen.findByText('Q', { selector: 'b.ts-legend-sym--q' });
    expect(legendQ.textContent).toBe('Q');
  });
});

// SIL-802 FAIL 5078 (r21) — ô Q rơi CỘT Chủ nhật trên lưới đội xe vẫn chữ
// tối (QA đo rgb(16,24,16)): symbol class và tint CN cùng nằm trên MỘT td,
// rule CN đứng sau cùng specificity nên đè màu xanh. Rule td-level mới đặt
// lại màu xanh cho đúng tổ hợp, không đụng chuỗi đỏ nghỉ việc.
describe('SIL-802 — Q trên cột Chủ nhật của lưới báo cáo vẫn xanh', () => {
  const reportCss = readFileSync(resolve(process.cwd(), 'src/pages/TimesheetMonthlyReportPage.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  it('rule td-level tô xanh cho tổ hợp sym--q × cell--sunday, loại trừ chuỗi nghỉ việc', () => {
    const sundayQ = reportCss.match(/\.ts-report td\.ts-report__sym--q\.ts-report__cell--sunday:not\(\.ts-report__cell--quit\)\s*\{[^}]*\}/)?.[0] ?? '';
    expect(sundayQ).toContain('color: var(--chip-open-text)');
    expect(sundayQ).not.toContain('--info-text');
  });

  it('ô Q ngày Chủ nhật mang CẢ hai class trên cùng td (DOM law của rule mới)', async () => {
    page();
    const sundayQ = await screen.findByText('Q', { selector: 'td.ts-report__sym--q.ts-report__cell--sunday' });
    expect(sundayQ.className).toContain('ts-report__sym--q');
    expect(sundayQ.className).toContain('ts-report__cell--sunday');
  });
});

// SIL-841 (QA fail fd0f7f14) — legend của báo cáo đội xe mang chú thích ngày
// công: L/P '+ngày công', N '−1 ngày phép (sau ngày đầu)'.
describe('SIL-841 — legend workday annotations trên báo cáo đội xe', () => {
  it('L/P ghi +ngày công và N ghi −1 ngày phép', async () => {
    page();
    await screen.findByText('Tài xế A');
    expect(screen.getAllByText(/· \+ngày công/).length).toBe(2);
    expect(screen.getAllByText(/· −1 ngày phép \(sau ngày đầu\)/).length).toBe(1);
  });
});

// Xuất Excel — nút toolbar tải .xlsx của tháng đang xem; nội dung workbook
// đi qua buildMonthlyReportWorkbook (monthly-report-export.test.ts pin hợp
// đồng 1:1 với lưới), trang chỉ phải truyền đúng dữ liệu lưới đang hiển thị.
describe('Xuất Excel trên Tổng hợp xếp lệnh tháng', () => {
  it('nút toolbar xuất đúng tháng đang xem, khóa khi đang xuất', async () => {
    // Đợi dữ liệu tháng về — nút khóa khi lưới còn trống (đang tải).
    exportReport.mockReset().mockImplementation(() => new Promise(() => {}));
    page();
    await screen.findByText('Tài xế A');
    const button = screen.getByRole('button', { name: 'Xuất Excel' });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);
    await screen.findByRole('button', { name: 'Đang xuất…' });
    expect((screen.getByRole('button', { name: 'Đang xuất…' }) as HTMLButtonElement).disabled).toBe(true);
    expect(exportReport).toHaveBeenCalledTimes(1);
    const input = exportReport.mock.calls[0][0] as { month: number; year: number };
    expect(input.month).toBe(9);
    expect(input.year).toBe(2026);
  });

  it('tháng trống: nút xuất bị khóa', async () => {
    listMonths.mockResolvedValue([]);
    page();
    await screen.findByText('Chưa có bảng chấm công trong tháng này.');
    expect((screen.getByRole('button', { name: 'Xuất Excel' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('lỗi xuất hiện cảnh báo thay vì im lặng', async () => {
    exportReport.mockReset().mockRejectedValue(new Error('boom'));
    page();
    await screen.findByText('Tài xế A');
    fireEvent.click(screen.getByRole('button', { name: 'Xuất Excel' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('alert').textContent).toContain('Không xuất được');
    // Hết phiên xuất, nút trở lại nhãn thường.
    expect(screen.getByRole('button', { name: 'Xuất Excel' })).toBeTruthy();
  });
});
