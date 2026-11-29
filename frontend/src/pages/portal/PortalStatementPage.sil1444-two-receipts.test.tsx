import { fireEvent, render, screen } from '@testing-library/react';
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

// SIL-1444 (id 1917) round 2 — QA #12869's EXACT scenario (customer QA
// Silversea UI 1128, Toàn bộ lịch sử): opening 0, TWO unallocated receipts —
// 17.453 ₫ (QA-PORTAL/000753) + 17.863 ₫ (QA-AUD/00862). QA saw "đầu kỳ 0 +
// phát sinh 0 = cuối kỳ 0" beside running balances −17.453 ₫ / −35.316 ₫.
// One closing metric everywhere (the table's final running balance), "Phát
// sinh trong kỳ" counts BOTH receipts with the receivable sign (thực thu →
// negative), the two metrics carry distinct labels and the reconciliation
// band shows all three real numbers.
// The payload mirrors what statement-customer.service returns for this data
// (the BE pins hold that side); the numbers below are QA's own.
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

// Newest-first server order: QA-AUD/00862 (−35.316) above QA-PORTAL/000753 (−17.453).
function qaLedgerRows(): Record<string, unknown>[] {
  return [
    row({
      id: 2,
      timestamp: '2026-11-30T09:00:00.000Z',
      receiptId: 'QA-AUD/00862',
      credit: '17863',
      balance: '-35316',
      note: 'Thanh toán đối soát — giữ ở trạng thái chưa phân bổ',
    }),
    row({}),
  ];
}

function qaSummary(overrides: Record<string, unknown>) {
  return {
    openingBalance: 0,
    closingBalance: -35316,
    periodActivity: -35316,
    debitTotal: 0,
    creditTotal: 35316,
    dateFrom: null,
    dateTo: null,
    ...overrides,
  };
}

function qaPayload(overrides: Record<string, unknown>) {
  return {
    customer: { id: 76, name: 'QA Silversea UI 1128' },
    totalOutstanding: 0,
    unappliedCash: 35316,
    periodSummary: qaSummary({}),
    ledgerRows: qaLedgerRows(),
    unpaidTrips: [],
    ...overrides,
  };
}

// DOM money text → number ('35.316 ₫' → 35316, minus variants unified).
function parseMoney(text: string): number {
  const normalized = text.replace(/−/g, '-').replace(/[^\d.,-]/g, '').replace(/\./g, '').replace(',', '.');
  return Number(normalized);
}

// The displayed running balances, table order (newest-first server order).
function rowBalanceCells(): string[] {
  return screen.getAllByRole('row').slice(1).map((tableRow) => {
    const cell = tableRow.querySelector('td[data-label="Số dư"]');
    return cell?.textContent ?? '';
  });
}

function closingBandValue(container: HTMLElement): string {
  const strong = container.querySelector(
    '.portal-balance-equation:not(.portal-balance-equation--recon) .portal-balance-equation__result strong',
  );
  return strong?.textContent ?? '';
}

interface BandEquation {
  opening: string;
  activity: string;
  closing: string;
  operator: string;
}

function bandEquation(root: Element): BandEquation {
  const strongs = [...root.querySelectorAll('strong')].map((el) => el.textContent ?? '');
  return {
    opening: strongs[0],
    activity: strongs[1],
    closing: strongs[2],
    operator: root.querySelector('.portal-balance-equation__operator')?.textContent ?? '',
  };
}

function equationHolds(equation: BandEquation): boolean {
  const signed = equation.operator === '−' || equation.operator === '-'
    ? -parseMoney(equation.activity)
    : parseMoney(equation.activity);
  return parseMoney(equation.opening) + signed === parseMoney(equation.closing);
}

