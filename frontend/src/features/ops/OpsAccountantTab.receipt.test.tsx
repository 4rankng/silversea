// SIL-1465 — the Phiếu-thu chip on the accountant board's Số-HĐ cell: an
// isReceipt row still waiting for its invoice conversion wears the amber
// chip (title 'Chờ đổi hóa đơn') in BOTH display branches; after the convert
// the real invoice number shows and the chip is gone. Harness mirrors
// OpsAccountantTab.test.tsx (lib/api mock + null auth).
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/shared/Toast';
import { OpsAccountantTab } from './OpsAccountantTab';

const { apiGet, apiPost, authUser } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), authUser: vi.fn() }));
vi.mock('../../lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/api')>(),
  api: { get: apiGet, post: apiPost, patch: vi.fn(), delete: vi.fn(), upload: vi.fn() },
}));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ user: authUser() }) }));

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <OpsAccountantTab />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const expense = (overrides: Record<string, unknown> = {}) => ({
  id: 5, shipmentId: 10, shipmentCode: 'SS-9', billRef: 'BL-9', containerNumber: null,
  expenseTypeCode: 'NANGHA', expenseTypeName: 'Nâng/hạ', requiresInvoice: true,
  amount: '350000', paidAt: '2026-09-07', note: null, approvalStatus: 'RECORDED',
  rejectionReason: null, opsSettlementId: null, hasPhoto: true, paidById: 7,
  paidByName: 'Ops A', createdAt: '2026-09-07T00:00:00.000Z', version: 1,
  ...overrides,
});

function mockExpenses(items: ReturnType<typeof expense>[]) {
  apiGet.mockImplementation((url: string) => {
    if (url.startsWith('/ops/admin/expenses')) return Promise.resolve({ items });
    return Promise.resolve({ items: [] });
  });
}

beforeEach(() => {
  apiGet.mockReset();
  apiPost.mockReset();
  // An accountant seat is what turns the inline Số-HĐ edit-trigger button on
  // (actionable = canConfirm && version != null && confirmedAt == null).
  authUser.mockReset().mockReturnValue({ role: 'ACCOUNTANT' });
});

describe('OpsAccountantTab — the Phiếu-thu chip (SIL-1465)', () => {
  it('chips a receipt row waiting for its invoice, in the editable button branch', async () => {
    mockExpenses([expense({ id: 1, isReceipt: true, invoiceNumber: null })]);
    renderTab();
    const cell = await screen.findByRole('button', { name: 'Sửa số hóa đơn dòng 1' });
    expect(cell).toHaveTextContent('X');
    const chip = screen.getByTitle('Chờ đổi hóa đơn');
    expect(chip).toHaveTextContent('Phiếu thu');
  });

  it('drops the chip once the invoice number exists and never chips a plain invoice row', async () => {
    mockExpenses([
      expense({ id: 1, isReceipt: true, invoiceNumber: 'HD-2026-100' }),
      expense({ id: 2, isReceipt: false, invoiceNumber: null }),
    ]);
    renderTab();
    await screen.findByText('HD-2026-100');
    expect(screen.queryByTitle('Chờ đổi hóa đơn')).toBeNull();
    expect(screen.queryByText('Phiếu thu')).toBeNull();
  });

  it('chips a settled (non-editable) receipt row too', async () => {
    mockExpenses([expense({ id: 3, isReceipt: true, invoiceNumber: null, confirmedAt: '2026-09-08T00:00:00.000Z' })]);
    renderTab();
    await screen.findByText('X');
    const chip = screen.getByTitle('Chờ đổi hóa đơn');
    expect(chip).toHaveTextContent('Phiếu thu');
  });
});
