// SIL-1375 (OPS-04) — the popup footer's Tổng is the SUM of the active tab's
// typed rows, never the last-filled row. QA 29/11 repro'd 1.500.000 +
// 1.900.800 showing 1.900.800 on PHÍ CÓ HÓA ĐƠN (same on the dup-ID control
// and on PHÍ KHÔNG HÓA ĐƠN with 300.000 + 400.000 → 400.000); these pins
// hold the tab-sum law. Rows themselves always saved the right amounts —
// this is the footer read-back only.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/shared/Toast';
import type { OpsOrderItem } from '../../api/opsClient';
import { OpsExpenseFormModal } from './OpsExpenseFormModal';

const api = vi.hoisted(() => ({ getExpenseTypes: vi.fn(), getExpensePhotos: vi.fn(), getContainerClaimants: vi.fn(), checkExpenseDuplicates: vi.fn(), createExpense: vi.fn(), updateExpense: vi.fn(), createExpenseType: vi.fn() }));
vi.mock('../../api/opsClient', () => ({ opsClient: api }));

const types = { items: [
  { id: 1, code: 'PHI_NANG_HA', name: 'Phí nâng hạ', requiresInvoice: true },
  { id: 2, code: 'CONG_NHAN', name: 'Chi công nhân', requiresInvoice: false },
] };

const order: OpsOrderItem = {
  id: 8, shipmentCode: 'SHP-20260923-0028', status: 'IN_PROGRESS', tradeDirection: 'IMPORT',
  billRef: 'YMLU8923410', customerName: 'Khách hàng', routeName: 'Hải Phòng', pinned: false, pinnedAt: null,
  containerCount: 2, containerNumbers: ['TGHU1234567', 'TGHU7654321'], containerIds: [33, 44],
};

async function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const close = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ToastProvider>
          <OpsExpenseFormModal order={order} onClose={close} />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole('tab', { name: 'PHÍ KHÔNG HÓA ĐƠN' });
  return { client, close };
}

function block(name: string): HTMLElement {
  return screen.getByRole('region', { name });
}

function feeRow(blockName: string, ordinal: number): HTMLElement {
  return within(block(blockName)).getByRole('region', { name: `Khoản ${ordinal}` });
}

async function chooseRowType(blockName: string, ordinal: number, name: string) {
  const trigger = within(feeRow(blockName, ordinal)).getByRole('button', { name: /Loại phí/ });
  await waitFor(() => expect(trigger).toBeEnabled());
  await act(async () => { fireEvent.click(trigger); });
  fireEvent.click(await screen.findByRole('option', { name }));
}

function amountOf(blockName: string, ordinal: number): HTMLInputElement {
  return within(feeRow(blockName, ordinal)).getByLabelText(/Số tiền \(₫\)/) as HTMLInputElement;
}

beforeEach(() => {
  vi.resetAllMocks();
  api.getExpenseTypes.mockResolvedValue(types);
  api.getExpensePhotos.mockResolvedValue({ items: [] });
  api.getContainerClaimants.mockResolvedValue([]);
  api.checkExpenseDuplicates.mockResolvedValue({ items: [] });
  api.createExpense.mockResolvedValue({});
  api.updateExpense.mockResolvedValue({});
});

describe('ops expense form — footer Tổng sums the typed rows of the active tab (SIL-1375)', { timeout: 20_000 }, () => {
  it('invoice tab: 1.500.000 + 1.900.800 → Tổng 3.400.800 ₫; an added empty row never moves the total', async () => {
    await show();
    fireEvent.click(screen.getByRole('tab', { name: 'PHÍ CÓ HÓA ĐƠN' }));
    // The invoice tab opens with no rows (unlike the no-invoice tab's blank
    // row) — the operator's first '＋ Thêm chi phí' creates Khoản 1.
    fireEvent.click(screen.getByRole('button', { name: '＋ Thêm chi phí' }));
    await chooseRowType('Phí có hóa đơn', 1, 'Phí nâng hạ');
    fireEvent.change(within(feeRow('Phí có hóa đơn', 1)).getByLabelText(/Số hóa đơn/), { target: { value: 'QA-SSQA2C-01' } });
    fireEvent.change(amountOf('Phí có hóa đơn', 1), { target: { value: '1500000' } });
    expect(screen.getByText('Tổng: 1.500.000 ₫')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '＋ Thêm chi phí' }));
    expect(amountOf('Phí có hóa đơn', 2).value).toBe('');
    expect(screen.getByText('Tổng: 1.500.000 ₫')).toBeVisible();

    fireEvent.change(amountOf('Phí có hóa đơn', 2), { target: { value: '1900800' } });
    expect(screen.getByText('Tổng: 3.400.800 ₫')).toBeVisible();
  });

  it('no-invoice tab: 300.000 + 400.000 → Tổng 700.000 ₫', async () => {
    await show();
    await chooseRowType('Phí không hóa đơn', 1, 'Chi công nhân');
    fireEvent.change(amountOf('Phí không hóa đơn', 1), { target: { value: '300000' } });
    fireEvent.click(screen.getByRole('button', { name: '＋ Thêm chi phí' }));
    await chooseRowType('Phí không hóa đơn', 2, 'Chi công nhân');
    fireEvent.change(amountOf('Phí không hóa đơn', 2), { target: { value: '400000' } });
    expect(screen.getByText('Tổng: 700.000 ₫')).toBeVisible();
  });
});
