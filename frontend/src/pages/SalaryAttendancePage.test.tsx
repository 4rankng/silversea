import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const salaryQueriesMock = vi.hoisted(() => ({
  useSalaryList: vi.fn(),
  useDriverSalary: vi.fn(),
  useDriverWorkDays: vi.fn(),
  useUpdateWorkDays: vi.fn(),
  useConfirmSalary: vi.fn(),
  useUnconfirmSalary: vi.fn(),
  useSalaryPeriodOverview: vi.fn(),
  useCloseSalaryPeriod: vi.fn(),
  useReopenSalaryPeriod: vi.fn(),
  useIssueSalaryPeriod: vi.fn(),
  usePostSalaryPeriod: vi.fn(),
  useRequestPostCloseAdjustment: vi.fn(),
}));

vi.mock('../hooks/useSalaryQueries', () => salaryQueriesMock);
vi.mock('../hooks/animations', () => ({
  usePageAnimations: () => ({ rootRef: { current: null } }),
}));
vi.mock('../hooks/useBackShortcut', () => ({
  useBackShortcut: () => undefined,
}));
vi.mock('../hooks/useMonth', () => ({
  useMonth: () => ({
    month: 7,
    year: 2026,
    goPrev: vi.fn(),
    goNext: vi.fn(),
  }),
}));
vi.mock('../hooks/useCatalogQueries', () => ({
  useSalaryPeriod: () => ({ data: { start: '2026-07-01', end: '2026-07-31' } }),
}));
vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({
    user: { userId: 99, role: 'MANAGER' },
  }),
}));
vi.mock('../components/shared/Toast', () => ({
  useToast: () => ({
    toast: vi.fn(),
  }),
}));

import SalaryAttendancePage from './SalaryAttendancePage';

function mutationStub() {
  return {
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
    variables: undefined,
  };
}

