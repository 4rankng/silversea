/**
 * SIL-1493 (UX-07) — hộp "Ghi thanh toán lương" cấm Ghi nhận khi payable = 0
 * HOẶC kỳ lương "Chưa xác nhận", nói rõ lý do không trả được kèm bước tiếp
 * theo của kỳ lương (xác nhận / chốt kỳ). Repro QA: hàng "Chưa xác nhận" +
 * khả dụng 0 ₫ vẫn mở dialog và nhập được cho tới khi bấm.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('../../hooks/useFinancialQueries', () => ({
  usePostDriverPayout: () => ({ mutate: vi.fn(), isPending: false, error: null }),
}));
vi.mock('../../components/shared/Toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));
vi.mock('../../api/expenseAccountingClient', () => ({
  expenseAccountingClient: { catalog: vi.fn().mockResolvedValue({ accounts: [{ id: 5, name: 'Quỹ tiền mặt R2-F2' }] }) },
}));
const { ledgerMock } = vi.hoisted(() => ({ ledgerMock: vi.fn() }));
vi.mock('../../api/financialClient', () => ({
  financialClient: { getLedgerEntries: ledgerMock },
}));

import { DriverPayoutModal } from './salary-attendance-components';

function renderModal(driverSalary: { confirmationStatus?: string; netSalary?: number } | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DriverPayoutModal
        isOpen
        onClose={() => {}}
        initialDriverId={11}
        drivers={[{ id: 11, name: 'QA Dec01 Attendance Sync', code: 'QADO1SYNC', salary: driverSalary }]}
        periodLabel="12/2026"
      />
    </QueryClientProvider>,
  );
}

async function fillForm() {
  fireEvent.change(await screen.findByLabelText(/Số tiền/), { target: { value: '100000' } });
  // Quỹ chi có 2 options → UuiSelectField dựng biến thể không-searchable:
  // trigger là button mang nhãn giá trị hiện tại (placeholder '— Chọn quỹ chi —').
  fireEvent.click(screen.getByRole('button', { name: /Chọn quỹ chi/ }));
  fireEvent.click(await screen.findByRole('option', { name: 'Quỹ tiền mặt R2-F2' }));
}

beforeEach(() => ledgerMock.mockReset());

describe('DriverPayoutModal gating (SIL-1493 UX-07)', () => {
  it('kỳ Chưa xác nhận + khả dụng 0 ₫: Ghi nhận tắt, nêu lý do + bước tiếp theo', async () => {
    ledgerMock.mockResolvedValue({ items: [{ id: 1, txnType: 'DRIVER_PAYOUT', debit: 1, balance: 0, timestamp: '2026-12-01T10:00:00.000Z' }] });
    renderModal({ confirmationStatus: 'DRAFT', netSalary: 0 });
    await fillForm();
    expect(screen.getByRole('button', { name: 'Ghi nhận' })).toBeDisabled();
    expect(screen.getByText(/Không có khoản được thanh toán/)).toBeVisible();
    expect(screen.getByText(/Bước tiếp theo: xác nhận bảng lương kỳ 12\/2026, sau đó chốt kỳ, rồi mới ghi thanh toán/)).toBeVisible();
  });

  it('kỳ Chưa xác nhận nhưng còn số dư tích lũy: vẫn cấm, lý do tên kỳ lương', async () => {
    ledgerMock.mockResolvedValue({ items: [{ id: 1, txnType: 'DRIVER_PAYOUT', debit: 1, balance: 500000, timestamp: '2026-12-01T10:00:00.000Z' }] });
    renderModal({ confirmationStatus: 'DRAFT', netSalary: 900000 });
    await fillForm();
    expect(screen.getByRole('button', { name: 'Ghi nhận' })).toBeDisabled();
    expect(screen.getByText(/Kỳ lương 12\/2026 chưa xác nhận — chưa thể ghi thanh toán/)).toBeVisible();
  });

  it('kỳ đã xác nhận + còn số dư: Ghi nhận mở lại', async () => {
    ledgerMock.mockResolvedValue({ items: [{ id: 1, txnType: 'DRIVER_PAYOUT', debit: 1, balance: 500000, timestamp: '2026-12-01T10:00:00.000Z' }] });
    renderModal({ confirmationStatus: 'CONFIRMED', netSalary: 900000 });
    await fillForm();
    expect(screen.getByRole('button', { name: 'Ghi nhận' })).toBeEnabled();
  });
});
