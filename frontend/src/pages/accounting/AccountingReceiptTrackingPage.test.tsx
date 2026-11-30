// SIL-1465 (CR-012 CR12-04) — the Theo dõi phiếu thu board. Pinned: the 13
// contract columns, the Chờ-đổi-HĐ default filter, the shortName cell with
// the FULL-name tooltip, the Phiếu-thu chip only while Số HĐ is empty, the
// [Đổi sang Hóa đơn] dialog (required Số HĐ, optional date/note, the server's
// V17 409 message surfaced inline) and its post-convert refetch of the board
// + source surfaces, and the Xuất Excel export of the CURRENT filtered rows.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ listReceiptTracking: vi.fn(), convertReceiptTracking: vi.fn() }));
const catalogs = vi.hoisted(() => ({ useCatalogs: vi.fn() }));
const csv = vi.hoisted(() => ({ downloadCSV: vi.fn() }));
vi.mock('../../api/receiptTrackingClient', () => client);
vi.mock('../../hooks/useCatalogs', () => catalogs);
vi.mock('../../lib/csv', () => csv);
vi.mock('../../hooks/usePeriodRange', () => ({ usePeriodRange: () => ({ from: '2026-11-01', to: '2026-11-30' }) }));

import AccountingReceiptTrackingPage, { computeReceiptTotals, statusLabel } from './AccountingReceiptTrackingPage';
import type { ReceiptTrackingRow } from '../../api/receiptTrackingClient';

const choDoiRow: ReceiptTrackingRow = {
  sourceKind: 'OPS', sourceId: 71, spentAt: '2026-11-12',
  customerName: 'CÔNG TY TNHH LONG MINH', customerShortName: 'LONG MINH',
  billBooking: 'BL-SIL1465', containerNo: 'MNBU0006614', feeLabel: 'Phí nâng cont',
  amount: 1250000, receiptNumber: 'PT-01', payerName: 'Ops · Giao nhận',
  invoiceNumber: null, invoiceDate: null, status: 'CHO_DOI', updatedAt: '2026-11-13T00:00:00Z',
};
const daDoiRow: ReceiptTrackingRow = {
  ...choDoiRow, sourceKind: 'EXPENSE', sourceId: 72, receiptNumber: 'PT-02',
  invoiceNumber: 'HD-2026-777', invoiceDate: '2026-11-20', status: 'DA_DOI',
};

function renderBoard(rows: ReceiptTrackingRow[]) {
  client.listReceiptTracking.mockResolvedValue({ rows, grand: { count: rows.length, amount: rows.reduce((sum, row) => sum + row.amount, 0), choDoiCount: rows.filter((row) => row.status === 'CHO_DOI').length, daDoiCount: rows.filter((row) => row.status === 'DA_DOI').length } });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  render(<QueryClientProvider client={queryClient}><AccountingReceiptTrackingPage /></QueryClientProvider>);
  return { queryClient, invalidateSpy };
}

beforeEach(() => {
  Object.values(client).forEach((fn) => fn.mockReset());
  catalogs.useCatalogs.mockReset().mockReturnValue({ data: { customers: [{ id: 3, name: 'CÔNG TY TNHH LONG MINH', shortName: 'LONG MINH' }] } });
  csv.downloadCSV.mockReset();
  client.convertReceiptTracking.mockReset().mockResolvedValue(daDoiRow);
});

/** The FilterBar select triggers: query by visible text (UuiSelectField's
 *  plain/combobox variants differ in role). */
function filterTrigger(text: string): HTMLElement {
  const trigger = [...document.querySelectorAll('button[aria-haspopup="listbox"], [role="combobox"]')]
    .find((node) => node.textContent?.includes(text));
  if (!trigger) throw new Error(`filter trigger "${text}" not found`);
  return trigger as HTMLElement;
}

