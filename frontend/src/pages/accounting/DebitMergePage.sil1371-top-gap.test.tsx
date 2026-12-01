/**
 * SIL-1371 (UX-01/06, SS29) — the Debit mobile lead-in must not delay bill
 * data: the batch-action band / column presets / column picker are dead UI
 * above the card list (≤767px), so they collapse to nothing and the first
 * bill rises toward the top of the screen (report §UX-01 target: identifier
 * ≤ y=300 @390, filters closed). The page root publishes the selection
 * state (`data-selection`) that gates the batch band — the floating bulk bar
 * carries those actions once lots are picked.
 * UX-06 (11/12px vs "input 16px") is DISPOSITIONED by the owner density
 * ruling ae02d3dd / design-guidelines §5 ("data dense 11px 12px", 16px floor
 * rejected) — no text-size change here; ios-input-zoom.styles.test owns that
 * law.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DebitMergeItem } from '@tingting/shared';
import { businessDateISO } from '../../lib/format';

// Month-rollover law: the page seeds its date window from the CURRENT business
// month (usePeriodRange → calendarMonthRange fallback), so board fixtures must
// book delivery inside that month or the default filter drops every row and
// the mobile list renders "Không có lô nào khớp" (RED every month-1st).
const BOARD_MONTH = businessDateISO().slice(0, 7);

const { listMergeBoard, getBootstrap } = vi.hoisted(() => ({
  listMergeBoard: vi.fn(),
  getBootstrap: vi.fn(),
}));

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { userId: 9, role: 'ACCOUNTANT' } }),
}));

vi.mock('../../api/accountingDebitClient', () => ({
  listSettlementRounds: vi.fn().mockResolvedValue({ items: [] }),
  createSettlementRound: vi.fn(),
  getDebitNoteRoundPreview: vi.fn(),
  DEBIT_SETTLEMENT_ROUNDS_KEY: ['accounting-debit-settlement-rounds'],
}));
vi.mock('../../api/shipmentDebit', () => ({
  listDebitMergeBoard: listMergeBoard,
  debitMergeKeys: {
    all: ['accounting-debit-merge'] as const,
    board: (team: boolean) => ['accounting-debit-merge', 'board', team] as const,
  },
  createDebitNoteBatch: vi.fn(),
  exportDebitNoteFile: vi.fn(),
  lockShipmentCost: vi.fn(),
  unlockShipmentCost: vi.fn(),
  listPendingShipmentCostAdjustRequests: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../api/tripClient', () => ({
  tripClient: { getBootstrap },
}));

import DebitMergePage from './DebitMergePage';
import { ToastProvider } from '../../components/shared/Toast';

const row = (over: Partial<DebitMergeItem> & Pick<DebitMergeItem, 'shipmentId'>): DebitMergeItem => ({
  code: null,
  customerId: 11,
  customerName: 'Long Minh',
  factoryName: null,
  routeName: null,
  deliveryDate: null,
  billOrBookNumber: null,
  creatorName: null,
  creatorCode: null,
  containers: [],
  revenue: { cuoc: null, lachHuyen: null, phuPhi: null, phatSinh: null, tong: null },
  chiHo: { csht: [], lift: [], drop: [], other: [] },
  noInvoice: { gnFee: null, gnPaid: null, psFee: null, psPaid: null, fees: [] },
  control: { tongTc: null, lockStatus: 'OPEN', lockedAt: null },
  ...over,
});

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/accounting/ghep-bo-debit']}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <DebitMergePage />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

/** Phone-band stub (same contract as DebitMergePage.filterbar.test.tsx):
 *  only the (max-width: 767px) query flips. */
function stubPhoneBand(enabled: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: enabled && query === '(max-width: 767px)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  })) as unknown as typeof window.matchMedia;
}

const originalMatchMedia = window.matchMedia;

beforeEach(() => {
  window.matchMedia = originalMatchMedia;
  localStorage.clear();
  vi.clearAllMocks();
  getBootstrap.mockResolvedValue({ customers: [], trucks: [] });
  listMergeBoard.mockResolvedValue({
    items: [
      row({ shipmentId: 1, billOrBookNumber: 'BL-A', deliveryDate: `${BOARD_MONTH}-18`, routeName: 'HCM-DL' }),
      row({ shipmentId: 2, billOrBookNumber: 'BL-B', deliveryDate: `${BOARD_MONTH}-19`, routeName: 'HCM-DL' }),
    ],
    total: 2,
  });
});

describe('DebitMergePage — SIL-1371 top gap (behavior)', () => {
  it('the root publishes data-selection=off with no picks and =on while any card is picked', async () => {
    stubPhoneBand(true);
    renderPage();
    const list = await screen.findByTestId('debit-merge-mobile-list');
    const root = document.querySelector('.debit-merge-page') as HTMLElement;
    expect(root.getAttribute('data-selection')).toBe('off');

    fireEvent.click(await within(list).findByLabelText('Chọn lô BL-A'));
    expect(root.getAttribute('data-selection')).toBe('on');

    fireEvent.click(within(list).getByLabelText('Chọn lô BL-A'));
    expect(root.getAttribute('data-selection')).toBe('off');
  });
});

describe('DebitMergePage — SIL-1371 top gap (styles)', () => {
  const pageCss = readFileSync(resolve(process.cwd(), 'src/pages/accounting/DebitMergePage.css'), 'utf8');

  it('the phone band collapses the ineligible batch band while nothing is picked', () => {
    expect(pageCss).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.debit-merge-page\[data-selection='off'\] \.debit-merge__toolbar-actions\s*\{[^}]*display: none/,
    );
  });

  it('the phone band drops the column presets and the column picker — they only govern the hidden desktop table', () => {
    expect(pageCss).toMatch(
      /\.debit-merge-page \.debit-merge__presets,\s*\.debit-merge-page \[data-component='column-picker'\]\s*\{[^}]*display: none/,
    );
  });
});
