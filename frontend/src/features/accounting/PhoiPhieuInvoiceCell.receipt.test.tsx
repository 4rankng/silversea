// SIL-1465 — the Phiếu-thu chip on the phoi-phieu board's inline Số-HĐ cell:
// an isReceipt chi-hộ khoản still waiting for its invoice (Số HĐ empty) wears
// the amber chip; with an invoice number (or a non-receipt row) the chip is
// gone. The edit law itself is untouched.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const phoi = vi.hoisted(() => ({ correctPhoiPhieuRow: vi.fn(), updatePhoiPhieuRowAmounts: vi.fn() }));
vi.mock('../../api/phoiPhieuClient', () => ({ correctPhoiPhieuRow: phoi.correctPhoiPhieuRow, updatePhoiPhieuRowAmounts: phoi.updatePhoiPhieuRowAmounts }));

import { PhoiPhieuInvoiceCell, PHOI_INVOICE_EDIT_REASON } from './PhoiPhieuInvoiceCell';

const row = (overrides: Record<string, unknown> = {}) => ({
  entryId: 501, sourceId: 71, version: 2, sourceKind: 'OPS' as const,
  feeName: 'Phí nâng cont', invoiceNumber: null as string | null, confirmed: false,
  ...overrides,
});

function renderCell(chiHoRow: ReturnType<typeof row>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><PhoiPhieuInvoiceCell tripId={10} chiHoRow={chiHoRow} ariaLabel="Số HĐ — Phí nâng cont" /></QueryClientProvider>);
}

beforeEach(() => {
  phoi.correctPhoiPhieuRow.mockReset().mockResolvedValue({});
  phoi.updatePhoiPhieuRowAmounts.mockReset().mockResolvedValue({});
});

describe('PhoiPhieuInvoiceCell — the Phiếu-thu chip (SIL-1465)', () => {
  it('chips a receipt row waiting for its invoice and keeps the edit working', async () => {
    renderCell(row({ isReceipt: true }));
    expect(screen.getByTitle('Chờ đổi hóa đơn')).toHaveTextContent('Phiếu thu');
    const input = screen.getByLabelText('Số HĐ — Phí nâng cont') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'HD-2026-900' } });
    fireEvent.blur(input);
    await waitFor(() => expect(phoi.updatePhoiPhieuRowAmounts).toHaveBeenCalledTimes(1));
    expect(phoi.updatePhoiPhieuRowAmounts.mock.calls[0][2]).toMatchObject({ invoiceNumber: 'HD-2026-900', reason: PHOI_INVOICE_EDIT_REASON });
  });

  it('never chips a plain (non-receipt) row', () => {
    renderCell(row({ isReceipt: false }));
    expect(screen.queryByTitle('Chờ đổi hóa đơn')).toBeNull();
  });

  it('drops the chip once the invoice conversion landed (Số HĐ reads normally)', () => {
    renderCell(row({ isReceipt: true, invoiceNumber: 'HD-2026-900' }));
    expect(screen.queryByTitle('Chờ đổi hóa đơn')).toBeNull();
    expect((screen.getByLabelText('Số HĐ — Phí nâng cont') as HTMLInputElement).value).toBe('HD-2026-900');
  });
});
