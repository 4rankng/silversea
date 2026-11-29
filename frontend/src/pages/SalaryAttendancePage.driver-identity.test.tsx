/**
 * Lương & Chấm công — định danh lái xe trùng tên.
 *
 * Hai người trùng tên phải phân biệt được bằng mã nhân viên trong danh sách
 * và trong hộp ghi thanh toán; cùng một người bị liệt kê hai lần thì hai dòng
 * hiện cùng một mã (không bịa định danh, không lộ khóa dòng kỹ thuật).
 */
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi, beforeEach } from 'vitest';

const mockState: Record<string, unknown> = {};
vi.mock('../features/salary-attendance/useSalaryAttendancePage', () => ({
  useSalaryAttendancePage: () => mockState,
}));
vi.mock('../hooks/useFinancialQueries', () => ({
  usePostDriverPayout: () => ({ mutate: vi.fn(), isPending: false, error: null }),
}));
vi.mock('../components/shared/Toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));
vi.mock('../api/expenseAccountingClient', () => ({
  expenseAccountingClient: { catalog: vi.fn().mockResolvedValue({ accounts: [] }) },
}));

import SalaryAttendancePage from './SalaryAttendancePage';
import { DriverPayoutModal } from '../features/salary-attendance/salary-attendance-components';

// Hai người trùng tên khác mã + cùng một người liệt kê hai lần (trùng mã).
const drivers = [
  { id: 7, name: 'QA UI paydriver 1128', code: 'A-001', salary: { confirmationStatus: 'DRAFT' } },
  { id: 8, name: 'QA UI paydriver 1128', code: 'B-002', salary: { confirmationStatus: 'DRAFT' } },
  { id: 9, name: 'QA UI paydriver 1128', code: 'A-001', salary: { confirmationStatus: 'DRAFT' } },
  { id: 10, name: 'Người mới', code: null, salary: { confirmationStatus: 'DRAFT' } },
];

function hookState() {
  return {
    month: 11,
    year: 2026,
    goPrev: vi.fn(),
    goNext: vi.fn(),
    selectedDriverId: null,
    setSelectedDriverId: vi.fn(),
    rootRef: { current: null },
    handleBack: vi.fn(),
    listLoading: false,
    salary: null,
    salaryLoading: false,
    wdLoading: false,
    isUpdating: false,
    toast: vi.fn(),
    canPostPayout: true,
    canReopenCompanyPeriod: false,
    periodKey: '2026-11',
    lifecycle: null,
    periodOverviewLoading: false,
    periodAdjustments: [],
    drivers,
    filteredDrivers: drivers,
    aggregates: { total: drivers.length, confirmed: 0, totalNet: 0, totalTripDays: 0, totalStandbyDays: 0 },
    workdayEditLocked: true,
    isConfirmed: false,
    periodClosed: false,
    workdayLockReason: 'driver',
    adjustmentModalOpen: false,
    setAdjustmentModalOpen: vi.fn(),
    payoutOpen: false,
    setPayoutOpen: vi.fn(),
    reopenReason: '',
    setReopenReason: vi.fn(),
    reopenReasonError: null,
    setReopenReasonError: vi.fn(),
    workDayMap: new Map(),
    handleCellClick: vi.fn(),
    parseLocalDate: (d: string) => new Date(d),
    dates: [],
    calCells: [],
    leaveDialogDate: null,
    leaveNoteText: '',
    setLeaveNoteText: vi.fn(),
    leaveNoteError: null,
    submitLeaveNote: vi.fn(),
    cancelLeaveNote: vi.fn(),
    closePeriodMutation: { isPending: false, mutate: vi.fn() },
    issuePeriodMutation: { isPending: false, mutate: vi.fn() },
    postPeriodMutation: { isPending: false, mutate: vi.fn() },
    reopenPeriodMutation: { isPending: false, mutate: vi.fn() },
    confirmMutation: { isPending: false, mutate: vi.fn() },
    unconfirmMutation: { isPending: false, mutate: vi.fn() },
    requestAdjustmentMutation: { isPending: false, mutate: vi.fn() },
  };
}

function renderWithClient(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  Object.assign(mockState, hookState());
});

