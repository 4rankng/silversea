// SIL-1465 — the drawer's '[ ] Phiếu thu' checkbox beside 'Có hóa đơn':
// checking it lifts the invoice-number required rule (the pair reads the
// optional số phiếu thu), and the entries batch ships isReceipt +
// receiptNumber on the wire — with the field empty, invoiceNumber null.
// Unchecked rows keep the plain invoice law. Harness mirrors
// ExpenseCreateDrawer.test.tsx.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { ExpenseAccountingCreate } from '@tingting/shared';
const createBatch = vi.hoisted(() => vi.fn());
const confirmEntries = vi.hoisted(() => vi.fn());
const tienDuong = vi.hoisted(() => vi.fn());
const chiHo = vi.hoisted(() => vi.fn());
vi.mock('../../api/expenseAccountingClient', () => ({ expenseAccountingClient: { createBatch, confirm: confirmEntries } }));
vi.mock('../../api/phoiPhieuClient', () => ({ getPhoiPhieuTienDuong: tienDuong, getPhoiPhieuChiHo: chiHo }));
vi.mock('../../components/UI', () => ({ Drawer: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => <section>{children}{footer}</section> }));
import { ExpenseCreateDrawer } from './ExpenseCreateDrawer';

const work = { tripId: 10, shipmentId: 42, shipmentCode: 'BL7', containerNumber: 'CONT7' };
const lotWork = { ...work, tripId: null };
const catalog = { staff: [{ id: 16, name: 'Driver' }], accounts: [], accountants: [], opsUsers: [{ id: 15, name: 'Assigned OPS' }], advances: [], suppliers: [{ id: 3, name: 'Nhà xe A' }], carriers: [], expenseTypes: [] };
const renderDrawer = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>{ui}</QueryClientProvider>);
/** Typed view over the mocked request body — the mock's arguments are `any`. */
function sentItems(call: number): Array<ExpenseAccountingCreate & { isReceipt?: boolean; receiptNumber?: string | null }> {
  const request = createBatch.mock.calls[call][0] as { items: Array<ExpenseAccountingCreate & { isReceipt?: boolean; receiptNumber?: string | null }> };
  return request.items;
}
async function fillRow(row: number, amount: string, charge = '0') {
  fireEvent.click(screen.getAllByRole('combobox', { name: /Loại chi phí lái xe/ })[row]);
  fireEvent.click((await screen.findAllByRole('option', { name: /^(?!Chọn)/ }))[0]);
  fireEvent.change(screen.getAllByLabelText(/Thực chi/)[row], { target: { value: amount } });
  fireEvent.change(screen.getAllByLabelText(/Thực thu/)[row], { target: { value: charge } });
}

beforeEach(() => {
  createBatch.mockReset().mockResolvedValue({ items: [] });
  confirmEntries.mockReset().mockResolvedValue([]);
  tienDuong.mockReset().mockResolvedValue({ tripId: 10, tripCode: null, rows: [], totals: { total: 0, confirmed: 0 } });
  chiHo.mockReset().mockResolvedValue({ tripId: 10, tripCode: null, shipmentId: 42, ngayLayPhoi: null, trangThaiLay: null, rows: [], totals: { thu: 0, tra: 0 } });
});

describe('ExpenseCreateDrawer — the Phiếu thu flag (SIL-1465)', () => {
  it('checked: the required invoice rule lifts, the row saves with the field EMPTY and ships isReceipt', async () => {
    renderDrawer(<ExpenseCreateDrawer work={lotWork} catalog={catalog} onClose={vi.fn()} />);
    fireEvent.click(screen.getByLabelText('Có hóa đơn'));
    fireEvent.click(screen.getByLabelText('Phiếu thu'));
    // The pair renames to the optional receipt number — no required hint.
    expect(screen.getByLabelText('Số phiếu thu (tùy chọn)')).toBeInTheDocument();
    expect(screen.queryByText('Bắt buộc với khoản có hóa đơn')).not.toBeInTheDocument();
    await fillRow(0, '9000');
    fireEvent.click(screen.getByRole('button', { name: /Lưu 1 khoản chi/ }));
    await waitFor(() => expect(createBatch).toHaveBeenCalledTimes(1));
    expect(sentItems(0)[0]).toMatchObject({ isReceipt: true, receiptNumber: null, invoiceNumber: null });
  });

  it('checked with a typed number: the number rides receiptNumber', async () => {
    renderDrawer(<ExpenseCreateDrawer work={lotWork} catalog={catalog} onClose={vi.fn()} />);
    fireEvent.click(screen.getByLabelText('Có hóa đơn'));
    fireEvent.click(screen.getByLabelText('Phiếu thu'));
    fireEvent.change(screen.getByLabelText('Số phiếu thu (tùy chọn)'), { target: { value: 'PT-2026-077' } });
    await fillRow(0, '9000');
    fireEvent.click(screen.getByRole('button', { name: /Lưu 1 khoản chi/ }));
    await waitFor(() => expect(createBatch).toHaveBeenCalledTimes(1));
    expect(sentItems(0)[0]).toMatchObject({ isReceipt: true, receiptNumber: 'PT-2026-077', invoiceNumber: null });
  });

  it('unchecked (with Có hóa đơn on): the old required law holds and the payload ships isReceipt false', async () => {
    renderDrawer(<ExpenseCreateDrawer work={lotWork} catalog={catalog} onClose={vi.fn()} />);
    fireEvent.click(screen.getByLabelText('Có hóa đơn'));
    fireEvent.click(screen.getByLabelText('Phiếu thu'));
    fireEvent.click(screen.getByLabelText('Phiếu thu'));
    expect(screen.getByLabelText('Số hóa đơn')).toBeInTheDocument();
    await fillRow(0, '9000');
    fireEvent.click(screen.getByRole('button', { name: /Lưu 1 khoản chi/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Dòng 1: Bật "Có hóa đơn" thì bắt buộc nhập số hóa đơn.');
    expect(createBatch).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Số hóa đơn'), { target: { value: 'HD-2026-09' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu 1 khoản chi/ }));
    await waitFor(() => expect(createBatch).toHaveBeenCalledTimes(1));
    expect(sentItems(0)[0]).toMatchObject({ isReceipt: false, receiptNumber: null, invoiceNumber: 'HD-2026-09' });
  });

  it('keeps the plain invoice row untouched when the receipt flag was never touched', async () => {
    renderDrawer(<ExpenseCreateDrawer work={lotWork} catalog={catalog} onClose={vi.fn()} />);
    expect(screen.getByLabelText('Phiếu thu')).not.toBeChecked();
    await fillRow(0, '1000');
    fireEvent.click(screen.getByRole('button', { name: /Lưu 1 khoản chi/ }));
    await waitFor(() => expect(createBatch).toHaveBeenCalledTimes(1));
    expect(sentItems(0)[0]).toMatchObject({ isReceipt: false, receiptNumber: null, invoiceNumber: null });
  });
});
