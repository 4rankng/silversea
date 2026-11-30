import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiLib from '../../lib/api';
import { formatMoney } from '../../lib/format';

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

// SIL-1444 (id 1917) — the summary band and the table close over the SAME
// metric ("số cuối bảng và tổng cuối kỳ phải khớp"), and "dư nợ phải thu" vs
// "tiền thu chưa phân bổ" are two labelled metrics joined by a visible
// reconciliation (phép đối chiếu). QA repro: unallocated 17.453 ₫ receipt —
// band said "cuối kỳ 0 ₫" (debt) while the row said −17.453 ₫.
function row(overrides: Record<string, unknown>) {
  return {
    id: 1,
    timestamp: '2026-11-29T09:00:00.000Z',
    txnType: 'PAYMENT_RECEIVED',
    txnId: 0,
    receiptId: 'QA-PORTAL/000753',
    note: 'Thanh toán thừa — giữ ở trạng thái chưa phân bổ',
    debit: '0',
    credit: '17453',
    balance: '-17453',
    ...overrides,
  };
}

function firstRowBalance(): string {
  const cell = screen.getAllByRole('row').slice(1)[0].querySelector('td[data-label="Số dư"]');
  return cell?.textContent ?? '';
}

describe('PortalStatementPage SIL-1444 balance reconciliation', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
  });

  it('unallocated receipt: band closing equals the table balance, never the debt total', async () => {
    apiMock.get.mockResolvedValue({
      customer: { id: 1, name: 'QA Silversea UI 1128' },
      totalOutstanding: 0,
      unappliedCash: 17453,
      periodSummary: {
        openingBalance: 0,
        closingBalance: -17453,
        periodActivity: -17453,
        debitTotal: 0,
        creditTotal: 17453,
        dateFrom: null,
        dateTo: null,
      },
      ledgerRows: [row({})],
      unpaidTrips: [],
    });
    const { container } = render(<PortalStatementPage />);
    await screen.findAllByText('Thanh toán thừa — giữ ở trạng thái chưa phân bổ');

    const closingBand = container.querySelector(
      '.portal-balance-equation:not(.portal-balance-equation--recon) .portal-balance-equation__result strong',
    );
    expect(closingBand?.textContent).toBe(`${formatMoney(-17453)} ₫`);
    // AC: số cuối bảng và tổng cuối kỳ phải khớp.
    expect(closingBand?.textContent).toBe(firstRowBalance());
    // The old mislabel is gone; the debt metric has its own name now.
    expect(screen.queryByText('Số dư hiện tại')).toBeNull();
    expect(screen.getAllByText('Dư nợ phải thu').length).toBeGreaterThanOrEqual(2);
  });

  it('shows the two labelled metrics and the reconciliation band', async () => {
    apiMock.get.mockResolvedValue({
      customer: { id: 1, name: 'QA Silversea UI 1128' },
      totalOutstanding: 0,
      unappliedCash: 17453,
      periodSummary: {
        openingBalance: 0,
        closingBalance: -17453,
        periodActivity: -17453,
        debitTotal: 0,
        creditTotal: 17453,
        dateFrom: null,
        dateTo: null,
      },
      ledgerRows: [row({})],
      unpaidTrips: [],
    });
    const { container } = render(<PortalStatementPage />);
    await screen.findAllByText('Thanh toán thừa — giữ ở trạng thái chưa phân bổ');

    const reconBand = container.querySelector('.portal-balance-equation--recon');
    expect(reconBand?.getAttribute('aria-label')).toContain('Đối chiếu: dư nợ phải thu');
    expect(screen.getByText('Tiền thu chưa phân bổ')).toBeTruthy();
    // Round 3: the bridge's reconciling item is its own labelled term.
    expect(screen.getByText('Chênh lệch đối chiếu')).toBeTruthy();
    expect(reconBand?.getAttribute('aria-label')).toContain('chênh lệch đối chiếu');
    expect(reconBand?.textContent).toContain(`${formatMoney(0)} ₫`);
    expect(reconBand?.textContent).toContain(`${formatMoney(17453)} ₫`);
  });

  it('after full allocation: unapplied is 0 and closing equals the debt metric', async () => {
    apiMock.get.mockResolvedValue({
      customer: { id: 1, name: 'Long Minh' },
      totalOutstanding: 60,
      unappliedCash: 0,
      periodSummary: {
        openingBalance: 100,
        closingBalance: 60,
        periodActivity: -40,
        debitTotal: 0,
        creditTotal: 40,
        dateFrom: null,
        dateTo: null,
      },
      ledgerRows: [
        row({
          id: 2,
          receiptId: 'LM-PORTAL/000754',
          note: 'Thanh toán chuyến TRP-202611-0088 — Giấy báo nợ #12',
          credit: '40',
          balance: '60',
        }),
      ],
      unpaidTrips: [],
    });
    const { container } = render(<PortalStatementPage />);
    await screen.findAllByText('Thanh toán chuyến TRP-202611-0088 — Giấy báo nợ #12');

    const closingBand = container.querySelector(
      '.portal-balance-equation:not(.portal-balance-equation--recon) .portal-balance-equation__result strong',
    );
    expect(closingBand?.textContent).toBe(`${formatMoney(60)} ₫`);
    expect(closingBand?.textContent).toBe(firstRowBalance());
  });

  it('Long Minh (QA #13177): the bridge carries the 12.775.000 ₫ gap — the equation is arithmetically true', async () => {
    apiMock.get.mockResolvedValue({
      customer: { id: 1, name: 'Long Minh' },
      totalOutstanding: 312265482,
      unappliedCash: 2673000,
      periodSummary: {
        openingBalance: 0,
        closingBalance: 296817482,
        periodActivity: 296817482,
        debitTotal: 335384357,
        creditTotal: 38566875,
        dateFrom: null,
        dateTo: null,
      },
      ledgerRows: [
        row({
          id: 2,
          receiptId: 'LM-PORTAL/000803',
          note: 'Thanh toán chuyến TRP-202610-0002',
          credit: '3566875',
          balance: '296817482',
        }),
      ],
      unpaidTrips: [],
    });
    const { container } = render(<PortalStatementPage />);
    await screen.findAllByText('Thanh toán chuyến TRP-202610-0002');

    const reconBand = container.querySelector('.portal-balance-equation--recon');
    // The reconciling item QA demanded as a labelled term: 312.265.482 −
    // 2.673.000 − 12.775.000 = 296.817.482 (was a false sum before).
    expect(screen.getByText('Chênh lệch đối chiếu')).toBeTruthy();
    expect(reconBand?.textContent).toContain(`${formatMoney(12775000)} ₫`);
    expect(reconBand?.textContent).toContain(`${formatMoney(296817482)} ₫`);
    expect(reconBand?.getAttribute('aria-label')).toBe(
      `Đối chiếu: dư nợ phải thu ${formatMoney(312265482)} đồng trừ tiền thu chưa phân bổ ${formatMoney(2673000)} đồng trừ chênh lệch đối chiếu ${formatMoney(12775000)} đồng bằng số dư cuối kỳ ${formatMoney(296817482)} đồng`,
    );
  });
});
