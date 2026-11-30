/**
 * Lương & Chấm công — định danh lái xe trùng tên (round 3, QA #13141).
 *
 * Round 2 thêm mã nhân viên; QA chỉ ra hai người KHÁC NHAU có thể mang cùng
 * một mã (QAPAY1128 trên cả driver 42 lẫn 43) — mã đơn lẻ không phân biệt
 * được. Bộ nhận diện nghiệp vụ (Mã NV · SĐT · GPLX · Xe) hiện cho nhóm trùng
 * tên mà mã không phân biệt hết: hai người khác nhau lệch nhau ở thuộc tính
 * nghiệp vụ; cùng một người liệt kê hai lần thì hai dòng giống hệt nhau (không
 * bịa định danh). Không bao giờ lộ khóa dòng kỹ thuật.
 */
import { render, screen, within, fireEvent } from '@testing-library/react';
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
vi.mock('../api/financialClient', () => ({
  financialClient: { getLedgerEntries: vi.fn().mockResolvedValue([]) },
}));

import SalaryAttendancePage from './SalaryAttendancePage';
import { DriverPayoutModal } from '../features/salary-attendance/salary-attendance-components';

// Giá trị định danh KHÔNG chứa token số đứng riêng trùng id dòng (7–14) để
// pin "không lộ khóa dòng" không dương tính giả.
const drivers = [
  // Hai người KHÁC nhau, cùng tên + cùng mã (ca QA #13141 — QAPAY1128).
  { id: 11, name: 'QA R10 Shift Driver', code: 'QR101129', phone: '0934567890', licenseNumber: 'GPLX-43E-112233', assignedTruckPlate: null, salary: { confirmationStatus: 'DRAFT' } },
  { id: 12, name: 'QA R10 Shift Driver', code: 'QR101129', phone: '0945678901', licenseNumber: 'GPLX-43E-445566', assignedTruckPlate: '51D-30034', salary: { confirmationStatus: 'DRAFT' } },
  // Hai người khác mã + cùng một người liệt kê hai lần (trùng mã) — nhóm 3.
  { id: 7, name: 'QA UI paydriver 1128', code: 'A-001', phone: '0912345678', licenseNumber: 'GPLX-43E-012345', assignedTruckPlate: '51D-20012', salary: { confirmationStatus: 'DRAFT' } },
  { id: 8, name: 'QA UI paydriver 1128', code: 'B-002', phone: '0923456789', licenseNumber: 'GPLX-43E-098765', assignedTruckPlate: null, salary: { confirmationStatus: 'DRAFT' } },
  { id: 9, name: 'QA UI paydriver 1128', code: 'A-001', phone: '0912345678', licenseNumber: 'GPLX-43E-012345', assignedTruckPlate: '51D-20012', salary: { confirmationStatus: 'DRAFT' } },
  // Cùng một người liệt kê hai lần, bộ nhận diện giống hệt nhau.
  { id: 13, name: 'Người trùng hồ sơ', code: 'SAME-01', phone: '0956789012', licenseNumber: 'GPLX-43E-778899', assignedTruckPlate: null, salary: { confirmationStatus: 'DRAFT' } },
  { id: 14, name: 'Người trùng hồ sơ', code: 'SAME-01', phone: '0956789012', licenseNumber: 'GPLX-43E-778899', assignedTruckPlate: null, salary: { confirmationStatus: 'DRAFT' } },
  // Tên duy nhất — dòng gọn.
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

describe('Danh sách lái xe phân biệt người trùng tên bằng bộ nhận diện nghiệp vụ', () => {
  it('hai người khác nhau cùng tên cùng mã (ca QA #13141): SĐT/GPLX/Xe phân biệt từng dòng', () => {
    renderWithClient(<SalaryAttendancePage />);
    // Dòng 11 vs 12 lệch nhau ngay ở SĐT và Xe — người thao tác chọn đúng người.
    const row11 = screen.getByRole('button', {
      name: 'Xem bảng công của QA R10 Shift Driver, mã nhân viên QR101129, số điện thoại 0934567890, giấy phép lái xe GPLX-43E-112233, xe phụ trách —',
    });
    const row12 = screen.getByRole('button', {
      name: 'Xem bảng công của QA R10 Shift Driver, mã nhân viên QR101129, số điện thoại 0945678901, giấy phép lái xe GPLX-43E-445566, xe phụ trách 51D-30034',
    });
    expect(row11).toBeVisible();
    expect(row12).toBeVisible();
    expect(within(row11).getByText('SĐT: 0934567890')).toBeVisible();
    expect(within(row11).getByText('GPLX: GPLX-43E-112233')).toBeVisible();
    expect(within(row11).getByText('Xe: —')).toBeVisible();
    expect(within(row12).getByText('SĐT: 0945678901')).toBeVisible();
    expect(within(row12).getByText('GPLX: GPLX-43E-445566')).toBeVisible();
    expect(within(row12).getByText('Xe: 51D-30034')).toBeVisible();
  });

  it('nhóm còn mã phân biệt (round-2 trio): mã giữ nguyên, cả nhóm mang bộ nhận diện', () => {
    renderWithClient(<SalaryAttendancePage />);
    expect(screen.getAllByText('Mã NV: A-001')).toHaveLength(2);
    expect(screen.getByText('Mã NV: B-002')).toBeVisible();
    // Bộ nhận diện mở vì nhóm có cặp cùng mã (7/9) — từng dòng vẫn đúng người.
    expect(screen.getAllByText('SĐT: 0912345678')).toHaveLength(2);
    expect(screen.getByText('SĐT: 0923456789')).toBeVisible();
    expect(
      screen.getByRole('button', {
        name: 'Xem bảng công của QA UI paydriver 1128, mã nhân viên B-002, số điện thoại 0923456789, giấy phép lái xe GPLX-43E-098765, xe phụ trách —',
      }),
    ).toBeVisible();
  });

  it('cùng một người liệt kê hai lần: hai dòng giống hệt nhau, không bịa định danh, không lộ khóa dòng', () => {
    renderWithClient(<SalaryAttendancePage />);
    const twinAria = 'Xem bảng công của Người trùng hồ sơ, mã nhân viên SAME-01, số điện thoại 0956789012, giấy phép lái xe GPLX-43E-778899, xe phụ trách —';
    expect(screen.getAllByRole('button', { name: twinAria })).toHaveLength(2);
    expect(screen.getAllByText('Mã NV: SAME-01')).toHaveLength(2);
    expect(screen.getAllByText('SĐT: 0956789012')).toHaveLength(2);
    // Khóa dòng kỹ thuật (id 7–14) không được xuất hiện trong nội dung dòng.
    for (const row of screen.getAllByRole('button', { name: /Xem bảng công/ })) {
      expect(row.textContent).not.toMatch(/\b(7|8|9|10|11|12|13|14)\b/);
    }
  });

  it('tên duy nhất: dòng gọn chỉ Mã NV — không thêm SĐT/GPLX/Xe vô ích', () => {
    renderWithClient(<SalaryAttendancePage />);
    expect(screen.getByText('Mã NV: —')).toBeVisible();
    const solo = screen.getByRole('button', { name: 'Xem bảng công của Người mới, mã nhân viên —' });
    expect(solo).toBeVisible();
    expect(solo.textContent).not.toContain('SĐT');
    expect(solo.textContent).not.toContain('GPLX');
    expect(solo.textContent).not.toContain('Xe:');
  });
});

describe('Hộp Ghi thanh toán lương phân biệt người trùng tên', () => {
  const roster = drivers.map(({ id, name, code, phone, licenseNumber, assignedTruckPlate }) => ({
    id, name, code, phone, licenseNumber, assignedTruckPlate,
  }));

  it('options "Tên · Mã · …" mang bộ nhận diện của nhóm trùng mã, không lộ khóa dòng', async () => {
    renderWithClient(
      <DriverPayoutModal isOpen onClose={() => {}} initialDriverId={null} drivers={roster} periodLabel="11/2026" />,
    );
    // UuiSelectField là combobox type-to-open (luật 20260921_1: focus trần
    // không mở menu) — gõ để mở và lọc.
    const combo = screen.getByRole('combobox', { name: /Lái xe/ }) as HTMLInputElement;
    combo.focus();
    fireEvent.change(combo, { target: { value: 'QR101129' } });
    expect(await screen.findByRole('option', {
      name: 'QA R10 Shift Driver · QR101129 · 0934567890 · GPLX-43E-112233 · —',
    })).toBeVisible();
    expect(screen.getByRole('option', {
      name: 'QA R10 Shift Driver · QR101129 · 0945678901 · GPLX-43E-445566 · 51D-30034',
    })).toBeVisible();

    // Tên duy nhất giữ nhãn gọn của round 2.
    fireEvent.change(combo, { target: { value: 'Người mới' } });
    expect(await screen.findByRole('option', { name: 'Người mới · —' })).toBeVisible();

    for (const option of screen.getAllByRole('option')) {
      expect(option.textContent).not.toMatch(/\b(7|8|9|10|11|12|13|14)\b/);
    }
  });

  it('field "Lái xe *" sau khi chọn hiện đúng định danh của người đó (không chỉ tên)', () => {
    renderWithClient(
      <DriverPayoutModal isOpen onClose={() => {}} initialDriverId={8} drivers={roster} periodLabel="11/2026" />,
    );
    expect(screen.getByRole('combobox')).toHaveDisplayValue(
      'QA UI paydriver 1128 · B-002 · 0923456789 · GPLX-43E-098765 · —',
    );
  });
});