const baseSalary = {
  driverId: 1,
  year: 2026,
  month: 7,
  periodStart: '2026-07-01',
  periodEnd: '2026-07-31',
  standardWorkDays: 26,
  tripDays: 10,
  standbyDays: 4,
  personalLeaveDays: 0,
  weeklyOffDays: 4,
  paidDays: 14,
  baseSalary: 12_000_000,
  socialInsurance: 0,
  dailyRate: 461_538,
  totalTripSalary: 3_200_000,
  supplementPay: 1_000_000,
  leaveDeduction: 0,
  adjustment: 0,
  totalPenalties: 0,
  netSalary: 13_200_000,
  postCloseAdjustment: 0,
  confirmationStatus: 'CONFIRMED' as const,
  confirmedBy: 8,
  confirmedAt: '2026-07-31T09:00:00.000Z',
};

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <SalaryAttendancePage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('SalaryAttendancePage Q11 post-close surface', () => {
  beforeEach(() => {
    salaryQueriesMock.useSalaryList.mockReturnValue({
      data: {
        items: [{ id: 1, name: 'Nguyen Van A', status: 'ACTIVE', salary: { ...baseSalary } }],
      },
      isLoading: false,
    });
    salaryQueriesMock.useDriverSalary.mockReturnValue({ data: { ...baseSalary }, isLoading: false });
    salaryQueriesMock.useDriverWorkDays.mockReturnValue({ data: { workDays: [] }, isLoading: false });
    salaryQueriesMock.useUpdateWorkDays.mockReturnValue(mutationStub());
    salaryQueriesMock.useConfirmSalary.mockReturnValue(mutationStub());
    salaryQueriesMock.useUnconfirmSalary.mockReturnValue(mutationStub());
    salaryQueriesMock.useCloseSalaryPeriod.mockReturnValue(mutationStub());
    salaryQueriesMock.useReopenSalaryPeriod.mockReturnValue(mutationStub());
    salaryQueriesMock.useIssueSalaryPeriod.mockReturnValue(mutationStub());
    salaryQueriesMock.usePostSalaryPeriod.mockReturnValue(mutationStub());
    salaryQueriesMock.useRequestPostCloseAdjustment.mockReturnValue(mutationStub());
    salaryQueriesMock.useSalaryPeriodOverview.mockReturnValue({
      data: {
        lifecycle: {
          period: '2026-07',
          status: 'OPEN',
          closeId: null,
          version: null,
          ledgerEntryId: null,
          closedBy: null,
          closedAt: null,
          note: null,
          payslipIssuedBy: null,
          payslipIssuedAt: null,
          payslipIssuedNote: null,
          officialPostedBy: null,
          officialPostedAt: null,
          officialPostingNote: null,
          hasDriverPayout: false,
          canReopen: false,
          reopenBlockers: ['Kỳ lương chưa được chốt'],
        },
        adjustments: [],
      },
      isLoading: false,
    });
  });

  it('shows the close action while the company period is still open', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Nguyen Van A')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Chốt kỳ lương' })).toBeTruthy();
  });

  it('SIL-1284 — the full-period card prints Tháng MM/YYYY, never the raw ISO key', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Nguyen Van A')).toBeTruthy());
    const key = document.querySelector('.salary-attendance__period-key');
    expect(key?.textContent).toBe('Tháng 07/2026');
  });

  it('shows a request-confirm button while the driver salary is still draft', async () => {
    salaryQueriesMock.useSalaryList.mockReturnValue({
      data: {
        items: [{ id: 1, name: 'Nguyen Van A', status: 'ACTIVE', salary: { ...baseSalary, confirmationStatus: 'DRAFT', confirmedBy: null, confirmedAt: null } }],
      },
      isLoading: false,
    });
    salaryQueriesMock.useDriverSalary.mockReturnValue({
      data: { ...baseSalary, confirmationStatus: 'DRAFT', confirmedBy: null, confirmedAt: null },
      isLoading: false,
    });

    renderPage();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Xác nhận' })).toBeTruthy());
  });

  it('blocks reopen in the UI after payslips have been issued and shows the adjustment path', async () => {
    salaryQueriesMock.useSalaryPeriodOverview.mockReturnValue({
      data: {
        lifecycle: {
          period: '2026-07',
          status: 'CLOSED',
          closeId: 11,
          version: 4,
          ledgerEntryId: 101,
          closedBy: 5,
          closedAt: '2026-07-31T10:00:00.000Z',
          note: 'Đã chốt',
          payslipIssuedBy: 8,
          payslipIssuedAt: '2026-08-01T08:00:00.000Z',
          payslipIssuedNote: 'Phát hành tháng 07',
          officialPostedBy: null,
          officialPostedAt: null,
          officialPostingNote: null,
          hasDriverPayout: false,
          canReopen: false,
          reopenBlockers: ['Kỳ lương 2026-07 đã phát hành phiếu lương'],
        },
        adjustments: [],
      },
      isLoading: false,
    });

    renderPage();
    await waitFor(() => expect(screen.getByText('Đã phát hành phiếu lương')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Mở lại kỳ' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Tạo khoản điều chỉnh' })).toBeTruthy();
  });

  it('requires a reopen reason before sending the governed salary-reopen request and passes the typed reason through', async () => {
    const reopenMutate = vi.fn();
    salaryQueriesMock.useReopenSalaryPeriod.mockReturnValue({
      ...mutationStub(),
      mutate: reopenMutate,
    });
    salaryQueriesMock.useUnconfirmSalary.mockReturnValue({
      ...mutationStub(),
      mutate: reopenMutate,
    });

    renderPage();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mở lại bảng công' })).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Mở lại bảng công' }));
    expect(screen.getByText('Cần nhập lý do mở lại bảng công và lương trước khi gửi yêu cầu.')).toBeTruthy();
    expect(reopenMutate).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Lý do mở lại bảng công và lương'), {
      target: { value: 'Điều chỉnh sau đối soát kỳ lương tháng 07' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Mở lại bảng công' }));

    expect(reopenMutate).toHaveBeenCalledTimes(1);
    expect(reopenMutate).toHaveBeenCalledWith(
      'Điều chỉnh sau đối soát kỳ lương tháng 07',
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('renders an approved linked adjustment on the target period for the selected driver', async () => {
    salaryQueriesMock.useDriverSalary.mockReturnValue({
      data: { ...baseSalary, postCloseAdjustment: 450_000, netSalary: 13_650_000 },
      isLoading: false,
    });
    salaryQueriesMock.useSalaryPeriodOverview.mockReturnValue({
      data: {
        lifecycle: {
          period: '2026-08',
          status: 'OPEN',
          closeId: null,
          version: null,
          ledgerEntryId: null,
          closedBy: null,
          closedAt: null,
          note: null,
          payslipIssuedBy: null,
          payslipIssuedAt: null,
          payslipIssuedNote: null,
          officialPostedBy: null,
          officialPostedAt: null,
          officialPostingNote: null,
          hasDriverPayout: false,
          canReopen: false,
          reopenBlockers: ['Kỳ lương chưa được chốt'],
        },
        adjustments: [{
          adjustmentId: 31,
          sourcePeriod: '2026-07',
          targetPeriod: '2026-08',
          driverId: 1,
          driverName: 'Nguyen Van A',
          amount: 450000,
          reason: 'Bổ sung chuyến hoàn tất sau khi đã phát hành phiếu lương kỳ 07',
          approvedBy: 7,
          approvedByName: 'Kế toán',
          createdAt: '2026-08-02T09:00:00.000Z',
          approvedAt: '2026-08-02T11:00:00.000Z',
          relationship: 'TARGET' as const,
        }],
      },
      isLoading: false,
    });

    renderPage();
    await waitFor(() => expect(screen.getByText('Nguyen Van A')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('Từ kỳ 2026-07')).toBeTruthy());
    expect(screen.getByText(/Bổ sung chuyến hoàn tất/)).toBeTruthy();
  });
  it('labels a legacy unsnapshotted salary as reference data requiring reconciliation', () => {
    salaryQueriesMock.useDriverSalary.mockReturnValue({ data: { ...baseSalary, salarySnapshotState: 'UNAVAILABLE', salaryReconciliationRequired: true }, isLoading: false });
    renderPage();
    expect(screen.getByText(/Số liệu dưới đây chỉ tham khảo/)).toBeInTheDocument();
    expect(screen.getByText('Cần đối chiếu')).toBeInTheDocument();
  });

  it('explains a late operational attendance update without replacing the confirmed payslip', () => {
    salaryQueriesMock.useDriverSalary.mockReturnValue({ data: { ...baseSalary, salarySnapshotState: 'CONFIRMED', salaryReconciliationRequired: true }, isLoading: false });
    renderPage();
    expect(screen.getByText(/Bản lương giữ nguyên; ghi điều chỉnh vào kỳ đang mở/)).toBeInTheDocument();
  });

  it('renders the strip as the shared filter bar: driver search and the month cluster in one bar', () => {
    renderPage();
    const bar = document.querySelector('.filter-bar.list-filter-bar');
    expect(bar).not.toBeNull();

    const search = screen.getByLabelText('Tìm lái xe trong bảng lương');
    expect(bar!.contains(search)).toBe(true);
    expect(search.getAttribute('name')).toBe('salaryDriverSearch');
    expect(search.getAttribute('placeholder')).toBe('Tìm lái xe...');

    expect(bar!.contains(screen.getByRole('button', { name: 'Tháng trước' }))).toBe(true);
    expect(bar!.contains(screen.getByRole('button', { name: 'Tháng sau' }))).toBe(true);
    expect(bar!.contains(screen.getByText('Tháng 7'))).toBe(true);

    fireEvent.change(search, { target: { value: 'Nguyen' } });
    expect((search as HTMLInputElement).value).toBe('Nguyen');
  });

});

