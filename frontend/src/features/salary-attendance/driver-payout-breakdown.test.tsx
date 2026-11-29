/**
 * SIL-1419 — hộp ghi thanh toán lương phải giải thích được số dư.
 *
 * QA-R14 retest: 'Hộp thoại không giải thích khoản nào đã thanh toán hay cách
 * tính số dư từ bảng lương. Đề nghị hiển thị lương đã chốt, khoản đã trả/điều
 * chỉnh và còn được thanh toán trước khi gửi.' The dialog therefore shows the
 * confirmed salary, the payouts that consumed it (the DRIVER ledger rows), and
 * the remaining payable — before the accountant submits.
 */
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { TxnType, type LedgerEntry } from '@tingting/shared';

vi.mock('../../hooks/useFinancialQueries', () => ({
  usePostDriverPayout: () => ({ mutate: vi.fn(), isPending: false, error: null }),
}));
vi.mock('../../components/shared/Toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));
vi.mock('../../api/expenseAccountingClient', () => ({
  expenseAccountingClient: { catalog: vi.fn().mockResolvedValue({ accounts: [] }) },
}));
vi.mock('../../api/financialClient', () => ({
  financialClient: { getLedgerEntries: vi.fn() },
}));

import { financialClient } from '../../api/financialClient';
import { DriverPayoutModal } from './salary-attendance-components';

const baseRow = {
  txnId: null,
  entityType: 'DRIVER',
  entityId: 7,
  receiptId: null,
  createdAt: '2026-11-29T00:00:00Z',
};

const payoutRow: LedgerEntry = {
  ...baseRow,
  id: 2,
  timestamp: '2026-11-29T00:00:00Z',
  txnType: TxnType.DRIVER_PAYOUT,
  credit: '0',
  debit: '14239',
  balance: '85761',
  note: 'Thanh toán lương (tiền mặt) — 2026-11-29',
};

const salaryCreditRow: LedgerEntry = {
  ...baseRow,
  id: 1,
  timestamp: '2026-11-28T00:00:00Z',
  txnType: TxnType.DRIVER_SALARY,
  credit: '100000',
  debit: '0',
  balance: '100000',
  receiptId: 'SAL-CONF:1',
  note: 'Lương tháng 11/2026 đã xác nhận',
};

function renderModal(props: {
  salary: { netSalary?: number; confirmationStatus?: string; adjustment?: number; postCloseAdjustment?: number } | null;
}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DriverPayoutModal
        isOpen
        onClose={vi.fn()}
        initialDriverId={7}
        drivers={[{ id: 7, name: 'QA R13 Pair Driver', code: 'A-001', salary: props.salary }]}
        periodLabel="11/2026"
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(financialClient.getLedgerEntries).mockReset();
});

describe('Hộp ghi thanh toán lương — lương đã chốt, đã trả, còn được thanh toán', () => {
  it('kỳ đã xác nhận: hiện ba số của QA-R14 và nêu rõ khoản nào đã thanh toán', async () => {
    vi.mocked(financialClient.getLedgerEntries).mockResolvedValue({
      items: [payoutRow, salaryCreditRow],
      total: 2,
      page: 1,
      pageSize: 100,
    });
    renderModal({ salary: { netSalary: 100_000, confirmationStatus: 'CONFIRMED', adjustment: 0, postCloseAdjustment: 0 } });

    await waitFor(() => expect(screen.getByText('85.761 ₫')).toBeVisible());
    // Lương đã chốt (snapshot net), không phải con số đang nhảy của bảng chấm công.
    expect(screen.getByText('100.000 ₫')).toBeVisible();
    // Khoản đã trả — có dòng nói rõ đó là khoản nào.
    expect(screen.getByText('14.239 ₫')).toBeVisible();
    expect(screen.getByText(/Thanh toán lương \(tiền mặt\) — 2026-11-29/)).toBeVisible();
    // Cách tính số dư nói thẳng luật trước khi gửi.
    expect(screen.getByText(/Số dư trên sổ cái DRIVER/)).toBeVisible();
  });

  it('kỳ chưa xác nhận: nói rõ "Chưa xác nhận" thay vì đưa vào số được trả', async () => {
    vi.mocked(financialClient.getLedgerEntries).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });
    renderModal({ salary: { netSalary: 100_000, confirmationStatus: 'DRAFT', adjustment: 0, postCloseAdjustment: 0 } });

    await waitFor(() => expect(screen.getByText('Chưa xác nhận')).toBeVisible());
    expect(screen.queryByText('100.000 ₫')).toBeNull();
  });
});
