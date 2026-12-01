// FB-101 (card 141026230780) — chấm công không bị ẩn với kế toán: mở lưới
// xem được cho ACCOUNTANT nhưng ô read-only và KHÔNG có nút "Lưu lưới" (backend
// chặn ghi lưới ngoài dispatcherOrAbove); Điều vận vẫn nhập bình thường.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '@tingting/shared';
import type { TimesheetDayCell, TimesheetDriverRow, TimesheetMonth } from '../api/timesheetClient';

const { listDrivers, listMonths, saveDays, createMonth, updateMode, currentUser, toast } = vi.hoisted(() => ({
  listDrivers: vi.fn(),
  listMonths: vi.fn(),
  saveDays: vi.fn(),
  createMonth: vi.fn(),
  updateMode: vi.fn(),
  toast: vi.fn(),
  currentUser: { userId: 1, role: 'DISPATCHER' as string },
}));

vi.mock('../api/timesheetClient', () => ({
  listTimesheetDrivers: (...args: unknown[]) => listDrivers(...args),
  listTimesheetMonths: (...args: unknown[]) => listMonths(...args),
  saveTimesheetDays: (...args: unknown[]) => saveDays(...args),
  createTimesheetMonth: (...args: unknown[]) => createMonth(...args),
  updateTimesheetMode: (...args: unknown[]) => updateMode(...args),
}));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: currentUser }) }));
vi.mock('../design-system/hooks/useMonthRoute', () => ({
  useMonthRoute: () => ({ month: 10, year: 2026, goPrev: vi.fn(), goNext: vi.fn() }),
}));
vi.mock('../components/shared', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useToast: () => ({ toast, dismiss: vi.fn() }),
}));

import TimesheetGridPage from './TimesheetGridPage';

const day = (workDate: string, overrides: Partial<TimesheetDayCell> = {}): TimesheetDayCell => ({
  id: 1, workDate, symbol: null, trips: 0, isSunday: false, tripAdjustment: 0,
  note: null, source: 'MANUAL', enteredBy: null, enteredAt: null, adjustedBy: null, adjustedAt: null,
  ...overrides,
});

const driver: TimesheetDriverRow = {
  id: 1, name: 'Tài xế A', status: 'ACTIVE', plateNumber: '29H-12345', vehicleClass: 'Đầu kéo',
  monthId: 5, salaryMode: 'PER_TRIP', monthStatus: 'OPEN', defaultSalaryMode: 'PER_TRIP',
};

const month: TimesheetMonth = {
  id: 5, driverId: 1, driverName: 'Tài xế A', year: 2026, month: 10,
  salaryMode: 'PER_TRIP', dailyBase: null, flatAmount: null,
  status: 'OPEN', reconciledBy: null, reconciledAt: null, reconcileNote: null,
  days: [day('2026-10-05'), day('2026-10-06', { symbol: 'K', trips: 1 })],
  salary: {
    trips: 1, workdays: 1, standardDays: 2, paidSalaryDays: 2,
    symbolCounts: { K: 1, Q: 0, 'Đ': 0, L: 0, N: 0, P: 0 },
    symbolDays: { K: 1, Q: 0, 'Đ': 0, L: 0, N: 0, P: 0 },
    bonusTrips: 0, perTripPay: 300000, extraTripBonus: 0, dailyBasePay: 0,
    salaryTotal: 300000, mode: 'PER_TRIP',
  },
  warnings: [],
};

function page() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TimesheetGridPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  listDrivers.mockReset().mockResolvedValue([driver]);
  listMonths.mockReset().mockResolvedValue([month]);
  saveDays.mockReset();
  createMonth.mockReset().mockResolvedValue(month);
  updateMode.mockReset().mockResolvedValue(month);
  toast.mockReset();
  currentUser.role = Role.DISPATCHER;
});

describe('TimesheetGridPage role surface (FB-101)', () => {
  it('Điều vận nhập được lưới và có nút Lưu lưới', async () => {
    page();
    expect(await screen.findByRole('button', { name: /Lưu lưới/ })).toBeVisible();
    const cells = await screen.findAllByRole('textbox');
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) expect(cell).not.toHaveAttribute('readonly');
  });

  it('kế toán xem được lưới (ô read-only) nhưng không có nút Lưu lưới', async () => {
    currentUser.role = Role.ACCOUNTANT;
    page();
    await screen.findAllByRole('textbox');
    expect(screen.queryByRole('button', { name: /Lưu lưới/ })).toBeNull();
    for (const cell of screen.getAllByRole('textbox')) expect(cell).toHaveAttribute('readonly');
  });

  it('Vận hành (OPS — hoangnh, SIL-862) nhập được lưới và có nút Lưu lưới', async () => {
    currentUser.role = Role.OPS;
    page();
    expect(await screen.findByRole('button', { name: /Lưu lưới/ })).toBeVisible();
    const cells = await screen.findAllByRole('textbox');
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) expect(cell).not.toHaveAttribute('readonly');
  });

  it('seat legacy FORWARDER vẫn là ghế OPS (SIL-862): nhập được lưới', async () => {
    currentUser.role = 'FORWARDER';
    page();
    expect(await screen.findByRole('button', { name: /Lưu lưới/ })).toBeVisible();
    for (const cell of await screen.findAllByRole('textbox')) expect(cell).not.toHaveAttribute('readonly');
  });
});

describe('TimesheetGridPage — nút Lưu lưới một hàng icon + chữ (SIL-1299)', () => {
  it('icon nằm ở slot iconLeading (sibling label span), không nằm trong children', async () => {
    page();
    const btn = await screen.findByRole('button', { name: /Lưu lưới/ });
    expect(btn.querySelector('svg[data-icon="leading"]')).toBeTruthy();
    // icon chèn trong label span bị preflight tách dòng (svg display:block).
    expect(btn.querySelector('span[data-text] svg')).toBeNull();
  });
});