const officeRosterMock = vi.hoisted(() => vi.fn());

vi.mock('../api/userClient', () => ({
  userClient: {
    getUsers: officeRosterMock,
  },
}));

describe('SalaryAttendancePage — office group removed (card 20261006_390)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    salaryQueriesMock.useSalaryList.mockReturnValue({
      data: {
        items: [{ id: 1, name: 'Nguyen Van A', status: 'ACTIVE', salary: { ...baseSalary } }],
      },
      isLoading: false,
    });
    salaryQueriesMock.useDriverSalary.mockReturnValue({ data: { ...baseSalary }, isLoading: false });
    salaryQueriesMock.useDriverWorkDays.mockReturnValue({ data: { workDays: [] }, isLoading: false });
    salaryQueriesMock.useUpdateWorkDays.mockReturnValue(mutationStub());
    salaryQueriesMock.useConfirmSalary.mockReturnValue(mutationStub());
    salaryQueriesMock.useUnconfirmSalary.mockReturnValue(mutationStub());
  });

  it('card 390: the Văn phòng group is gone — no office tab, no office surface, no office fetch', async () => {
    renderPage();
    expect(await screen.findByText('Nguyen Van A')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Văn phòng' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tablist', { name: 'Nhóm chấm công và bảng lương' })).not.toBeInTheDocument();
    expect(screen.queryByText('Chưa có dữ liệu chấm công/lương văn phòng')).not.toBeInTheDocument();
    expect(screen.queryByText('Trần Văn Bình')).not.toBeInTheDocument();
    expect(officeRosterMock).not.toHaveBeenCalled();
  });

  it('the driver surface stays intact without the group switcher', async () => {
    renderPage();
    expect(await screen.findByText('Nguyen Van A')).toBeInTheDocument();
    expect(screen.getByLabelText('Tìm lái xe trong bảng lương')).toBeInTheDocument();
    // The driver picker list itself still renders the driver's selectable row.
    const driverRow = screen.getAllByText('Nguyen Van A').find((el) => el.closest('.salary-master-list'));
    expect(driverRow).toBeTruthy();
  });
});

