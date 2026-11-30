// SIL-1465 (CR-012 CR12-04) — the '[ ] Phiếu thu' flag on the Ops expense
// form's invoice tab. Pinned: checking it renames the cell to 'Số phiếu thu
// (tùy chọn)', stands the required Số-hóa-đơn law down so the row saves with
// the field EMPTY, ships isReceipt + receiptNumber with invoiceNumber null,
// and unchecking restores the old behavior exactly ('Số hóa đơn *' + the
// required block). The edit modal pre-checks the flag from the wire (the
// badge flag persists on edit loads). Harness mirrors
// OpsExpenseFormModal.containers.test.tsx.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/shared/Toast';
import type { OpsExpenseRow, OpsOrderItem } from '../../api/opsClient';
import { OpsExpenseFormModal } from './OpsExpenseFormModal';
import { OpsExpenseEditModal } from './OpsExpenseEditModal';

const api = vi.hoisted(() => ({ getExpenseTypes: vi.fn(), getExpensePhotos: vi.fn(), getContainerClaimants: vi.fn(), checkExpenseDuplicates: vi.fn(), createExpense: vi.fn(), updateExpense: vi.fn() }));
vi.mock('../../api/opsClient', () => ({ opsClient: api }));
vi.mock('../../lib/api/photo', () => ({ useAuthedPhotoUrls: () => [] }));
const authState = vi.hoisted(() => ({ role: null as string | null }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ user: authState.role == null ? null : { role: authState.role } }) }));

const types = { items: [
  { id: 1, code: 'SOI_CHIEU', name: 'Phí soi chiếu', requiresInvoice: true },
  { id: 4, code: 'CONG_NHAN', name: 'Chi công nhân', requiresInvoice: false },
] };

const order: OpsOrderItem = {
  id: 8, shipmentCode: 'SHP-20260923-0028', status: 'IN_PROGRESS', tradeDirection: 'IMPORT',
  billRef: 'YMLU8923410', customerName: 'Khách hàng', routeName: 'Hải Phòng', pinned: false, pinnedAt: null,
  containerCount: 2, containerNumbers: ['TGHU1234567', 'TGHU7654321'], containerIds: [33, 44],
};

const entry: OpsExpenseRow = { id: 7, shipmentId: 8, shipmentCode: order.shipmentCode, billRef: order.billRef, containerNumber: null, expenseTypeCode: 'SOI_CHIEU', expenseTypeName: 'Phí soi chiếu', requiresInvoice: true, amount: '450000', paidAt: '2026-09-23', note: null, approvalStatus: 'RECORDED', rejectionReason: null, opsSettlementId: null, hasPhoto: false, paidById: 12, paidByName: 'Ops', createdAt: '2026-09-23T00:00:00Z', version: 1 };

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

function invoiceBlock(): HTMLElement {
  return screen.getByRole('region', { name: 'Phí có hóa đơn' });
}

async function openInvoiceTab() {
  await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'PHÍ CÓ HÓA ĐƠN' })); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '＋ Thêm chi phí' })); });
}

async function chooseInvoiceFee() {
  const trigger = within(invoiceBlock()).getByRole('button', { name: /Loại phí/ });
  await waitFor(() => expect(trigger).toBeEnabled());
  await act(async () => { fireEvent.click(trigger); });
  fireEvent.click(await screen.findByRole('option', { name: 'Phí soi chiếu' }));
}

function fillAmount(value: string) {
  fireEvent.change(within(invoiceBlock()).getByLabelText(/Số tiền \(₫\)/), { target: { value } });
}

beforeEach(() => {
  vi.resetAllMocks();
  authState.role = null;
  api.getExpenseTypes.mockResolvedValue(types);
  api.getExpensePhotos.mockResolvedValue({ items: [] });
  api.getContainerClaimants.mockResolvedValue([]);
  api.checkExpenseDuplicates.mockResolvedValue({ items: [] });
  api.createExpense.mockResolvedValue(entry);
  api.updateExpense.mockResolvedValue(entry);
});

