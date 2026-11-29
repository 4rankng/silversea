import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// SIL-1421 (id 1869) — QA fail #12833 (29/11 16:22, build 7f3c8512): after a
// per-driver 'Xác nhận' on /salary with the period STILL OPEN, one screen
// said THREE different things: the Kỳ-lương-toàn-kỳ panel 'Đang mở — Kỳ lương
// chưa được chốt' + [Chốt kỳ lương], the calendar lock line 'Kỳ lương đã
// khóa — không thể chỉnh sửa ngày công', and the TỔNG KẾT LƯƠNG THÁNG chip
// 'Đã chốt'. The ticket law (Folio ch.6: confirm tài xế ≠ đóng kỳ toàn bộ):
//   - per-driver confirm locks THAT driver's timesheet → the lock line must
//     say the DRIVER's bảng công is locked after confirm;
//   - 'Kỳ lương đã khóa' is reserved for the true whole-period close;
//   - the summary chip never claims 'Đã chốt' while the period is open.
// The wording fix + chip law landed in abe4de40 AFTER that build — this file
// pins the consistency law so it cannot silently regress.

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
    month: 11,
    year: 2026,
    goPrev: vi.fn(),
    goNext: vi.fn(),
  }),
}));
vi.mock('../hooks/useCatalogQueries', () => ({
  useSalaryPeriod: () => ({ data: { start: '2026-11-01', end: '2026-11-30' } }),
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

const confirmedSalary = {
  driverId: 1,
  year: 2026,
  month: 11,
  periodStart: '2026-11-01',
  periodEnd: '2026-11-30',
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
  salarySnapshotState: 'READY' as const,
  confirmationStatus: 'CONFIRMED' as const,
  confirmedBy: 8,
  confirmedAt: '2026-11-29T09:00:00.000Z',
};

const draftSalary = {
  ...confirmedSalary,
  confirmationStatus: 'DRAFT' as const,
  confirmedBy: null,
  confirmedAt: null,
};

function mockOverview(lifecycleStatus: 'OPEN' | 'CLOSED') {
  salaryQueriesMock.useSalaryPeriodOverview.mockReturnValue({
    data: {
      lifecycle: {
        period: '2026-11',
        status: lifecycleStatus,
        closeId: lifecycleStatus === 'CLOSED' ? 7 : null,
        version: null,
        ledgerEntryId: null,
        closedBy: lifecycleStatus === 'CLOSED' ? 8 : null,
        closedAt: lifecycleStatus === 'CLOSED' ? '2026-11-29T10:00:00.000Z' : null,
        note: null,
        payslipIssuedBy: null,
        payslipIssuedAt: null,
        payslipIssuedNote: null,
        officialPostedBy: null,
        officialPostedAt: null,
        officialPostingNote: null,
        hasDriverPayout: false,
        canReopen: false,
        // QA #12833 repro state: an OPEN period answers its reopen blocker as
        // 'Kỳ lương chưa được chốt' — the panel subtitle renders these strings.
        reopenBlockers: lifecycleStatus === 'OPEN' ? ['Kỳ lương chưa được chốt'] : [],
      },
      adjustments: [],
    },
    isLoading: false,
  });
}

function mockSalary(salary: typeof confirmedSalary | typeof draftSalary) {
  salaryQueriesMock.useSalaryList.mockReturnValue({
    data: {
      items: [{ id: 1, name: 'Bui Ngoc Long', status: 'ACTIVE', salary: { ...salary } }],
    },
    isLoading: false,
  });
  salaryQueriesMock.useDriverSalary.mockReturnValue({ data: { ...salary }, isLoading: false });
}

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

function summaryChipText(): string {
  // Two chips share .salary-summary-dark__status: the Kỳ-lương-toàn-kỳ period
  // chip (carries .salary-attendance__period-status) and the per-driver
  // TỔNG KẾT LƯƠNG THÁNG chip — QA #12833's 'Đã chốt' complaint is the latter.
  return [...document.querySelectorAll('.salary-summary-dark__status')]
    .filter((el) => !el.classList.contains('salary-attendance__period-status'))
    .map((el) => el.textContent ?? '')
    .join(' | ');
}

function periodChipText(): string {
  return document.querySelector('.salary-attendance__period-status')?.textContent ?? '';
}

describe('SIL-1421 (id 1869) — trạng thái nhất quán: confirm riêng ≠ đóng kỳ', () => {
  beforeEach(() => {
    salaryQueriesMock.useDriverWorkDays.mockReturnValue({ data: { workDays: [] }, isLoading: false });
    salaryQueriesMock.useUpdateWorkDays.mockReturnValue(mutationStub());
    salaryQueriesMock.useConfirmSalary.mockReturnValue(mutationStub());
    salaryQueriesMock.useUnconfirmSalary.mockReturnValue(mutationStub());
    salaryQueriesMock.useCloseSalaryPeriod.mockReturnValue(mutationStub());
    salaryQueriesMock.useReopenSalaryPeriod.mockReturnValue(mutationStub());
    salaryQueriesMock.useIssueSalaryPeriod.mockReturnValue(mutationStub());
    salaryQueriesMock.usePostSalaryPeriod.mockReturnValue(mutationStub());
    salaryQueriesMock.useRequestPostCloseAdjustment.mockReturnValue(mutationStub());
  });

  it('repro QA #12833: kỳ ĐANG MỞ + lái xe đã xác nhận — dòng khóa nói phạm vi lái xe, không mâu thuẫn với panel, chip không đòi "Đã chốt"', async () => {
    mockOverview('OPEN');
    mockSalary(confirmedSalary);
    renderPage();
    await waitFor(() => expect(screen.getByText('Bui Ngoc Long')).toBeTruthy());

    // Dòng khóa dưới lịch công: phạm vi LÁI XE (khóa sau xác nhận), không phải
    // thông điệp khóa kỳ — đúng 'nói rõ là lịch của lái xe đã khóa sau xác nhận'.
    expect(screen.getAllByText(/lái xe này/i).length).toBeGreaterThan(0);
    expect(screen.queryByText('Kỳ lương đã khóa — không thể chỉnh sửa ngày công')).toBeNull();

    // Panel toàn kỳ vẫn nói đúng sự thật: kỳ mở, chưa chốt, còn nút chốt.
    expect(screen.getByText('Kỳ lương chưa được chốt')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Chốt kỳ lương' })).toBeTruthy();

    // Chip TỔNG KẾT LƯƠNG THÁNG: đã xác nhận lái xe, KHÔNG phải 'Đã chốt'.
    const chip = summaryChipText();
    expect(chip).toContain('Đã xác nhận');
    expect(chip).not.toContain('Đã chốt');
    // Chip kỳ lương toàn kỳ song song: vẫn 'Đang mở' — hai chip cùng nói thật.
    expect(periodChipText()).toContain('Đang mở');
  });

  it('đóng kỳ THẬT SỰ: dòng khóa chuyển sang "Kỳ lương đã khóa" (thông điệp khóa kỳ giữ cho đóng kỳ)', async () => {
    mockOverview('CLOSED');
    mockSalary(confirmedSalary);
    renderPage();
    await waitFor(() => expect(screen.getByText('Bui Ngoc Long')).toBeTruthy());

    expect(screen.getAllByText('Kỳ lương đã khóa — không thể chỉnh sửa ngày công').length).toBeGreaterThan(0);
  });

  it('kỳ mở + lái xe CHƯA xác nhận: không có dòng khóa nào (mâu thuẫn chỉ xuất hiện sau confirm riêng)', async () => {
    mockOverview('OPEN');
    mockSalary(draftSalary);
    renderPage();
    await waitFor(() => expect(screen.getByText('Bui Ngoc Long')).toBeTruthy());

    expect(screen.queryByText(/không thể chỉnh sửa ngày công/)).toBeNull();
    expect(summaryChipText()).toContain('Bản nháp');
    expect(summaryChipText()).not.toContain('Đã chốt');
  });
});
