/**
 * SIL-1369 (UX-07, SS29) — the floating bulk bar must not own card controls:
 * while lots are picked the page reserves the bar's exact band at the end of
 * the scroll (`.debit-merge-page--bulkbar-clearance`) so the last card's
 * 'Phí chi tiết' button scrolls fully clear of the panel at 320/390px, and
 * clearing the selection drops the reserve (no permanent dead space).
 * Behavior pins the selection-driven class and the measured-height wiring;
 * style pins hold the reserve arithmetic (offset + MEASURED bar height +
 * clearance + safe-area) and the deterministic bar face fragments.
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
 *  only the (max-width: 767px) query flips, so the grid's own band queries
 *  stay untouched. */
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
      row({ shipmentId: 2, billOrBookNumber: 'BL-B', deliveryDate: `${BOARD_MONTH}-19`, routeName: 'HCM-DL', containers: [{ id: 1, containerNumber: 'TWCU8170772', containerType: null }] }),
    ],
    total: 2,
  });
});

describe('DebitMergePage — SIL-1369 bulk bar clearance (behavior)', () => {
  it('phone band: selecting a card reserves the bar band on the page root; clearing the selection removes it', async () => {
    stubPhoneBand(true);
    renderPage();
    const list = await screen.findByTestId('debit-merge-mobile-list');
    const root = document.querySelector('.debit-merge-page') as HTMLElement;
    expect(root.className).not.toContain('debit-merge-page--bulkbar-clearance');

    fireEvent.click(await within(list).findByLabelText('Chọn lô BL-A'));
    expect(root.className).toContain('debit-merge-page--bulkbar-clearance');
    expect(screen.getByTestId('debit-merge-bulkbar')).toBeTruthy();

    fireEvent.click(within(list).getByLabelText('Chọn lô BL-A'));
    expect(root.className).not.toContain('debit-merge-page--bulkbar-clearance');
    expect(screen.queryByTestId('debit-merge-bulkbar')).toBeNull();
  });

  it('the reserve stays while ANY selection survives — unchecking one of two keeps the band', async () => {
    stubPhoneBand(true);
    renderPage();
    const list = await screen.findByTestId('debit-merge-mobile-list');
    const root = document.querySelector('.debit-merge-page') as HTMLElement;

    fireEvent.click(await within(list).findByLabelText('Chọn lô BL-A'));
    fireEvent.click(within(list).getByLabelText('Chọn lô BL-B'));
    fireEvent.click(within(list).getByLabelText('Chọn lô BL-A'));
    expect(root.className).toContain('debit-merge-page--bulkbar-clearance');
  });

  it('the reserve follows the bar MEASURED height (the QA 197px face) and drops with the selection', async () => {
    stubPhoneBand(true);
    renderPage();
    const list = await screen.findByTestId('debit-merge-mobile-list');
    const root = document.querySelector('.debit-merge-page') as HTMLElement;
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.classList.contains('debit-merge__bulkbar') ? 197 : 0;
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: height, width: 0, height, toJSON: () => ({}) } as DOMRect;
    });

    try {
      fireEvent.click(await within(list).findByLabelText('Chọn lô BL-A'));
      expect(root.style.getPropertyValue('--debit-merge-bulkbar-h')).toBe('197px');

      fireEvent.click(within(list).getByLabelText('Chọn lô BL-A'));
      expect(root.style.getPropertyValue('--debit-merge-bulkbar-h')).toBe('');
    } finally {
      rectSpy.mockRestore();
    }
  });
});

describe('DebitMergePage — SIL-1369 bulk bar clearance (styles)', () => {
  const pageCss = readFileSync(resolve(process.cwd(), 'src/pages/accounting/DebitMergePage.css'), 'utf8');
  const gridCss = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.css'), 'utf8');

  it('the phone band reserves the bar band from the shared reserve token', () => {
    expect(pageCss).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.debit-merge-page--bulkbar-clearance\s*\{[^}]*padding-bottom:\s*var\(--debit-merge-bulkbar-reserve\)/,
    );
  });

  it('the reserve token is offset + the MEASURED bar height + clearance with the safe-area — no hardcoded face height', () => {
    expect(pageCss).toMatch(/--debit-merge-bulkbar-reserve:\s*calc\(16px \+ var\(--debit-merge-bulkbar-h, 82px\) \+ 8px \+ env\(safe-area-inset-bottom/);
    // The 82px/124px face-height assumption lost the QA retest (197px / 4
    // rows at 390px, covered button unreachable) — no hardcoded height may
    // come back.
    expect(pageCss).not.toMatch(/max-width: 379px\)[\s\S]*?--debit-merge-bulkbar-reserve/);
  });

  it('the mobile bar face stays deterministic — count on its own line, action labels unsplit', () => {
    expect(gridCss).toMatch(
      /@media \(max-width: 767px\)[\s\S]*?\.debit-merge__bulkbar \.debit-merge__picked-count\s*\{[^}]*flex: 1 0 100%/,
    );
    expect(gridCss).toMatch(/\.debit-merge__bulkbar \.debit-merge__action\s*\{[^}]*white-space: nowrap/);
  });
});