// ── QA13-10 — 'Xuất Excel' trên /salary ─────────────────────────────────────
// The workbook must mirror the roster the screen renders: same search filter,
// same rows, the payroll figures the page's own SummaryRail sums. The exceljs
// pipeline (lib/csv) is faked — the contract under test is the click path,
// the month-scoped filename and the exact headers/rows.
const downloadCSVMock = vi.hoisted(() => vi.fn());
vi.mock('../lib/csv', () => ({
  downloadCSV: (...args: unknown[]) => downloadCSVMock(...args),
}));

describe('SalaryAttendancePage — Xuất Excel bảng lương (QA13-10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    downloadCSVMock.mockReset().mockResolvedValue(undefined);
    salaryQueriesMock.useSalaryList.mockReturnValue({
      data: {
        items: [
          {
            id: 1, name: 'Nguyen Van A', code: 'NV001', baseSalary: '12000000',
            status: 'ACTIVE', salaryMode: 'PER_TRIP', salary: { ...baseSalary },
          },
          {
            id: 2, name: 'Tran Thi B', code: null, baseSalary: null,
            status: 'ACTIVE', salaryMode: 'FLAT_MONTHLY', salary: null,
          },
        ],
      },
      isLoading: false,
    });
  });

  it('exports the rendered roster under a month-scoped filename', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Xuất Excel' }));
    await waitFor(() => expect(downloadCSVMock).toHaveBeenCalledTimes(1));
    const [filename, headers, rows] = downloadCSVMock.mock.calls[0];
    expect(filename).toBe('bang-luong-thang-7-2026.xlsx');
    expect(headers).toEqual([
      'STT', 'Mã NV', 'Tên lái xe', 'Chế độ lương', 'Lương cứng (₫)',
      'Ngày đi chuyến', 'Ngày chờ việc', 'Lương thực nhận (₫)', 'Xác nhận',
    ]);
    // Row = the roster line rendered: Mã NV/lương cứng trống đọc '—', lái xe
    // chưa có kỳ lương đọc 0/'Chưa xác nhận'.
    expect(rows).toEqual([
      [1, 'NV001', 'Nguyen Van A', 'Lương theo chuyến (không trốn vé)', 12000000, 10, 4, 13200000, 'Đã xác nhận'],
      [2, '—', 'Tran Thi B', 'Lương theo tháng (trốn vé)', '—', 0, 0, 0, 'Chưa xác nhận'],
    ]);
  });

  it('exports exactly the rows the search filter leaves visible', async () => {
    renderPage();
    fireEvent.change(screen.getByLabelText('Tìm lái xe trong bảng lương'), { target: { value: 'Tran' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Xuất Excel' }));
    await waitFor(() => expect(downloadCSVMock).toHaveBeenCalledTimes(1));
    const [, , rows] = downloadCSVMock.mock.calls[0];
    expect(rows).toHaveLength(1);
    expect(rows[0][2]).toBe('Tran Thi B');
  });

  it('shows the busy label while exporting and sits out on an empty roster', async () => {
    renderPage();
    const button = await screen.findByRole('button', { name: 'Xuất Excel' });
    const { promise: exportInFlight, resolve: resolveExport } = Promise.withResolvers<void>();
    downloadCSVMock.mockImplementationOnce(() => exportInFlight);
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: 'Đang xuất…' })).toBeTruthy();
    resolveExport();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Xuất Excel' })).toBeTruthy());

    // Bộ lọc không còn lái xe nào → nút xuất tắt.
    fireEvent.change(screen.getByLabelText('Tìm lái xe trong bảng lương'), { target: { value: 'không-có-ai' } });
    expect((screen.getByRole('button', { name: 'Xuất Excel' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