describe('PortalStatementPage SIL-1444 round 2 — QA two receipts (17.453 ₫ + 17.863 ₫)', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
  });

  it('a — one closing metric: the band equals the table\'s final running balance (−35.316), never the 0 debt', async () => {
    apiMock.get.mockResolvedValue(qaPayload({}));
    const { container } = render(<PortalStatementPage />);
    await screen.findAllByText('Thanh toán đối soát — giữ ở trạng thái chưa phân bổ');

    // Exactly the two QA running balances on the page — no third number.
    expect(rowBalanceCells()).toEqual([`${formatMoney(-35316)} ₫`, `${formatMoney(-17453)} ₫`]);
    // The closing metric is the table's final running balance…
    expect(closingBandValue(container)).toBe(`${formatMoney(-35316)} ₫`);
    expect(closingBandValue(container)).toBe(rowBalanceCells()[0]);
    // …and the debt headline is a different, correctly labelled metric.
    const headline = container.querySelector('.portal-page__headline-stat');
    expect(headline?.textContent).toContain('Dư nợ phải thu');
    expect(headline?.textContent).toContain(`${formatMoney(0)} ₫`);
    expect(screen.queryByText('Số dư hiện tại')).toBeNull();
  });

  it('b — "Phát sinh trong kỳ" counts BOTH receipts (35.316, credit-is-negative) and the band equation reconciles', async () => {
    apiMock.get.mockResolvedValue(qaPayload({}));
    const { container } = render(<PortalStatementPage />);
    await screen.findAllByText('Thanh toán đối soát — giữ ở trạng thái chưa phân bổ');

    const band = container.querySelector('.portal-balance-equation:not(.portal-balance-equation--recon)');
    expect(band).toBeTruthy();
    const equation = bandEquation(band!);
    // 0 − 35.316 = −35.316: both receipts counted, not 0, not 17.453 alone.
    expect(parseMoney(equation.opening)).toBe(0);
    expect(parseMoney(equation.activity)).toBe(17453 + 17863);
    expect(parseMoney(equation.closing)).toBe(-35316);
    expect(equation.operator).toBe('−');
    expect(equationHolds(equation)).toBe(true);
    // aria reads the equation itself.
    expect(band?.getAttribute('aria-label')).toBe(
      `Số dư đầu kỳ ${formatMoney(0)} đồng, trừ ${formatMoney(35316)} đồng, bằng số dư cuối kỳ ${formatMoney(-35316)} đồng`,
    );
  });

  it('a — monthly mode: closing band equals the table\'s final running balance too', async () => {
    apiMock.get.mockImplementation((url: string) => Promise.resolve(
      url.includes('dateFrom=2026-11-01')
        ? qaPayload({ periodSummary: qaSummary({ dateFrom: '2026-11-01', dateTo: '2026-11-30' }) })
        : qaPayload({}),
    ));
    const { container } = render(<PortalStatementPage />);
    await screen.findAllByText('Thanh toán đối soát — giữ ở trạng thái chưa phân bổ');

    const { getByLabelText, getByRole } = screen;
    fireEvent.change(getByLabelText('Từ ngày'), { target: { value: '01/11/2026' } });
    fireEvent.change(getByLabelText('Đến ngày'), { target: { value: '30/11/2026' } });
    fireEvent.click(getByRole('button', { name: 'Áp dụng kỳ' }));

    await screen.findByText('Kỳ đã áp dụng: Từ 01/11/2026 đến 30/11/2026');
    expect(apiMock.get).toHaveBeenCalledWith('/portal/statement?dateFrom=2026-11-01&dateTo=2026-11-30');
    expect(closingBandValue(container)).toBe(`${formatMoney(-35316)} ₫`);
    expect(closingBandValue(container)).toBe(rowBalanceCells()[0]);
    const band = container.querySelector('.portal-balance-equation:not(.portal-balance-equation--recon)');
    expect(equationHolds(bandEquation(band!))).toBe(true);
  });

  it('c — distinct labels + reconciliation band with all three numbers; aria reads the equation', async () => {
    apiMock.get.mockResolvedValue(qaPayload({}));
    const { container } = render(<PortalStatementPage />);
    await screen.findAllByText('Thanh toán đối soát — giữ ở trạng thái chưa phân bổ');

    // The two metrics carry distinct labels.
    expect(screen.getAllByText('Dư nợ phải thu').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('Tiền thu chưa phân bổ').length).toBeGreaterThanOrEqual(1);

    const recon = container.querySelector('.portal-balance-equation--recon');
    expect(recon).toBeTruthy();
    const equation = bandEquation(recon!);
    // All three real measurements: 0 − 35.316 = −35.316.
    expect(parseMoney(equation.opening)).toBe(0);
    expect(parseMoney(equation.activity)).toBe(35316);
    expect(parseMoney(equation.closing)).toBe(-35316);
    expect(equationHolds(equation)).toBe(true);
    expect(recon?.getAttribute('aria-label')).toBe(
      `Đối chiếu: dư nợ phải thu ${formatMoney(0)} đồng trừ tiền thu chưa phân bổ ${formatMoney(35316)} đồng bằng số dư cuối kỳ ${formatMoney(-35316)} đồng`,
    );
  });

  it('f — before/after ALLOCATION: the receipt moves between the labelled metrics, equation holds both times', async () => {
    // BEFORE (QA state): both receipts unallocated.
    apiMock.get.mockResolvedValue(qaPayload({}));
    const before = render(<PortalStatementPage />);
    await screen.findAllByText('Thanh toán đối soát — giữ ở trạng thái chưa phân bổ');
    const beforeRecon = bandEquation(before.container.querySelector('.portal-balance-equation--recon')!);
    expect(parseMoney(beforeRecon.activity)).toBe(35316); // tiền thu chưa phân bổ
    expect(equationHolds(beforeRecon)).toBe(true);
    expect(closingBandValue(before.container)).toBe(rowBalanceCells()[0]);
    before.unmount();

    // AFTER: a 50.000 ₫ bill lands and QA-AUD/00862 (17.863 ₫) is allocated
    // to it; QA-PORTAL/000753 stays unallocated.
    apiMock.get.mockResolvedValue(qaPayload({
      totalOutstanding: 50000 - 17863,
      unappliedCash: 35316 - 17863,
      periodSummary: qaSummary({ closingBalance: 14684, periodActivity: 14684, debitTotal: 50000 }),
      ledgerRows: [
        row({
          id: 2,
          timestamp: '2026-11-30T09:00:00.000Z',
          receiptId: 'QA-AUD/00862',
          credit: '17863',
          balance: '14684',
          note: 'Thanh toán đối soát — đã phân bổ Giấy báo nợ #12',
        }),
        row({ balance: '32547' }),
        row({
          id: 3,
          timestamp: '2026-11-27T09:00:00.000Z',
          txnType: 'TRIP_REVENUE',
          receiptId: null,
          credit: '0',
          debit: '50000',
          balance: '50000',
          note: 'Giấy báo nợ #12',
        }),
      ],
    }));
    const after = render(<PortalStatementPage />);
    await screen.findAllByText('Giấy báo nợ #12');

    const afterRecon = bandEquation(after.container.querySelector('.portal-balance-equation--recon')!);
    // The allocated receipt LEFT "Tiền thu chưa phân bổ" (35.316 → 17.453)
    // and covers the debt instead (50.000 → 32.137).
    expect(parseMoney(afterRecon.activity)).toBe(17453);
    expect(parseMoney(afterRecon.opening)).toBe(50000 - 17863);
    expect(parseMoney(afterRecon.closing)).toBe(14684);
    expect(equationHolds(afterRecon)).toBe(true);
    expect(closingBandValue(after.container)).toBe(rowBalanceCells()[0]);
    expect(closingBandValue(after.container)).toBe(`${formatMoney(14684)} ₫`);
  });

  it('g — web closing derives from the period summary (one computation), not from debt − unapplied', async () => {
    // Snapshot drifted (unapplied claims 40.000 while the rows sum to −35.316):
    // the closing stays the row-sum metric; the recon band shows the drift.
    apiMock.get.mockResolvedValue(qaPayload({ unappliedCash: 40000 }));
    const { container } = render(<PortalStatementPage />);
    await screen.findAllByText('Thanh toán đối soát — giữ ở trạng thái chưa phân bổ');
    expect(closingBandValue(container)).toBe(`${formatMoney(-35316)} ₫`);
    expect(closingBandValue(container)).toBe(rowBalanceCells()[0]);
  });

  it('g — absent period summary: the web falls back to the statement row metric, the same law as the exports', async () => {
    const payload = qaPayload({});
    delete (payload as Record<string, unknown>).periodSummary;
    apiMock.get.mockResolvedValue(payload);
    const { container } = render(<PortalStatementPage />);
    await screen.findAllByText('Thanh toán đối soát — giữ ở trạng thái chưa phân bổ');

    // fallback = the table's own final running balance (−35.316) — the debt
    // snapshot never enters the period band (PortalPages round-1 pin).
    expect(closingBandValue(container)).toBe(`${formatMoney(-35316)} ₫`);
    expect(closingBandValue(container)).toBe(rowBalanceCells()[0]);
    const band = container.querySelector('.portal-balance-equation:not(.portal-balance-equation--recon)');
    expect(equationHolds(bandEquation(band!))).toBe(true);
  });
});
