// SIL-1443 (id 1916) round 2 — the /customers/76 display path (the
// accountant's ledger table on /customers/:id and /debt/:id) and every
// sibling consumer of the same receipt-code display must print the
// accountant-typed code VERBATIM: leading zeros and '/' survive, no padding,
// no seq concat, no digit normalization — and never a trailing zero
// (QA #12865 observation: 'QA-PORTAL/0007530' instead of 'QA-PORTAL/000753').
import type { ReactElement } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TxnType } from '@tingting/shared';
import { ReceivableLedgerRow, ReceivableLedgerCard } from './receivable-ledger';
import { LedgerRow, PayableLedgerCard, ExpenseLedgerRow } from './ledger-rows';
import { LinkedSupplierPayableRow, LinkedSupplierPayableCard } from './linked-supplier-payable';

const UNALLOCATED_CODE = 'QA-PORTAL/000753';
const ALLOCATED_CODE = 'LM-PORTAL/000754';

const unallocatedRow = {
  id: 390,
  timestamp: '2026-11-29T14:34:33.193Z',
  txnType: TxnType.PAYMENT_RECEIVED,
  txnId: 0,
  receiptId: UNALLOCATED_CODE,
  entityType: 'CUSTOMER',
  entityId: 76,
  debit: '0',
  credit: '17453',
  balance: '-17453',
  note: 'Thanh toán thừa — giữ ở trạng thái chưa phân bổ',
  createdAt: '2026-11-29T14:34:33.193Z',
};

const allocatedRow = {
  id: 402,
  timestamp: '2026-11-29T14:40:00.000Z',
  txnType: TxnType.PAYMENT_RECEIVED,
  txnId: 88,
  tripId: 88,
  tripCode: 'TRP-202611-0088',
  receiptId: ALLOCATED_CODE,
  entityType: 'CUSTOMER',
  entityId: 2,
  debit: '0',
  credit: '17454',
  balance: '-17454',
  note: 'Thanh toán chuyến TRP-202611-0088 — Giấy báo nợ #12',
  createdAt: '2026-11-29T14:40:00.000Z',
};

/** Every surface must show the typed code byte-for-byte and never the
 *  trailing-zero form QA observed. */
function expectVerbatim(container: HTMLElement, code: string): void {
  expect(screen.getByText(code)).toBeTruthy();
  expect(container.textContent).toContain(code);
  expect(container.textContent).not.toContain(`${code}0`);
}

function renderInRow(node: ReactElement) {
  return render(<table><tbody>{node}</tbody></table>);
}

describe('/customers/76 ledger table (ReceivableLedgerRow — desktop 1440 + print share this DOM)', () => {
  it('unallocated receipt: code verbatim in the reference cell, no trailing zero', () => {
    const { container } = renderInRow(<ReceivableLedgerRow row={unallocatedRow as never} />);
    expectVerbatim(container, UNALLOCATED_CODE);
  });

  it('allocated receipt: code verbatim under the trip reference, no trailing zero', () => {
    const { container } = renderInRow(<ReceivableLedgerRow row={allocatedRow as never} />);
    expectVerbatim(container, ALLOCATED_CODE);
    expect(screen.getByText('TRP-202611-0088')).toBeTruthy();
  });
});

describe('/customers/76 ledger mobile 390 (ReceivableLedgerCard)', () => {
  it('both receipt kinds render the code verbatim, no trailing zero', () => {
    const first = render(<ul><ReceivableLedgerCard row={unallocatedRow as never} /></ul>);
    expectVerbatim(first.container, UNALLOCATED_CODE);
    first.unmount();
    const second = render(<ul><ReceivableLedgerCard row={allocatedRow as never} /></ul>);
    expectVerbatim(second.container, ALLOCATED_CODE);
  });
});

describe('sibling consumers of the same display path print receipt codes verbatim', () => {
  it('LedgerRow + PayableLedgerCard (payables ledger)', () => {
    const row = renderInRow(<LedgerRow row={unallocatedRow as never} />);
    expectVerbatim(row.container, UNALLOCATED_CODE);
    row.unmount();
    const card = render(<ul><PayableLedgerCard row={unallocatedRow as never} /></ul>);
    expectVerbatim(card.container, UNALLOCATED_CODE);
  });

  it('ExpenseLedgerRow reference cell keeps the receipt code byte-for-byte', () => {
    const { container } = renderInRow(
      <ExpenseLedgerRow row={{ ...unallocatedRow, txnType: TxnType.VENDOR_EXPENSE, expenseDetails: null } as never} />,
    );
    expectVerbatim(container, UNALLOCATED_CODE);
  });

  it('LinkedSupplierPayableRow + Card (AP ledger) print the code verbatim', () => {
    const row = renderInRow(<LinkedSupplierPayableRow row={unallocatedRow as never} />);
    expectVerbatim(row.container, UNALLOCATED_CODE);
    row.unmount();
    const card = render(<ul><LinkedSupplierPayableCard row={unallocatedRow as never} /></ul>);
    expectVerbatim(card.container, UNALLOCATED_CODE);
  });
});
