// SIL-1465 — the Phiếu-thu chip in the debit-merge grid's Số-HĐ stack (hd
// mode): a receipt fee still waiting for its invoice carries the amber chip
// beside the '—'; with an invoice number the chip is gone. Harness mirrors
// DebitMergeGrid.test.tsx's mergeRow board.
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DebitMergeGrid } from './DebitMergeGrid';
import type { DebitMergeInvoiceFee, DebitMergeItem } from '@tingting/shared';

const mergeRow = (over: Partial<DebitMergeItem> = {}): DebitMergeItem => ({
  shipmentId: 101,
  code: 'SHP-26-0001',
  customerId: 1,
  customerName: 'KH A',
  factoryName: 'NM A',
  routeName: 'Hải Phòng → Bắc Ninh',
  deliveryDate: '2026-11-18',
  billOrBookNumber: 'BL-1',
  creatorName: null,
  creatorCode: null,
  containers: [{ id: 1, containerNumber: 'BSIU1234567', containerType: "20'DC" }],
  revenue: { cuoc: null, lachHuyen: null, phuPhi: null, phatSinh: null, tong: null },
  chiHo: { csht: [], lift: [], drop: [], other: [] },
  noInvoice: { gnFee: null, gnPaid: null, psFee: null, psPaid: null, fees: [] },
  control: { tongTc: null, lockStatus: 'OPEN', lockedAt: null },
  ...over,
});

function renderGrid(rows: DebitMergeItem[]) {
  return render(
    <DebitMergeGrid
      rows={rows}
      storageKey="debit-merge-receipt-test-cols"
      selection={new Set<number>()}
      onSelectionChange={vi.fn()}
      canLock
      canChooseDebit
      onLockSelected={vi.fn()}
      onChooseDebit={vi.fn()}
    />,
  );
}

/** The wire's isReceipt rides the fee until the shared schema declares it —
 *  the fixture widens the typed fee the same way the grid's cell does. */
const receiptFee = { invoiceNumber: null, amount: '50000', isReceipt: true } as DebitMergeInvoiceFee & { isReceipt?: boolean | null };
const convertedFee = { invoiceNumber: 'HD-2026-100', amount: '50000', isReceipt: true } as DebitMergeInvoiceFee & { isReceipt?: boolean | null };

describe('DebitMergeGrid — the Phiếu-thu chip in the Số-HĐ stack (SIL-1465)', () => {
  it('chips a receipt fee beside the empty Số HĐ', () => {
    renderGrid([mergeRow({ chiHo: { csht: [receiptFee], lift: [], drop: [], other: [] } })]);
    expect(screen.getByTitle('Chờ đổi hóa đơn')).toHaveTextContent('Phiếu thu');
  });

  it('never chips once the invoice number exists', () => {
    renderGrid([mergeRow({ chiHo: { csht: [convertedFee], lift: [], drop: [], other: [] } })]);
    expect(screen.queryByTitle('Chờ đổi hóa đơn')).toBeNull();
    expect(screen.getByText('HD-2026-100')).toBeInTheDocument();
  });
});