describe('mở bảng chấm công (FB-102/FB-103 — card 141026230790/230800)', () => {
  it('tháng chưa có bảng: kế toán mở bảng với hình thức lương mặc định Lương theo chuyến', async () => {
    currentUser.role = Role.ACCOUNTANT;
    listMonths.mockReset().mockResolvedValue([]);
    page();
    fireEvent.click(await screen.findByRole('button', { name: /Mở bảng chấm công/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /Mở bảng/ }));
    await waitFor(() => expect(createMonth).toHaveBeenCalledWith({
      driverId: 1, year: 2026, month: 10, salaryMode: 'PER_TRIP', dailyBase: null,
    }));
  });

  it('chọn Lương theo tháng (trốn vé) + lương tháng cố định khi mở bảng', async () => {
    currentUser.role = Role.ACCOUNTANT;
    listMonths.mockReset().mockResolvedValue([]);
    page();
    fireEvent.click(await screen.findByRole('button', { name: /Mở bảng chấm công/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /Hình thức lương/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lương theo tháng (trốn vé)' }));
    // SIL-1413 (id 1813) supersession 2026-11-29: ₫ là ký hiệu VND duy nhất
    fireEvent.change(within(dialog).getByLabelText('Lương tháng cố định (₫)'), { target: { value: '10000000' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /^Mở bảng$/ }));
    await waitFor(() => expect(createMonth).toHaveBeenCalledWith({
      driverId: 1, year: 2026, month: 10, salaryMode: 'FLAT_MONTHLY', flatAmount: 10000000,
    }));
  });

  it('OPS (SIL-862) mở bảng chấm công được khi tháng chưa có bảng', async () => {
    currentUser.role = Role.OPS;
    listMonths.mockReset().mockResolvedValue([]);
    page();
    fireEvent.click(await screen.findByRole('button', { name: /Mở bảng chấm công/ }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  // FB-103 (ticket 171026215600) — modal mở với chế độ mặc định CỦA LÁI XE
  // (đặt trong dialog "Sửa lương cứng" / dialog sửa lái xe), không ép PER_TRIP.
  it('mở bảng với sẵn chế độ của lái xe khi lái xe đặt Lương theo tháng', async () => {
    currentUser.role = Role.ACCOUNTANT;
    listDrivers.mockReset().mockResolvedValue([{ ...driver, defaultSalaryMode: 'FLAT_MONTHLY' as const }]);
    listMonths.mockReset().mockResolvedValue([]);
    page();
    fireEvent.click(await screen.findByRole('button', { name: /Mở bảng chấm công/ }));
    const dialog = await screen.findByRole('dialog');
    // Select hiển thị sẵn chế độ của lái xe — không cần chọn lại.
    const modeTrigger = within(dialog).getByRole('button', { name: /Hình thức lương/ });
    expect(modeTrigger.textContent).toContain('Lương theo tháng (trốn vé)');
    fireEvent.change(within(dialog).getByLabelText('Lương tháng cố định (₫)'), { target: { value: '9000000' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /^Mở bảng$/ }));
    await waitFor(() => expect(createMonth).toHaveBeenCalledWith({
      driverId: 1, year: 2026, month: 10, salaryMode: 'FLAT_MONTHLY', flatAmount: 9000000,
    }));
  });
});

// SIL-842 (CR-008 Task 2.2, KH 15/11) — Điều vận (dungnv) mở /timesheet bị kẹt
// ở "Kế toán mở bảng trước": tháng chưa có bảng thì vai trò thao tác lưới TỰ
// khởi tạo khi mở trang (POST /months không gửi salaryMode — service lấy chế độ
// mặc định của lái xe). Kế toán giữ nguyên đường mở chủ động qua dialog.
describe('SIL-842 — tự khởi tạo lưới chấm công cho vai trò thao tác', () => {
  it('Điều vận mở trang là bảng tháng tự mở — không đợi Kế toán, không dialog', async () => {
    listDrivers.mockReset().mockResolvedValue([{ ...driver, monthId: null }]);
    listMonths.mockReset().mockResolvedValue([]);
    page();
    await waitFor(() => expect(createMonth).toHaveBeenCalledWith({ driverId: 1, year: 2026, month: 10 }));
    // Không gửi salaryMode — service chốt theo chế độ mặc định của lái xe.
    expect(createMonth.mock.calls[0][0]).not.toHaveProperty('salaryMode');
    expect(createMonth).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('MANAGER (vai trò thao tác lưới) cũng được tự khởi tạo', async () => {
    currentUser.role = Role.MANAGER;
    listDrivers.mockReset().mockResolvedValue([{ ...driver, monthId: null }]);
    listMonths.mockReset().mockResolvedValue([]);
    page();
    await waitFor(() => expect(createMonth).toHaveBeenCalledWith({ driverId: 1, year: 2026, month: 10 }));
  });

  it('Kế toán cũng TỰ mở lưới khi chọn lái xe — không cần dialog khởi tạo thủ công (SIL-1479)', async () => {
    // ATT-01/Folio ch.6: "Accounting tương tự" — trước đây ghế này luôn thấy
    // thông báo thiếu lưới + nút mở tay, lưới chỉ mở sau xác nhận dialog.
    currentUser.role = Role.ACCOUNTANT;
    listDrivers.mockReset().mockResolvedValue([{ ...driver, monthId: null }]);
    listMonths.mockReset().mockResolvedValue([]);
    page();
    await waitFor(() => expect(createMonth).toHaveBeenCalledWith({ driverId: 1, year: 2026, month: 10 }));
    expect(createMonth.mock.calls[0][0]).not.toHaveProperty('salaryMode');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('tự khởi tạo lỗi thì Điều vận vẫn mở bảng được bằng tay — không chết màn hình', async () => {
    listDrivers.mockReset().mockResolvedValue([{ ...driver, monthId: null }]);
    listMonths.mockReset().mockResolvedValue([]);
    createMonth.mockReset().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(month);
    page();
    await waitFor(() => expect(createMonth).toHaveBeenCalledTimes(1));
    const openBtn = await screen.findByRole('button', { name: /Mở bảng chấm công/ });
    fireEvent.click(openBtn);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^Mở bảng$/ }));
    await waitFor(() => expect(createMonth).toHaveBeenCalledTimes(2));
  });
});

// SIL-1479 (ATT-01, Folio ch.6) — "Luoi cham cong thang hien tai phai tu mo khi
// chon lai xe": chọn lái xe → lưới mở NGAY, không cần dialog khởi tạo thủ công.
describe('SIL-1479 — lưới tháng tự mở khi chọn lái xe', () => {
  it('chọn lái xe khác (tháng chưa có bảng) là lưới tự mở ngay cho lái xe đó', async () => {
    listDrivers.mockReset().mockResolvedValue([
      { ...driver, monthId: null },
      { ...driver, id: 2, name: 'Tài xế B', monthId: null },
    ]);
    listMonths.mockReset().mockResolvedValue([]);
    page();
    await waitFor(() => expect(createMonth).toHaveBeenCalledWith({ driverId: 1, year: 2026, month: 10 }));
    fireEvent.click(screen.getByRole('button', { name: 'Tài xế sau' }));
    await waitFor(() => expect(createMonth).toHaveBeenCalledWith({ driverId: 2, year: 2026, month: 10 }));
    // Tự mở — không dialog khởi tạo thủ công nào xuất hiện.
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('tự khởi tạo lỗi thì CHỌN LẠI xe là tự thử mở lại — không kẹt ở nút mở tay', async () => {
    listDrivers.mockReset().mockResolvedValue([{ ...driver, monthId: null }]);
    listMonths.mockReset().mockResolvedValue([]);
    createMonth.mockReset().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(month);
    page();
    await waitFor(() => expect(createMonth).toHaveBeenCalledTimes(1));
    // Chọn lại chính lái xe đó (stepper một xe quay về chính nó) — lần thử mới.
    fireEvent.click(screen.getByRole('button', { name: 'Tài xế sau' }));
    await waitFor(() => expect(createMonth).toHaveBeenCalledTimes(2));
    expect(createMonth.mock.calls[1][0]).toEqual({ driverId: 1, year: 2026, month: 10 });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('SIL-649 — Driver timesheet empty-state redesign & stray stripe extermination', () => {
  it('renders centered empty-state card with dynamic month title and guidance text for dispatcher', async () => {
    currentUser.role = Role.DISPATCHER;
    listMonths.mockReset().mockResolvedValue([]);
    const { container } = page();

    // 1. Dynamic month title derived from useMonthRoute (10/2026)
    const title = await screen.findByRole('heading', { level: 3, name: 'Chưa có bảng chấm công tháng 10/2026' });
    expect(title).toBeVisible();

    // 2. SIL-842 — guidance bỏ luật "Kế toán mở bảng trước"; nút mở bảng là
    // hành động thật của mọi vai trò thao tác lưới (không còn dead button).
    expect(screen.getByText('Mở bảng chấm công để khởi tạo lưới cho lái xe trong tháng này.')).toBeVisible();
    expect(await screen.findByRole('button', { name: /Mở bảng chấm công/ })).toBeVisible();

    // 3. Centered empty card container
    const emptyCard = container.querySelector('.ts-empty-card');
    expect(emptyCard).not.toBeNull();
    expect(emptyCard?.querySelector('.ds-empty-state')).not.toBeNull();

    // 4. Month navigation inside containerized toolbar
    const toolbar = container.querySelector('.ts-toolbar');
    expect(toolbar).not.toBeNull();
    const monthPicker = toolbar?.querySelector('.ts-month-picker');
    expect(monthPicker).not.toBeNull();
    expect(monthPicker?.querySelector('.ts-period')?.textContent).toBe('Tháng 10/2026');
  });

  it('renders primary CTA Mở bảng chấm công inside empty card for accountant', async () => {
    currentUser.role = Role.ACCOUNTANT;
    listMonths.mockReset().mockResolvedValue([]);
    const { container } = page();

    const emptyCard = container.querySelector('.ts-empty-card');
    expect(emptyCard).not.toBeNull();

    const openBtn = await screen.findByRole('button', { name: /Mở bảng chấm công/ });
    expect(openBtn).toBeVisible();
    expect(emptyCard?.contains(openBtn)).toBe(true);
  });

  it('exterminates stray stripe artifact when driver list is empty or populated', async () => {
    // When no drivers exist: .ts-driver-select is completely absent from DOM (no 0-width ghost container)
    listDrivers.mockReset().mockResolvedValue([]);
    listMonths.mockReset().mockResolvedValue([]);
    const { container: emptyContainer } = page();

    await screen.findByText('Chưa có bảng chấm công tháng 10/2026');
    expect(emptyContainer.querySelector('.ts-driver-select')).toBeNull();

    // When drivers exist: .ts-driver-select is rendered with proper driver option without collapse
    listDrivers.mockReset().mockResolvedValue([driver]);
    const { container: populatedContainer } = page();

    const driverSelect = await waitFor(() => {
      const el = populatedContainer.querySelector('.ts-driver-select');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(driverSelect).toBeVisible();
    expect(within(driverSelect as HTMLElement).getByRole('button', { name: /Chọn lái xe/ })).toBeVisible();
  });
});

describe('SIL-737 — marker nguồn ô lưới', () => {
  it('ô tự ghi mang data-source AUTO; ô Điều vận gõ tay vào thì đổi sang MANUAL', async () => {
    listMonths.mockReset().mockResolvedValue([{
      ...month,
      days: [day('2026-10-05', { symbol: 'Đ', trips: 1, source: 'AUTO' })],
    }]);
    page();
    const cells = await screen.findAllByRole('textbox');
    expect(cells[0]).toHaveAttribute('data-source', 'AUTO');

    // Điều vận gõ tay vào ô tự ghi → ô đó thuộc của người, không còn là ô tự ghi.
    fireEvent.keyDown(cells[0], { key: 'q' });
    await waitFor(() => expect(screen.getAllByRole('textbox')[0]).toHaveAttribute('data-source', 'MANUAL'));
  });

  it('QA13-11 — ô có dấu vân chỉnh tay (adjustedBy) hiện tooltip chỉnh tay và nhãn data-adjusted dù nguồn AUTO', async () => {
    listMonths.mockReset().mockResolvedValue([{
      ...month,
      days: [day('2026-10-05', { symbol: 'Đ', trips: 1, source: 'AUTO', adjustedBy: 9, adjustedAt: '2026-10-06T08:00:00.000Z' })],
    }]);
    page();
    const cells = await screen.findAllByRole('textbox');
    // API trả adjustedBy về tới trang — ô phải hiện đúng marker, không còn
    // bị đọc nhầm là ô hệ thống tự gợi ý.
    expect(cells[0]).toHaveAttribute('data-adjusted', 'true');
    expect(cells[0]).toHaveAttribute('title', 'Điều vận đã chỉnh tay');
  });
});

// QA13-11 — dấu hiệu NHÌN THẤY của ô đã chỉnh tay: cùng luật viền cảnh báo
// với ô chỉnh lệch (data-adjustment), không thêm màu mới ngoài token nhà.
describe('QA13-11 — ô data-adjusted nhấn viền cảnh báo', () => {
  const gridCss = readFileSync(resolve(process.cwd(), 'src/pages/TimesheetGridPage.css'), 'utf8');

  it('stylesheet paints [data-adjusted] with the same warning border as the trip-adjustment cue', () => {
    const rule = gridCss.match(/\.ts-grid \.ts-cell\[data-adjustment\]:not\(\[data-adjustment='0'\]\),[\s\S]*?\}\s*\n/)?.[0] ?? '';
    expect(rule).toContain(".ts-grid .ts-cell[data-adjusted='true']");
    expect(rule).toContain('border-color: var(--warning)');
  });
});

// SIL-802 (KB Rev2 Epic 4 / SIL-781 AC): Q (Quay đầu) renders BLUE text — the
// customer's paper-grid convention. The teal `--info-text` (#25574F) QA measured
// on staging was the 2026-11-10 defect; this pin holds the blue at the source.
describe('SIL-802 — Q cell reads blue', () => {
  const gridCss = readFileSync(resolve(process.cwd(), 'src/pages/TimesheetGridPage.css'), 'utf8');
  const tokens = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');

  it('paints [data-symbol=Q] text with the house blue token', () => {
    expect(gridCss).toMatch(
      /:is\(#root, body\) \.ts-grid \.ts-cell\[data-symbol='Q'\]\s*\{[^}]*color:\s*var\(--chip-open-text\);/,
    );
    // The token the rule references exists at the token layer (drift ratchet:
    // raw hex lives in tokens.css, consumers reference var() only).
    expect(tokens).toMatch(/--chip-open-text:\s*#175CD3;/);
  });

  it('never paints Q with the teal info-text the ticket rejected', () => {
    const qRule = gridCss.match(/\.ts-cell\[data-symbol='Q'\]\s*\{[^}]*\}/)?.[0] ?? '';
    expect(qRule).not.toContain('--info-text');
  });

  // QA FAIL 1ae5afcb (5049): the LEGEND Q on /timesheet measured rgb(96,103,105)
  // — the legend spans carried no symbol rule at all, so the letter fell back
  // to default ink. The legend letter reads the same blue as the cells.
  it('the legend Q letter carries the blue rule on both DOM and stylesheet', async () => {
    page();
    const legendQ = await screen.findByText('Q', { selector: 'b.ts-legend-sym--q' });
    expect(legendQ.textContent).toBe('Q');
    expect(gridCss).toMatch(
      /\.ts-legend \.ts-legend-sym--q\s*\{[^}]*color:\s*var\(--chip-open-text\);/,
    );
  });

  // QA FAIL 1ae5afcb (5049): the FLEET grid (/timesheet/bao-cao) painted Q with
  // var(--info-text) — the teal the ticket rejected — via ts-report__sym--q in
  // TimesheetMonthlyReportPage.css. That stylesheet is a separate surface from
  // the one pinned above, so it gets its own never-regress pin.
  it('the fleet report symbol rule uses the blue token, never the teal', () => {
    const reportCss = readFileSync(resolve(process.cwd(), 'src/pages/TimesheetMonthlyReportPage.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const qRule = reportCss.match(/\.ts-report \.ts-report__sym--q\s*\{[^}]*\}/)?.[0] ?? '';
    expect(qRule).toContain('var(--chip-open-text)');
    expect(qRule).not.toContain('--info-text');
  });
});

// SIL-841 (QA fail fd0f7f14) — legend mang chú thích NGÀY CÔNG: L/P '+ngày
// công' dù 0 chuyến, N '−1 ngày phép (sau ngày đầu)' (miễn trừ max(0, N−1)).
describe('SIL-841 — legend workday annotations', () => {
  it('L/P ghi +ngày công và N ghi −1 ngày phép trên chú thích', async () => {
    page();
    await screen.findAllByRole('textbox');
    expect(screen.getAllByText(/· \+ngày công/).length).toBe(2);
    expect(screen.getAllByText(/· −1 ngày phép \(sau ngày đầu\)/).length).toBe(1);
    // K/Q/Đ không mang chú thích ngày công (chuyến tự nói lên ngày công).
    expect(screen.queryByText(/Kẹp 2 cont .*ngày công/)).toBeNull();
  });

  // SIL-841 round (QA FAIL 16/11 23:12, build dd198999) — the Chủ nhật rule
  // was tooltip-only on /timesheet; QA expects it as a legend LINE like the
  // monthly report's ('Chủ nhật — nền vàng, ghi chuyến, không tính ngày công').
  it('the legend carries the Chủ nhật rule as its own line', async () => {
    page();
    await screen.findAllByRole('textbox');
    expect(screen.getByText('Chủ nhật — nền vàng, ghi chuyến, không tính ngày công')).toBeTruthy();
  });
});

// SIL-968 (staging df7b2a73, KB Ch.2 §2.2.5 / K2.49) — QA đo computed style
// trên /timesheet: ô L đọc mực xám rgb(77,88,82) (= --ink-2 của rule Chủ
// nhật cũ) và cột Chủ nhật trong suốt rgba(0,0,0,0) ở cả 6 tuần (tầng td
// chưa từng có nền) — trong khi legend vẫn hứa 'nền vàng'. Pin cả hai luật
// tại nguồn như SIL-802 đã làm cho chữ xanh Q.
describe('SIL-968 — ký hiệu L chữ cam & cột Chủ nhật nền vàng', () => {
  const gridCss = readFileSync(resolve(process.cwd(), 'src/pages/TimesheetGridPage.css'), 'utf8');
  const tokens = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');

  it('ô L (Lưu ca) đọc CHỮ CAM = var(--warning-text) — cùng bảng màu ô L báo cáo tháng', () => {
    expect(gridCss).toMatch(
      /:is\(#root, body\) \.ts-grid \.ts-cell\[data-symbol='L'\]\s*\{[^}]*color:\s*var\(--warning-text\);/,
    );
    // Token cam tồn tại ở tầng token (drift ratchet: hex raw chỉ ở tokens.css).
    expect(tokens).toMatch(/--warning-text:\s*#6F3C10;/);
  });

  it('cột Chủ nhật mang nền vàng --ts-sunday-bg ở tầng td (cả ô đệm) và tầng ô nhập', () => {
    expect(gridCss).toMatch(/--ts-sunday-bg:\s*#FBEFC7;/);
    expect(gridCss).toMatch(
      /\.ts-grid td\[data-sunday-col='true'\]\s*\{[^}]*background:\s*var\(--ts-sunday-bg\);/,
    );
    const sundayRule = gridCss.match(/:is\(#root, body\) \.ts-grid \.ts-cell\[data-sunday='true'\]\s*\{[^}]*\}/)?.[0] ?? '';
    expect(sundayRule).toContain('background: var(--ts-sunday-bg)');
    expect(sundayRule).toContain('color: var(--ink)');
    // Bảng màu xám cũ (QA đo rgb(77,88,82) + nền trong suốt) không được quay lại.
    expect(sundayRule).not.toContain('--surface-2');
    expect(sundayRule).not.toContain('--ink-2');
    // Anchor #root: paint readonly (1,0,0) của base.css phải thua trên lưới
    // chỉ-đọc của kế toán (FB-101), đúng chính sách của rule Q/N/P.
    expect(sundayRule.startsWith(':is(#root, body)')).toBe(true);
  });

  // Tháng 10/2026: 5 tuần — Chủ nhật 04/10 là ô thật tuần 1, tuần 5 kết thúc
  // bằng Ô ĐỆM ở cột CN; nền vàng phải phủ cả hai loại ô qua mọi tuần.
  it('mỗi tuần đánh dấu đúng một td[data-sunday-col] ở cột CN — ô thật lẫn ô đệm', async () => {
    const octoberDays = Array.from({ length: 31 }, (_, index) =>
      day(`2026-10-${String(index + 1).padStart(2, '0')}`, { isSunday: [3, 10, 17, 24].includes(index) }));
    listMonths.mockReset().mockResolvedValue([{ ...month, days: octoberDays }]);
    const { container } = page();
    await screen.findAllByRole('textbox');
    const rows = container.querySelectorAll('.ts-grid tbody tr');
    expect(rows.length).toBe(5);
    for (const row of rows) {
      const sundayTds = row.querySelectorAll('td[data-sunday-col="true"]');
      expect(sundayTds.length).toBe(1);
      // Cột CN là cột ngày CUỐI — ô tổng Chuyến (.num) đứng ngay sau.
      expect(sundayTds[0].nextElementSibling?.className).toContain('num');
    }
    expect(rows[0].querySelector('td[data-sunday-col="true"]')?.getAttribute('data-label')).toBe('2026-10-04');
    expect(rows[4].querySelector('td[data-sunday-col="true"]')?.getAttribute('data-label')).toBeNull();
  });

  // Legend đã hứa 'nền vàng' từ SIL-841 — sau khi lưới thực hiện đúng, dòng
  // chú thích phải khớp thực tế (không còn nói vàng mà lưới trắng).
  it('legend Chủ nhật khớp lưới sau khi cột vàng có thật', async () => {
    page();
    await screen.findAllByRole('textbox');
    expect(screen.getByText('Chủ nhật — nền vàng, ghi chuyến, không tính ngày công')).toBeTruthy();
  });
});

// ATT-02 (QA-1 01/12/2026) — ô P (nghỉ sửa xe / bảo dưỡng định kỳ) hiển
// TRẮNG cả 2 màn vì rule P trỏ var(--surface) theo Bảng 4 SIL-774 cũ; spec
// hiện hành (Folio Ch.6 §6.4 "Ký hiệu P nền xám nhạt") đòi nền XÁM NHẠT.
// Pin cả hai stylesheet tại nguồn như SIL-802/968: màu P là --surface-2
// (bậc xám nhạt của thang surface nhà, tokens.css), KHÔNG được trỏ
// --surface trắng hay --ts-sunday-bg vàng (highlight Chủ nhật luôn tách
// màu riêng). Chữ đen in hoa + Chủ nhật vàng giữ nguyên.
describe('ATT-02 — ô P nền xám nhạt ở lưới nhập và báo cáo tháng', () => {
  const gridCss = readFileSync(resolve(process.cwd(), 'src/pages/TimesheetGridPage.css'), 'utf8');
  const reportCssRaw = readFileSync(resolve(process.cwd(), 'src/pages/TimesheetMonthlyReportPage.css'), 'utf8');
  const reportCss = reportCssRaw.replace(/\/\*[\s\S]*?\*\//g, '');
  const tokens = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');

  it('lưới nhập: [data-symbol=P] nền var(--surface-2), chữ ink, in hoa', () => {
    const pRule = gridCss.match(/:is\(#root, body\) \.ts-grid \.ts-cell\[data-symbol='P'\]\s*\{[^}]*\}/)?.[0] ?? '';
    expect(pRule).toContain('background: var(--surface-2)');
    expect(pRule).toContain('color: var(--ink)');
    expect(pRule).toContain('text-transform: uppercase');
    // Không quay lại nền trắng của Bảng 4 cũ.
    expect(pRule).not.toMatch(/background:\s*var\(--surface\);/);
    // P không mượn vàng của cột Chủ nhật — hai highlight tách màu.
    expect(pRule).not.toContain('--ts-sunday-bg');
  });

  it('báo cáo tháng: .ts-report__cell--p cùng nền var(--surface-2)', () => {
    const pRule = reportCss.match(/\.ts-report \.ts-report__cell--p\s*\{[^}]*\}/)?.[0] ?? '';
    expect(pRule).toContain('background: var(--surface-2)');
    expect(pRule).toContain('color: var(--ink)');
    expect(pRule).not.toMatch(/background:\s*var\(--surface\);/);
    expect(pRule).not.toContain('--ts-sunday-bg');
  });

  it('token xám nhạt tồn tại ở tầng token (drift ratchet)', () => {
    expect(tokens).toMatch(/--surface-2:\s*#EDF1EE;/);
  });

  it('cột Chủ nhật giữ nguyên nền vàng riêng sau khi P đổi màu', () => {
    expect(gridCss).toMatch(/--ts-sunday-bg:\s*#FBEFC7;/);
    expect(reportCssRaw).toMatch(/--ts-sunday-bg:\s*#FBEFC7;/);
  });
});

// SIL-1259 (đợt quét UX-B 28/11) — ô ngày phải hiện ngày đọc được (dd/mm) ở
// MỌI khổ màn: 1440px trước đây trống tuệch (chỉ ô nhập 1 ký tự, ngày giấu
// trong aria-label), 390px hiện ISO máy '2026-11-02' chật trong ô nhập 83px.
// Nhãn hiển thị đi qua data-day-label; data-label giữ ISO (hợp đồng máy, test
// data-sunday-col).
describe('SIL-1259 — ô ngày hiện dd/mm ở mọi khổ màn', () => {
  const gridCss = readFileSync(resolve(process.cwd(), 'src/pages/TimesheetGridPage.css'), 'utf8');

  it('mỗi ô ngày mang data-day-label dd/mm; data-label giữ ISO; ô đệm không nhãn ngày', async () => {
    const { container } = page();
    await screen.findAllByRole('textbox');
    expect(container.querySelector('.ts-grid tbody td[data-label="2026-10-05"]')?.getAttribute('data-day-label')).toBe('05/10');
    expect(container.querySelector('.ts-grid tbody td[data-label="2026-10-06"]')?.getAttribute('data-day-label')).toBe('06/10');
    // Ô đệm đầu/cuối tháng không có ngày → không mang nhãn ngày nào.
    expect(container.querySelectorAll('.ts-grid tbody td[data-day-label]').length).toBe(2);
  });

  it('CSS hiện nhãn ngày ở mọi khổ màn — attr(data-day-label), block, không eyebrow uppercase của band', () => {
    const rule = gridCss.match(/\.ts-grid tbody td\[data-day-label\]::before\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule, 'day caption rule exists').toBeTruthy();
    expect(rule).toContain('content: attr(data-day-label)');
    expect(rule).toContain('display: block');
    expect(rule).toContain('text-align: center');
    // Band chung thả eyebrow uppercase inline của fact row; ô lịch không được
    // quay lại dạng đó và không được bị tắt (content: none).
    expect(rule).not.toContain('content: none');
    expect(rule).not.toContain('text-transform: uppercase');
  });
});

// SIL-1428 — dải tóm tắt tính LIVE: gõ một ký tự là KPI ('Tổng chấm công
// tháng') và rail ký hiệu ('Số ngày theo ký hiệu') đổi ngay, KHÔNG cần bấm
// Lưu lưới — hết lệch saved/unsaved trên cùng một dải. Figure đọc qua
// .summary-rail__figure để assert đúng số, không dính chữ note quanh nó.
/** dd figure of the item whose dt is exactly `label` — reads the NUMBER, not the note. */
function ddFigure(rail: HTMLElement, label: string): string {
  const dd = Array.from(rail.querySelectorAll('.summary-rail__item'))
    .find(item => item.querySelector('dt')?.textContent === label)
    ?.querySelector('dd');
  return dd?.querySelector('.summary-rail__figure')?.textContent ?? '';
}

describe('SIL-1428 — dải tóm tắt live theo keystroke', () => {
  it('gõ L vào ô trống cập nhật KPI Ngày công và rail ký hiệu ngay, không cần Lưu lưới', async () => {
    page();
    const cells = await screen.findAllByRole('textbox');
    const kpi = screen.getByLabelText('Tổng chấm công tháng');
    const rail = screen.getByLabelText('Số ngày theo ký hiệu');
    // Baseline từ dữ liệu đã lưu: 1 ngày công (K 06/10), 1 chuyến, L = 0.
    expect(ddFigure(kpi, 'Ngày công')).toBe('1');
    expect(ddFigure(kpi, 'Tổng chuyến')).toBe('1');
    expect(ddFigure(rail, 'Lưu ca')).toBe('0');

    fireEvent.keyDown(cells[0], { key: 'l' });

    // LIVE — không bấm Lưu lưới: L (Lưu ca) 05/10 là ngày công thứ hai.
    expect(ddFigure(kpi, 'Ngày công')).toBe('2');
    expect(ddFigure(kpi, 'Tổng chuyến')).toBe('1');
    expect(ddFigure(rail, 'Lưu ca')).toBe('1');
    expect(saveDays).not.toHaveBeenCalled();
  });
});

// SIL-1432 — cột 'Công' theo tuần cạnh cột 'Chuyến': tổng các ô tuần phải
// khớp đúng KPI Ngày công. Tháng 10/2026: cả 31 ngày đều gõ K (kể cả 4 Chủ
// nhật) — countDayWorkday phải tự loại CN nên tổng vẫn 27 ngày T2–T7, chứng
// luật CN ngay trên cột; ô đệm null không cộng.
describe('SIL-1432 — cột Công theo tuần', () => {
  it('Công đứng ngay sau Chuyến; tổng tuần khớp KPI Ngày công, Chủ nhật không cộng', async () => {
    const octoberDays = Array.from({ length: 31 }, (_, index) =>
      day(`2026-10-${String(index + 1).padStart(2, '0')}`, { symbol: 'K', trips: 2 }));
    listMonths.mockReset().mockResolvedValue([{ ...month, days: octoberDays }]);
    const { container } = page();
    await screen.findAllByRole('textbox');
    const rows = container.querySelectorAll('.ts-grid tbody tr');
    expect(rows.length).toBe(5);
    let total = 0;
    for (const row of rows) {
      const nums = row.querySelectorAll('td.num');
      expect(nums.length).toBe(2);
      total += Number(nums[1].textContent);
    }
    expect(total).toBe(27);
    const kpi = screen.getByLabelText('Tổng chấm công tháng');
    expect(ddFigure(kpi, 'Ngày công')).toBe('27');
    // Live trips recompute from the symbol rule (K = 1 chuyến/ngày), not the
    // saved cell figure — 31 ngày K → 31 chuyến.
    expect(ddFigure(kpi, 'Tổng chuyến')).toBe('31');
  });
});

// SIL-1429 — cụm điều khiển lái xe: stepper ‹ › duyệt driversQuery.data
// vòng đầu↔cuối; pill biển số hiện theo plateNumber (FB-104), ẩn khi null.
describe('SIL-1429 — cụm điều khiển lái xe: stepper + pill biển số', () => {
  const driverB = { ...driver, id: 2, name: 'Tài xế B', plateNumber: null };

  it('stepper ‹ › đổi lái xe vòng đầu↔cuối theo driversQuery.data', async () => {
    listDrivers.mockReset().mockResolvedValue([driver, driverB]);
    listMonths.mockReset().mockResolvedValue([]);
    const { container } = page();
    await screen.findByRole('button', { name: 'Tài xế trước' });
    const selectText = () => container.querySelector('.ts-driver-select')?.textContent ?? '';
    expect(selectText()).toContain('Tài xế A');
    // Đầu danh sách: 'trước' vòng về CUỐI.
    fireEvent.click(screen.getByRole('button', { name: 'Tài xế trước' }));
    expect(selectText()).toContain('Tài xế B');
    // Cuối danh sách: 'sau' vòng về ĐẦU.
    fireEvent.click(screen.getByRole('button', { name: 'Tài xế sau' }));
    expect(selectText()).toContain('Tài xế A');
  });

  it('pill biển số hiện khi plateNumber có, ẩn khi null', async () => {
    listDrivers.mockReset().mockResolvedValue([driver, driverB]);
    listMonths.mockReset().mockResolvedValue([]);
    const { container } = page();
    await screen.findByText('29H-12345');
    expect(container.querySelector('.ts-driver-plate')?.textContent).toBe('29H-12345');
    // Stepper sang lái xe không biển số → pill biến mất.
    fireEvent.click(screen.getByRole('button', { name: 'Tài xế trước' }));
    expect(container.querySelector('.ts-driver-plate')).toBeNull();
    // ...và quay lại lái xe có biển số → pill trở lại.
    fireEvent.click(screen.getByRole('button', { name: 'Tài xế sau' }));
    expect(container.querySelector('.ts-driver-plate')?.textContent).toBe('29H-12345');
  });
});

// SIL-1433 — sửa hình thức lương của tháng ĐÃ MỞ ngay trên trang: gate kế
// toán (chủ ý hẹp hơn canOpenBoard — Điều vận/OPS không đụng tiền của tháng
// có sẵn); dialog FB-103 seed TỪ tháng đang mở; Lưu gọi PATCH /months/:id/mode.
describe('SIL-1433 — sửa hình thức lương tháng đã mở (gate kế toán)', () => {
  it('Điều vận không thấy nút Sửa trên hint lương', async () => {
    page();
    await screen.findAllByRole('textbox');
    expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull();
  });

  it('OPS cũng không thấy nút Sửa (gate hẹp hơn canOpenBoard)', async () => {
    currentUser.role = Role.OPS;
    page();
    await screen.findAllByRole('textbox');
    expect(screen.queryByRole('button', { name: 'Sửa' })).toBeNull();
  });

  it('kế toán: dialog seed đúng mức tháng; Lưu gọi PATCH /mode; hint cập nhật', async () => {
    currentUser.role = Role.ACCOUNTANT;
    // Load 1: tháng đang mở 1.500.000; refetch sau invalidate (onSuccess)
    // trả bản ghi ĐÃ PATCH 1.600.000 — đúng semantics server.
    listMonths.mockReset()
      .mockResolvedValueOnce([{ ...month, dailyBase: 1500000 }])
      .mockResolvedValue([{ ...month, dailyBase: 1600000 }]);
    updateMode.mockReset().mockResolvedValue({ ...month, dailyBase: 1600000 });
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa' }));
    const dialog = await screen.findByRole('dialog');
    // Seed từ THÁNG đang mở: PER_TRIP + lương ngày 1.500.000 (NumberField
    // hiển thị grouped theo §1 money law).
    expect(within(dialog).getByRole('button', { name: /Hình thức lương/ }).textContent).toContain('Lương theo chuyến');
    expect(within(dialog).getByLabelText('Lương ngày (₫)')).toHaveValue('1.500.000');
    fireEvent.change(within(dialog).getByLabelText('Lương ngày (₫)'), { target: { value: '1600000' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /^Lưu$/ }));
    await waitFor(() => expect(updateMode).toHaveBeenCalledWith(5, { salaryMode: 'PER_TRIP', dailyBase: 1600000 }));
    // Đóng dialog sau khi lưu; hint đọc lại cache — mức mới hiện ngay.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText(/Lương ngày 1.600.000 ₫/)).toBeTruthy();
  });

  it('FLAT_MONTHLY: seed flatAmount và PATCH mang flatAmount', async () => {
    currentUser.role = Role.ADMIN;
    listMonths.mockReset().mockResolvedValue([{ ...month, salaryMode: 'FLAT_MONTHLY' as const, dailyBase: null, flatAmount: 9000000 }]);
    updateMode.mockReset().mockResolvedValue({ ...month, salaryMode: 'FLAT_MONTHLY' as const, flatAmount: 9000000 });
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: /Hình thức lương/ }).textContent).toContain('Lương theo tháng (trốn vé)');
    expect(within(dialog).getByLabelText('Lương tháng cố định (₫)')).toHaveValue('9.000.000');
    fireEvent.click(within(dialog).getByRole('button', { name: /^Lưu$/ }));
    await waitFor(() => expect(updateMode).toHaveBeenCalledWith(5, { salaryMode: 'FLAT_MONTHLY', flatAmount: 9000000 }));
  });
});

// SIL-1428 — hợp đồng 2 rail: KPI 3 ô PHẢI mang note giải thích nguyên văn
// description (từng bị revert nhầm bởi shared-index race, restore 2239139f —
// pin text để lần race sau không lọt) + rail 6 ký hiệu.
describe('SIL-1428 — 2 rail: KPI 3 ô có note nguyên văn, rail 6 ký hiệu', () => {
  function noteOf(rail: HTMLElement, label: string): string {
    return Array.from(rail.querySelectorAll('.summary-rail__item'))
      .find(item => item.querySelector('dt')?.textContent === label)
      ?.querySelector('.summary-rail__note')?.textContent ?? '';
  }

  it('KPI rail đúng 3 mục kèm note; symbol rail đủ 6 ký hiệu', async () => {
    page();
    await screen.findAllByRole('textbox');
    const kpi = screen.getByLabelText('Tổng chấm công tháng');
    const rail = screen.getByLabelText('Số ngày theo ký hiệu');

    expect(Array.from(kpi.querySelectorAll('.summary-rail__item dt')).map(dt => dt.textContent))
      .toEqual(['Tổng chuyến', 'Ngày công', 'Ngày công lương']);
    // Note nguyên văn description — số liệu tính LIVE từ lưới.
    expect(noteOf(kpi, 'Tổng chuyến')).toMatch(/^K \d+ · Q \d+ · Đ \d+$/);
    expect(noteOf(kpi, 'Ngày công')).toMatch(/^1\/\d+ ngày chuẩn T2–T7 · Chủ nhật không tính$/);
    expect(noteOf(kpi, 'Ngày công lương')).toBe('= ngày chuẩn − ngày nghỉ N vượt miễn trừ');

    expect(rail.querySelectorAll('.summary-rail__item').length).toBe(6);
  });
});

// SIL-1429 — AC 'Month picker + driver cluster cùng một cụm desktop; mobile
// xếp gọn': một .ts-toolbar--cluster duy nhất ôm month picker + stepper +
// select (+ pill biển số) — QA fail cũ thấy month nav mép trái, select mép
// phải, không modifier --cluster.
describe('SIL-1429 — toolbar cluster gom month picker + lái xe một cụm', () => {
  it('month picker, stepper, select, pill nằm chung trong .ts-toolbar--cluster', async () => {
    const { container } = page();
    await screen.findByRole('button', { name: 'Tài xế trước' });
    const cluster = container.querySelector('.ts-toolbar--cluster');
    expect(cluster).not.toBeNull();
    expect(cluster!.querySelector('.ts-month-picker')).not.toBeNull();
    expect(cluster!.querySelector('.ts-driver-step')).not.toBeNull();
    expect(cluster!.querySelector('.ts-driver-select')).not.toBeNull();
    expect(cluster!.querySelector('.ts-driver-plate')?.textContent).toBe('29H-12345');
  });

  it('CSS: cụm có rule riêng và mobile xếp gọn (media block)', () => {
    const sheet = readFileSync(resolve(process.cwd(), 'src/pages/TimesheetGridPage.css'), 'utf8');
    expect(sheet).toMatch(/\.ts-toolbar--cluster \{/);
    // Mobile ≤767px: cụm vẫn bọc gọn (tháng / stepper / select đổi hàng).
    expect(sheet).toMatch(/@media \(max-width: 767px\)[\s\S]*\.ts-driver-step/);
  });
});

// SIL-1430 — AC 'Legend có dòng hint phím mới (nowrap ≥769px vẫn một mảnh)':
// span cuối legend dạy phím tắt; pin nguyên văn (nowrap do luật .ts-legend
// span sẵn có trong media block SIL-1299 — styles.test pin giữ).
describe('SIL-1430 — legend có dòng hint phím', () => {
  it('legend chứa span hint phím tắt nguyên văn', async () => {
    page();
    await screen.findAllByRole('textbox');
    expect(screen.getByText('Gõ phím K Q Đ L N P · Enter ô kế tiếp · Backspace về ô trước · Esc xóa')).toBeTruthy();
  });
});

// SIL-1432 — AC 'Header Công sau Chuyến': hai cột số đúng thứ tự Chuyến →
// Công (QA fail cũ: header dừng ở CHUYẾN). Tổng tuần + khớp KPI đã pin ở
// describe SIL-1432 trước; pin này giữ VỊ TRÍ cột.
describe('SIL-1432 — header cột Công ngay sau Chuyến', () => {
  it('thứ tự header kết thúc: Chuyến | Công', async () => {
    const { container } = page();
    await screen.findAllByRole('textbox');
    const heads = Array.from(container.querySelectorAll('.ts-grid thead th')).map(th => th.textContent);
    expect(heads.slice(-2)).toEqual(['Chuyến', 'Công']);
  });
});

// SIL-1433 — AC 'lỗi RECONCILED hiện toast': tháng đối soát bị server từ
// chối khi PATCH /mode → toastActionError('Sửa hình thức lương') hiện toast
// lỗi đúng thông điệp — KHÔNG nuốt lỗi, KHÔNG thêm flow reopen (mô tả ticket).
describe('SIL-1433 — server từ chối (RECONCILED) → toast lỗi', () => {
  it('Lưu bị từ chối: toast kind=error mang thông điệp server', async () => {
    currentUser.role = Role.ADMIN;
    updateMode.mockReset().mockRejectedValue(new Error('Tháng đã đối soát, không sửa được hình thức lương.'));
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Lưu$/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(toast).toHaveBeenCalledWith({
      kind: 'error',
      message: expect.stringContaining('Tháng đã đối soát'),
    });
  });
});

// ATT-04 (SIL-1500) — lưới đã đối chiếu là read-only cho MỌI vai trò: banner
// hiện trạng thái TRƯỚC khi ai đó gõ, ô đóng, nút Lưu biến mất. Khi đối chiếu
// xảy ra giữa lúc đang sửa, thao tác lưu phải NÓI LÝ DO thay vì im lặng revert
// (QA: 'Lưu KHÔNG thành công nhưng không có alert/thông báo nào').
describe('SIL-1500 (ATT-04) — lưới đã đối chiếu: read-only + giải thích khi lưu bị chặn', () => {
  const reconciledMonth = (): TimesheetMonth => ({
    ...month,
    status: 'RECONCILED',
    reconciledBy: 2,
    reconciledAt: '2026-12-01T10:00:00.000Z',
    reconcileNote: 'Chốt đối chiếu',
  });

  it('Điều vận thấy banner Đối chiếu, ô read-only, không còn nút Lưu lưới', async () => {
    listMonths.mockReset().mockResolvedValue([reconciledMonth()]);
    page();
    await screen.findAllByRole('textbox');
    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain('Tháng đã đối chiếu');
    expect(banner.textContent).toContain('Mở lại kỳ');
    expect(screen.queryByRole('button', { name: /Lưu lưới/ })).toBeNull();
    for (const cell of screen.getAllByRole('textbox')) expect(cell).toHaveAttribute('readonly');
  });

  it('kể cả ADMIN cũng bị chặn — đã đối chiếu là read-only cho mọi vai trò', async () => {
    currentUser.role = Role.ADMIN;
    listMonths.mockReset().mockResolvedValue([reconciledMonth()]);
    page();
    await screen.findAllByRole('textbox');
    expect(screen.queryByRole('button', { name: /Lưu lưới/ })).toBeNull();
    for (const cell of screen.getAllByRole('textbox')) expect(cell).toHaveAttribute('readonly');
  });

  it('đối chiếu giữa lúc đang sửa: bấm Lưu bị từ chối kèm LÝ DO, không im lặng', async () => {
    // Client vẫn tin tháng còn OPEN (query cũ) — đúng race QA: sửa trước,
    // Accounting đối chiếu sau. Server từ chối 409 kèm thông điệp.
    saveDays.mockReset().mockRejectedValue(
      new Error('Tháng đã đối chiếu — mở lại trước khi sửa lưới.'),
    );
    page();
    const cells = await screen.findAllByRole('textbox');
    fireEvent.keyDown(cells[0], { key: 'p' });
    fireEvent.click(await screen.findByRole('button', { name: /Lưu lưới/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({
      kind: 'error',
      message: expect.stringContaining('Tháng đã đối chiếu'),
    }));
    expect(saveDays).toHaveBeenCalledTimes(1);
  });
});
