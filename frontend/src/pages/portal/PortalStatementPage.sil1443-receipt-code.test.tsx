import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiLib from '../../lib/api';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), getBlob: vi.fn() },
}));

vi.mock('../../lib/api', async (importOriginal) => {
  const original = await importOriginal<typeof ApiLib>();
  return { ...original, api: apiMock };
});

vi.mock('./CustomerPortalScope', () => ({
  useCustomerPortalScope: () => ({ selectedCustomerId: null, ready: true }),
  withCustomerScope: (path: string) => path,
}));

import PortalStatementPage from './PortalStatementPage';

// SIL-1443 (id 1916) — the receipt code the accountant typed must show
// VERBATIM (leading zeros, '/') on every payment line of the customer
// statement — unallocated receipts and fully-allocated receipts alike
// (Folio SilverSea §6.2 chứng từ). Non-payment rows keep their own
// reference and never grow a code line.
const ledgerRows = [
  {
    id: 3,
    timestamp: '2026-11-29T10:00:00.000Z',
    txnType: 'PAYMENT_RECEIVED',
    txnId: 88,
    receiptId: 'LM-PORTAL/000754',
    note: 'Thanh toán chuyến TRP-202611-0088 — Giấy báo nợ #12',
    debit: '0',
    credit: '17454',
    balance: '-34907',
  },
  {
    id: 2,
    timestamp: '2026-11-29T09:00:00.000Z',
    txnType: 'PAYMENT_RECEIVED',
    txnId: 0,
    receiptId: 'QA-PORTAL/000753',
    note: 'Thanh toán thừa — giữ ở trạng thái chưa phân bổ',
    debit: '0',
    credit: '17453',
    balance: '-17453',
  },
  {
    id: 1,
    timestamp: '2026-11-28T10:00:00.000Z',
    txnType: 'ADJUSTMENT',
    txnId: 9,
    receiptId: 'GBN-ADJ:9',
    note: 'Điều chỉnh Giấy báo nợ #9',
    debit: '0',
    credit: '1000',
    balance: '-1000',
  },
];

function noteCellContaining(text: string): HTMLElement {
  const row = screen.getAllByRole('row').slice(1).find((r) => r.textContent?.includes(text));
  expect(row, `row carrying "${text}"`).toBeTruthy();
  return row!.querySelector('td[data-label="Nội dung"]')!;
}

describe('PortalStatementPage SIL-1443 receipt code on payment lines', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.get.mockResolvedValue({
      customer: { id: 1, name: 'QA Silversea UI 1128' },
      totalOutstanding: 0,
      ledgerRows,
      unpaidTrips: [],
    });
  });

  it('shows the unallocated receipt code verbatim (leading zeros + slash) in Nội dung', async () => {
    render(<PortalStatementPage />);
    await screen.findAllByText('Thanh toán thừa — giữ ở trạng thái chưa phân bổ');
    const cell = noteCellContaining('Thanh toán thừa');
    expect(within(cell).getByText('QA-PORTAL/000753')).toBeTruthy();
  });

  it('shows the allocated receipt code verbatim on its payment line too', async () => {
    render(<PortalStatementPage />);
    await screen.findAllByText('Thanh toán chuyến TRP-202611-0088 — Giấy báo nợ #12');
    const cell = noteCellContaining('Thanh toán chuyến TRP-202611-0088');
    expect(within(cell).getByText('LM-PORTAL/000754')).toBeTruthy();
  });

  it('non-payment rows keep their own reference and grow no code line', async () => {
    render(<PortalStatementPage />);
    await screen.findAllByText('Điều chỉnh Giấy báo nợ #9');
    const cell = noteCellContaining('Điều chỉnh Giấy báo nợ #9');
    expect(within(cell).queryByText('GBN-ADJ:9')).toBeNull();
    expect(screen.queryByText('GBN-ADJ:9')).toBeNull();
  });

  it('the code is its own DOM line (print = same DOM) and never grows a trailing zero', async () => {
    render(<PortalStatementPage />);
    await screen.findAllByText('Thanh toán thừa — giữ ở trạng thái chưa phân bổ');
    // Browser print renders this same DOM, so one dedicated node per payment
    // line is what the printed page shows too.
    const codeLines = Array.from(document.querySelectorAll('.portal-table__receipt'));
    const texts = codeLines.map((node) => node.textContent);
    expect(texts).toContain('QA-PORTAL/000753');
    expect(texts).toContain('LM-PORTAL/000754');
    for (const node of codeLines) {
      // Byte-for-byte the typed code: any padding/concat/normalize is a fail.
      expect(node.textContent === 'QA-PORTAL/000753' || node.textContent === 'LM-PORTAL/000754').toBe(true);
      // Scoped to the Nội dung cell — a neighbouring money cell legitimately
      // shows "0 ₫" and only a DOM text dump would glue it to the code.
      const cell = node.closest('td');
      expect(cell?.textContent ?? '').not.toContain(`${node.textContent}0`);
    }
  });
});