describe('AccountingReceiptTrackingPage — the 13-column board', () => {
  it('renders the contract headers and defaults the Trạng thái filter to Chờ đổi HĐ', async () => {
    renderBoard([choDoiRow, daDoiRow]);
    await screen.findAllByText('Phí nâng cont');
    const headers = [...document.querySelectorAll('thead th')].map((th) => th.textContent?.trim() ?? '');
    expect(headers).toEqual([
      'STT', 'Ngày chi', 'Khách hàng', 'Số Bill/Booking', 'Số container', 'Loại chi phí',
      'Số tiền', 'Số phiếu thu', 'Người chi / Bộ phận', 'Số hóa đơn', 'Ngày hóa đơn', 'Trạng thái', 'Thao tác',
    ]);
    // The status select opens on Chờ đổi HĐ — the board's working default.
    expect(filterTrigger('Trạng thái:')).toHaveTextContent('Trạng thái: Chờ đổi HĐ');
  });

  it('shows the shortName with the FULL name tooltip, and the Phiếu-thu chip only on empty-Số-HĐ rows', async () => {
    renderBoard([choDoiRow, daDoiRow]);
    await screen.findAllByText('Phí nâng cont');
    // shortName on the grid; the FULL customer name rides the title tooltip.
    for (const cell of screen.getAllByTitle('CÔNG TY TNHH LONG MINH')) {
      expect(cell).toHaveTextContent('LONG MINH');
    }
    // Chờ đổi row: chip + convert action.
    expect(screen.getByTitle('Chờ đổi hóa đơn')).toHaveTextContent('Phiếu thu');
    expect(screen.getByRole('button', { name: 'Đổi sang Hóa đơn' })).toBeInTheDocument();
    // Đã đổi row: the real invoice number reads and no chip/button remains.
    expect(screen.getByText('HD-2026-777')).toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: 'Đổi sang Hóa đơn' })).toHaveLength(1);
  });

  it('converts a row: required Số HĐ, optional date/note, refetches the board after success', async () => {
    const { invalidateSpy } = renderBoard([choDoiRow]);
    fireEvent.click(await screen.findByRole('button', { name: 'Đổi sang Hóa đơn' }));
    const dialog = await screen.findByRole('dialog');
    const submit = within(dialog).getByRole('button', { name: 'Đổi sang Hóa đơn' });
    expect(screen.getByText('Phí nâng cont · 1.250.000 ₫ · Phiếu thu PT-01')).toBeInTheDocument();
    // Số hóa đơn chính thức is required; the button stays dead while empty.
    expect(submit).toBeDisabled();
    fireEvent.change(withinDialog(dialog, 'Số hóa đơn chính thức'), { target: { value: 'HD-2026-777' } });
    fireEvent.change(withinDialog(dialog, 'Ghi chú'), { target: { value: 'Đổi từ PT-01' } });
    fireEvent.click(submit);
    await waitFor(() => expect(client.convertReceiptTracking).toHaveBeenCalledTimes(1));
    expect(client.convertReceiptTracking.mock.calls[0][0]).toEqual({
      sourceKind: 'OPS', sourceId: 71, invoiceNumber: 'HD-2026-777', invoiceDate: null, note: 'Đổi từ PT-01',
    });
    // The convert invalidates the board + the source surfaces (phoi-phieu,
    // ops wallet): the spy sees their prefixes. (Vitest drops the overload's
    // argument type on the spy, so the options read through a named shape.)
    await waitFor(() => expect(invalidateSpy).toHaveBeenCalled());
    type InvalidateOptions = { queryKey?: readonly unknown[] };
    const keys = invalidateSpy.mock.calls
      .map(([options]) => (options ?? {}) as InvalidateOptions)
      .map((options) => options.queryKey?.[0]);
    expect(keys).toEqual(expect.arrayContaining(['receipt-tracking', 'phoi-phieu-rows', 'ops']));
  });

  it('surfaces the server V17 duplicate refusal inline in the dialog', async () => {
    client.convertReceiptTracking.mockRejectedValueOnce(new Error('Số hóa đơn HD-2026-777 đã tồn tại — không thể đổi trùng (V17).'));
    renderBoard([choDoiRow]);
    fireEvent.click(await screen.findByRole('button', { name: 'Đổi sang Hóa đơn' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(withinDialog(dialog, 'Số hóa đơn chính thức'), { target: { value: 'HD-2026-777' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đổi sang Hóa đơn' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Số hóa đơn HD-2026-777 đã tồn tại — không thể đổi trùng (V17).');
    // The dialog stays open so kế toán fixes the number in place.
    expect(client.listReceiptTracking).toHaveBeenCalledTimes(1);
  });

  it('exports the CURRENT filtered rows through the branded Excel writer', async () => {
    renderBoard([choDoiRow, daDoiRow]);
    await screen.findAllByText('Phí nâng cont');
    fireEvent.click(screen.getAllByRole('button', { name: 'Xuất Excel' })[0]);
    await waitFor(() => expect(csv.downloadCSV).toHaveBeenCalledTimes(1));
    const [filename, headers, body, options] = csv.downloadCSV.mock.calls[0];
    expect(filename).toBe('theo-doi-phieu-thu.xlsx');
    expect(headers).toEqual(['STT', 'Ngày chi', 'Khách hàng', 'Số Bill/Booking', 'Số container', 'Loại chi phí', 'Số tiền', 'Số phiếu thu', 'Người chi / Bộ phận', 'Số hóa đơn', 'Ngày hóa đơn', 'Trạng thái']);
    expect(body).toEqual([
      [1, '12/11/2026', 'LONG MINH', 'BL-SIL1465', 'MNBU0006614', 'Phí nâng cont', 1250000, 'PT-01', 'Ops · Giao nhận', '', '', 'Chờ đổi HĐ'],
      [2, '12/11/2026', 'LONG MINH', 'BL-SIL1465', 'MNBU0006614', 'Phí nâng cont', 1250000, 'PT-02', 'Ops · Giao nhận', 'HD-2026-777', '20/11/2026', 'Đã đổi HĐ'],
    ]);
    expect(options).toMatchObject({ title: 'THEO DÕI PHIẾU THU', subtitle: 'Kỳ 01/11/2026 - 30/11/2026' });
  });

  it('keeps the status filter as a query condition and the search on the wire', async () => {
    renderBoard([choDoiRow]);
    await screen.findAllByText('Phí nâng cont');
    expect(client.listReceiptTracking.mock.calls[0][0]).toEqual({ from: '2026-11-01', to: '2026-11-30', status: 'CHO_DOI', customerId: undefined, q: undefined });
    fireEvent.click(filterTrigger('Trạng thái:'));
    fireEvent.click(await screen.findByRole('option', { name: 'Trạng thái: Đã đổi HĐ' }));
    await waitFor(() => expect(client.listReceiptTracking).toHaveBeenCalledTimes(2));
    expect(client.listReceiptTracking.mock.calls[1][0]).toMatchObject({ status: 'DA_DOI' });
  });
});

describe('AccountingReceiptTrackingPage — shared vocabulary', () => {
  it('labels both status buckets and totals the screen rows', () => {
    expect(statusLabel('CHO_DOI')).toBe('Chờ đổi HĐ');
    expect(statusLabel('DA_DOI')).toBe('Đã đổi HĐ');
    expect(computeReceiptTotals([choDoiRow, daDoiRow])).toEqual({ count: 2, amount: 2500000, choDoiCount: 1, daDoiCount: 1 });
    expect(computeReceiptTotals([])).toEqual({ count: 0, amount: 0, choDoiCount: 0, daDoiCount: 0 });
  });
});

/** The dialog labels wrap their inputs; read them through the dialog root. */
function withinDialog(dialog: HTMLElement, label: string): HTMLInputElement {
  return [...dialog.querySelectorAll('label')]
    .find((node) => node.textContent?.includes(label))
    ?.querySelector('input') as HTMLInputElement;
}