describe('Danh sách lái xe hiện mã nhân viên phân biệt người trùng tên', () => {
  it('hai người trùng tên khác mã: từng dòng hiện đúng mã của mình', () => {
    renderWithClient(<SalaryAttendancePage />);
    expect(screen.getAllByText('Mã NV: A-001')).toHaveLength(2);
    expect(screen.getByText('Mã NV: B-002')).toBeVisible();
  });

  it('cùng một người liệt kê hai lần: hai dòng mang cùng một mã, không bịa khóa dòng', () => {
    renderWithClient(<SalaryAttendancePage />);
    const dupes = screen.getAllByRole('button', {
      name: 'Xem bảng công của QA UI paydriver 1128, mã nhân viên A-001',
    });
    expect(dupes).toHaveLength(2);
    // Khóa dòng kỹ thuật (id 7/8/9) không được xuất hiện trong nội dung dòng.
    for (const row of screen.getAllByRole('button', { name: /Xem bảng công/ })) {
      expect(row.textContent).not.toMatch(/\b(7|8|9)\b/);
    }
  });

  it('láy xe thiếu mã hiển thị dấu —, không để trống', () => {
    renderWithClient(<SalaryAttendancePage />);
    expect(screen.getByText('Mã NV: —')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Xem bảng công của Người mới, mã nhân viên —' }),
    ).toBeVisible();
  });
});

describe('Hộp ghi thanh toán lương gắn mã nhân viên vào lựa chọn', () => {
  it('QA #12882 — trường "Lái xe" sau khi CHỌN hiển thị tên + mã (không chỉ tên)', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 120, y: 200, width: 280, height: 34 }),
    );
    renderWithClient(
      <DriverPayoutModal isOpen onClose={vi.fn()} initialDriverId={null} drivers={drivers} periodLabel="11/2026" />,
    );
    const input = screen.getByRole('combobox', { name: /Lái xe/ }) as HTMLElement;
    await act(async () => { input.focus(); fireEvent.click(input); });
    await waitFor(() => expect(screen.getAllByRole('option').length).toBeGreaterThan(1));
    fireEvent.click(screen.getByText('QA UI paydriver 1128 · B-002'));
    // QA fail #12882: field 'Lái xe *' trước fix chỉ hiện tên — hai bản ghi
    // trùng tên không phân biệt được. Sau chọn: tên + mã.
    const shown = 'value' in input ? String((input as HTMLInputElement).value) : (input.textContent ?? '');
    expect(shown).toContain('QA UI paydriver 1128 · B-002');
    vi.restoreAllMocks();
  });

  it('mỗi lựa chọn mang tên + mã; hai dòng cùng người cùng mã, khác người khác mã', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 120, y: 200, width: 280, height: 34 }),
    );
    renderWithClient(
      <DriverPayoutModal isOpen onClose={vi.fn()} initialDriverId={null} drivers={drivers} periodLabel="11/2026" />,
    );
    const input = screen.getByRole('combobox', { name: /Lái xe/ });
    await act(async () => { input.focus(); fireEvent.click(input); });
    await waitFor(() => expect(screen.getAllByRole('option').length).toBeGreaterThan(1));
    const labels = screen.getAllByRole('option').map(o => o.textContent);
    expect(labels).toContain('QA UI paydriver 1128 · A-001');
    expect(labels).toContain('QA UI paydriver 1128 · B-002');
    expect(labels).toContain('Người mới · —');
    expect(labels.filter(l => l === 'QA UI paydriver 1128 · A-001')).toHaveLength(2);
    // Không lộ khóa dòng kỹ thuật thay định danh nghiệp vụ.
    for (const label of labels) {
      expect(label).not.toMatch(/\b(7|8|9|10)\b/);
    }
    vi.restoreAllMocks();
  });
});
