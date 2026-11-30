// SIL-1465 — the '[ ] Phiếu thu' flag on the trip ancillary-fee form: on, the
// Số field reads 'Số phiếu thu (tùy chọn)' and the payload ships isReceipt +
// receiptNumber (no invoice number); off, the plain invoice payload. A saved
// receipt fee re-opens the form pre-checked. Harness mocks tripClient +
// catalogs over a QueryClientProvider.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const tripClient = vi.hoisted(() => ({ listTripExpenses: vi.fn(), createTripExpense: vi.fn(), updateTripExpense: vi.fn() }));
const catalogs = vi.hoisted(() => ({ useCatalogs: vi.fn() }));
vi.mock('../../api/tripClient', () => ({ tripClient }));
vi.mock('../../hooks/useCatalogs', () => catalogs);

import { AncillaryFeesCard } from './AncillaryFeesCard';

const fee = (overrides: Record<string, unknown> = {}) => ({
  id: 9, tripId: 10, expenseType: 'LIFT', buyAmount: '500000', sellAmount: '500000',
  settlementMethod: 'COMPANY_DIRECT', supplierId: null, forwarderId: null,
  containerNumber: null, invoiceNumber: null, invoiceDate: null,
  declarationNumber: null, note: null, isReceipt: false,
  ...overrides,
});

function renderCard(expenses: ReturnType<typeof fee>[] = []) {
  // The fixture rows ARE the mocked wire payload (beforeEach defaults to []).
  tripClient.listTripExpenses.mockResolvedValue({ items: expenses });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><AncillaryFeesCard tripId={10} /></QueryClientProvider>);
}

/** The Loại-phí select is a UuiSelectField combobox: open the trigger, click
 *  the first real option (never the 'Chọn …' placeholder). */
async function chooseFirstFeeType() {
  fireEvent.click(screen.getAllByRole('combobox', { name: /Loại phí/ })[0]);
  fireEvent.click((await screen.findAllByRole('option', { name: /^(?!Chọn)/ }))[0]);
}

async function openForm() {
  // The desktop add-row is a plain <tr>; the mobile twin carries the button.
  fireEvent.click(await screen.findByRole('button', { name: 'Thêm phí' }));
}

/** The card renders the desktop row's Sửa (aria-labelled) and the mobile
 *  card's 'Sửa phí' — click the first. */
async function openEdit() {
  fireEvent.click((await screen.findAllByRole('button', { name: /Sửa/ }))[0]);
}

beforeEach(() => {
  tripClient.listTripExpenses.mockReset().mockResolvedValue({ items: [] });
  tripClient.createTripExpense.mockReset().mockResolvedValue(fee());
  tripClient.updateTripExpense.mockReset().mockResolvedValue(fee());
  catalogs.useCatalogs.mockReset().mockReturnValue({ data: undefined });
});

/** The Số-tiền-gốc field: the card's pre-existing label sits beside the
 *  InputWithPrefix (not associated), so the test reads the input directly. */
function amountInput(): HTMLInputElement {
  return document.querySelector('.tc-input-prefix input') as HTMLInputElement;
}

describe('AncillaryFeesCard — the Phiếu thu flag (SIL-1465)', () => {
  it('checked: label reads tùy chọn and the create payload ships the receipt lane', async () => {
    // The add affordances live beside the table — render with one row.
    renderCard([fee()]);
    await openForm();
    await chooseFirstFeeType();
    fireEvent.change(amountInput(), { target: { value: '500000' } });
    expect(screen.getByLabelText('Số hóa đơn')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Phiếu thu'));
    expect(screen.getByLabelText('Số phiếu thu (tùy chọn)')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Số phiếu thu (tùy chọn)'), { target: { value: 'PT-2026-900' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu phí' }));
    await waitFor(() => expect(tripClient.createTripExpense).toHaveBeenCalledTimes(1));
    const payload = tripClient.createTripExpense.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).toMatchObject({ isReceipt: true, receiptNumber: 'PT-2026-900' });
    expect(payload.invoiceNumber).toBeUndefined();
  });

  it('unchecked: the payload keeps the plain invoice lane', async () => {
    renderCard([fee()]);
    await openForm();
    await chooseFirstFeeType();
    fireEvent.change(amountInput(), { target: { value: '500000' } });
    fireEvent.change(screen.getByLabelText('Số hóa đơn'), { target: { value: 'HD-001' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu phí' }));
    await waitFor(() => expect(tripClient.createTripExpense).toHaveBeenCalledTimes(1));
    const payload = tripClient.createTripExpense.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).toMatchObject({ isReceipt: false, invoiceNumber: 'HD-001' });
    expect(payload.receiptNumber).toBeUndefined();
  });

  it('a saved receipt fee re-opens the form pre-checked with its receipt number', async () => {
    renderCard([fee({ isReceipt: true, receiptNumber: 'PT-2026-900' })]);
    await openEdit();
    expect(await screen.findByLabelText('Phiếu thu')).toBeChecked();
    expect(screen.getByLabelText('Số phiếu thu (tùy chọn)')).toHaveValue('PT-2026-900');
  });
});