describe('Ops expense form — the Phiếu thu flag (SIL-1465)', { timeout: 20_000 }, () => {
  it('unchecked keeps the old law: label Số hóa đơn * and the empty field blocks Lưu', async () => {
    await show();
    await openInvoiceTab();
    await chooseInvoiceFee();
    fillAmount('450000');
    const block = invoiceBlock();
    expect(within(block).getByLabelText(/^Số hóa đơn \*/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lưu' })).toBeDisabled();
    expect(screen.getAllByText('Số hóa đơn là bắt buộc với phí có hóa đơn.').length).toBeGreaterThan(0);
  });

  it('checked: label reads Số phiếu thu (tùy chọn), the row saves with the field EMPTY', async () => {
    const { client, close } = await show();
    await openInvoiceTab();
    await chooseInvoiceFee();
    fillAmount('450000');
    const block = invoiceBlock();
    fireEvent.click(within(block).getByLabelText('Phiếu thu'));
    // The cell renames and loses the required law — no red message, Lưu opens.
    expect(within(block).getByLabelText(/^Số phiếu thu/)).toBeInTheDocument();
    expect(within(block).queryByLabelText(/^Số hóa đơn \*/)).toBeNull();
    expect(screen.queryByText('Số hóa đơn là bắt buộc với phí có hóa đơn.')).toBeNull();
    const save = screen.getByRole('button', { name: 'Lưu' });
    expect(save).toBeEnabled();
    fireEvent.submit((save as HTMLButtonElement).form!);
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    // The wire ships the receipt lane: isReceipt + empty receiptNumber, the
    // invoice number null (it arrives later via the convert action).
    expect(api.createExpense.mock.calls[0][0]).toMatchObject({
      hasInvoice: true, isReceipt: true, receiptNumber: null, invoiceNumber: null, amount: '450000',
    });
    client.clear();
  });

  it('checked with a typed number: the number rides receiptNumber (still invoiceNumber null)', async () => {
    const { client, close } = await show();
    await openInvoiceTab();
    await chooseInvoiceFee();
    fillAmount('450000');
    fireEvent.click(within(invoiceBlock()).getByLabelText('Phiếu thu'));
    fireEvent.change(within(invoiceBlock()).getByLabelText(/^Số phiếu thu/), { target: { value: 'PT-2026-001' } });
    fireEvent.submit((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).form!);
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(api.createExpense.mock.calls[0][0]).toMatchObject({
      isReceipt: true, receiptNumber: 'PT-2026-001', invoiceNumber: null,
    });
    client.clear();
  });

  it('unchecking restores the invoice row exactly: required law comes back and blocks Lưu', async () => {
    await show();
    await openInvoiceTab();
    await chooseInvoiceFee();
    fillAmount('450000');
    const block = invoiceBlock();
    fireEvent.click(within(block).getByLabelText('Phiếu thu'));
    fireEvent.click(within(block).getByLabelText('Phiếu thu'));
    expect(within(block).getByLabelText(/^Số hóa đơn \*/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lưu' })).toBeDisabled();
  });
});

describe('Ops expense edit modal — the badge flag persists on edit loads (SIL-1465)', { timeout: 20_000 }, () => {
  it('pre-checks Phiếu thu from the wire and ships the receipt fields back', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const close = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ToastProvider>
            <OpsExpenseEditModal entry={{ ...entry, costGroup: 'INVOICED_OTHER', isReceipt: true, receiptNumber: 'PT-2026-001' }} onClose={close} />
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    // The checkbox is pre-checked from the wire and the cell reads the
    // optional receipt label; the plain invoice field is out of the way.
    expect(screen.getByLabelText('Phiếu thu')).toBeChecked();
    expect(screen.getByLabelText(/^Số phiếu thu/)).toHaveValue('PT-2026-001');
    expect(screen.queryByLabelText(/^Số hóa đơn/)).toBeNull();
    fireEvent.change(screen.getByLabelText(/Lý do/), { target: { value: 'Sửa phiếu thu' } });
    const save = screen.getByRole('button', { name: 'Lưu' });
    // The catalog gate must land before Lưu opens (typesReady).
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(api.updateExpense).toHaveBeenCalledTimes(1));
    const body = api.updateExpense.mock.calls[0][1] as Record<string, unknown>;
    expect(body).toMatchObject({ isReceipt: true, receiptNumber: 'PT-2026-001', invoiceNumber: null, reason: 'Sửa phiếu thu' });
    client.clear();
  });
});
