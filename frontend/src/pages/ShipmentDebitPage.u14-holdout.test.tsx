/**
 * STAGE-8 HOLDOUT (u14-debit-dense) — requirement laws that SURVIVE the grid
 * rebuild (ticket 18/11 Task 2.3), re-pinned against the DebitMergeGrid:
 *
 * AC-2  a lot row with customsNumber and factoryName/factoryAddress all null
 *       renders an identity cell with NO standalone '—' text.
 * AC-4  regression: with all money null the row money cells are EMPTY (no
 *       fabricated 0, no dash in row cells); the totals foot still renders
 *       '—' (empty sums).
 *
 * AC-1/AC-3/AC-5 (the flat board's fixed 220px th widths, pane max/min
 * height, edge-to-edge gutter calc) pinned the RETIRED flat board's CSS and
 * are superseded by the shared grid pane (DebitMergeGrid.css) — the grid's
 * own pane law (max-height, horizontal scroll) is what ships now. AC-6's
 * amber classes moved to the grid stylesheet and ride the sil801-amber pin.
 */
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getBootstrap, listMerge, listSummary } = vi.hoisted(() => ({
  getBootstrap: vi.fn(), listMerge: vi.fn(), listSummary: vi.fn(),
}));
const { authRole } = vi.hoisted(() => ({ authRole: { value: 'CUS' } }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { role: authRole.value } }) }));
vi.mock('../api/tripClient', () => ({ tripClient: { getBootstrap } }));
vi.mock('../api/shipmentDebit', () => ({
  listShipmentDebitSummary: listSummary,
  listDebitMergeBoard: listMerge,
  lockShipmentCost: vi.fn(),
  debitMergeKeys: {
    all: ['accounting-debit-merge'] as const,
    board: (team: boolean) => ['accounting-debit-merge', 'board', team] as const,
  },
}));
vi.mock('../api/shipmentClient', () => ({
  getShipmentDebitDetail: vi.fn().mockResolvedValue({}),
  lockShipmentCost: vi.fn(),
  unlockShipmentCost: vi.fn(),
  adjustShipmentCost: vi.fn(),
  listShipmentCostAdjustments: vi.fn().mockResolvedValue([]),
  listShipmentCostLockHistory: vi.fn().mockResolvedValue([]),
  saveShipmentDebitEdits: vi.fn(),
}));
vi.mock('../api/accountingDebitClient', () => ({
  createSettlementRound: vi.fn(),
  listSettlementRounds: vi.fn().mockResolvedValue({ items: [] }),
  DEBIT_SETTLEMENT_ROUNDS_KEY: ['accounting-debit-settlement-rounds'],
}));
vi.mock('../api/dispatchPlanningClient', () => ({
  mergeLclRevGroup: vi.fn(),
  unmergeLclLot: vi.fn(),
  unmergeLclGroup: vi.fn(),
  updateLclTruck: vi.fn(),
  assignLclCostGroup: vi.fn(),
}));
vi.mock('../hooks/useCatalogQueries', () => ({
  useVehicleSizeClasses: () => ({ data: [], isLoading: false }),
  useTrucksAndDrivers: () => ({ data: { trucks: [], drivers: [] }, isLoading: false }),
}));

import { ToastProvider } from '../components/shared/Toast';
import { ShipmentDebitPage } from './ShipmentDebitPage';
import type { DebitMergeItem } from '../api/shipmentDebit';

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/shipments-debit']} initialIndex={0}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <ShipmentDebitPage />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

const row = (over: Partial<DebitMergeItem>, shipmentId = 101): DebitMergeItem => ({
  shipmentId,
  code: 'SHP-26-0001',
  customerId: 1,
  customerName: 'KH A',
  factoryName: null,
  routeName: null,
  deliveryDate: null,
  billOrBookNumber: 'BL-1',
  creatorName: null,
  creatorCode: null,
  containers: [],
  revenue: { cuoc: null, lachHuyen: null, phuPhi: null, phatSinh: null, tong: null },
  chiHo: { csht: [], lift: [], drop: [], other: [] },
  noInvoice: { gnFee: null, gnPaid: null, psFee: null, psPaid: null, fees: [] },
  control: { tongTc: null, lockStatus: 'OPEN', lockedAt: null },
  ...over,
});

beforeEach(() => {
  authRole.value = 'CUS';
  sessionStorage.clear();
  localStorage.clear();
  getBootstrap.mockReset().mockResolvedValue({ customers: [], trucks: [] });
  listMerge.mockReset().mockResolvedValue({ items: [], total: 0 });
  listSummary.mockReset().mockResolvedValue({ items: [], total: 0, excludedCount: 0, excludedSum: '0' });
});

describe('u14 holdout laws on the rebuilt grid — density & legibility', () => {
  it('AC-2: customs + factory both null — identity cells render NO standalone —', async () => {
    listMerge.mockResolvedValue({
      items: [row({ shipmentId: 301, billOrBookNumber: 'BL-E', code: 'SHP-26-0301', factoryName: null, routeName: null })],
      total: 1,
    });
    const first = renderPage();
    // SIL-1238 — the settlement band repeats the lot label; grid-pinned laws
    // scope to the grid root (findAllByText tolerates the band's copy).
    await screen.findAllByText('BL-E');
    const grid = document.querySelector('[data-component="debit-merge-grid"]') as HTMLElement;
    const identityRow = within(grid).getAllByText('BL-E')[0]!.closest('tr')!;
    // SIL-1413 (id 1813) supersession 2026-11-29: the register's hide rule
    // ("tự ẩn cột nào toàn —") hides an all-empty NAME column instead of
    // rendering empty cells — on this all-null board Nhà máy / Tuyến đường are
    // GONE, the stronger form of "no standalone —". The u14 AC-2 no-dash law
    // itself is NOT superseded: where a name column renders, a null cell is
    // EMPTY, never a bare dash (asserted on the mixed board below).
    for (const key of ['lot', 'customer']) {
      const cell = identityRow.querySelector(`td[data-col="${key}"]`) as HTMLElement;
      expect(cell, key).not.toBeNull();
      expect(within(cell).queryByText('—')).toBeNull();
    }
    expect(identityRow.querySelector('td[data-col="factory"]'), 'factory all-empty → hidden').toBeNull();
    expect(identityRow.querySelector('td[data-col="route"]'), 'route all-empty → hidden').toBeNull();
    first.unmount();

    // Mixed board — one lot carrying the names brings the columns back, and
    // the null factory/route cells stay empty (u14 AC-2 stands).
    listMerge.mockResolvedValue({
      items: [
        row({ shipmentId: 301, billOrBookNumber: 'BL-E', code: 'SHP-26-0301', factoryName: null, routeName: null }),
        row({ shipmentId: 302, billOrBookNumber: 'BL-F', code: 'SHP-26-0302', factoryName: 'NM B', routeName: 'Tuyến B' }),
      ],
      total: 2,
    });
    renderPage();
    await screen.findAllByText('BL-E');
    const mixedGrid = document.querySelector('[data-component="debit-merge-grid"]') as HTMLElement;
    const mixedRow = within(mixedGrid).getAllByText('BL-E')[0]!.closest('tr')!;
    for (const key of ['factory', 'route']) {
      const cell = mixedRow.querySelector(`td[data-col="${key}"]`) as HTMLElement;
      expect(cell, key).not.toBeNull();
      expect(within(cell).queryByText('—')).toBeNull();
    }
  });

  it('AC-4: all money null — row money cells ghost — (no 0; SIL-1081 supersedes the empty face); the foot renders —', async () => {
    listMerge.mockResolvedValue({
      items: [row({ shipmentId: 401, billOrBookNumber: 'BL-N', code: 'SHP-26-0401' })],
      total: 1,
    });
    renderPage();
    await screen.findAllByText('BL-N');
    const grid = document.querySelector('[data-component="debit-merge-grid"]') as HTMLElement;
    const moneyRow = within(grid).getAllByText('BL-N')[0]!.closest('tr')!;
    // SIL-1413 D3 (supersedes the ghost face for all-empty columns): a
    // data-governed money column whose every row is null is AUTO-HIDDEN —
    // the column (th + td) is absent from the board entirely, no '0' and no
    // stranded empty face either.
    for (const col of ['cuoc', 'lachHuyen', 'phuPhi', 'phatSinh', 'gnPaid', 'psPaid', 'gnFee', 'psFee']) {
      expect(moneyRow.querySelector(`td[data-col="${col}"]`), `${col} all-empty → hidden`).toBeNull();
      expect(grid.querySelector(`thead th[data-col="${col}"]`), `${col} th all-empty → hidden`).toBeNull();
    }
    // SIL-1081 still governs the SURVIVING money cells: the computed totals
    // stay pinned to the board (owner KPI columns) and ghost '—' (no 0).
    for (const col of ['tong', 'tongTc']) {
      const cell = moneyRow.querySelector(`td[data-col="${col}"]`) as HTMLElement;
      expect(cell, col).not.toBeNull();
      expect(cell.textContent!.trim(), col).toBe('—');
      expect(cell.textContent).not.toContain('0');
    }
    const footSums = document.querySelectorAll('tfoot td.debit-merge__totals-cell');
    const footValues = [...footSums].map((cell) => cell.textContent).filter((text) => text !== '' && text !== 'Tổng cộng');
    expect(footValues.length).toBeGreaterThan(0);
    for (const value of footValues) expect(value).toBe('—');
  });

  it('AC-6: two rows (one LOCKED) render with their trạng thái labels', async () => {
    listMerge.mockResolvedValue({
      items: [
        row({ shipmentId: 801, billOrBookNumber: 'BL-A' }),
        row({ shipmentId: 802, billOrBookNumber: 'BL-B', control: { tongTc: null, lockStatus: 'LOCKED', lockedAt: '2026-11-18T00:00:00.000Z' } }),
      ],
      total: 2,
    });
    renderPage();
    await screen.findAllByText('BL-A');
    const grid = document.querySelector('[data-component="debit-merge-grid"]') as HTMLElement;
    expect(within(grid).getAllByText('BL-B').length).toBeGreaterThan(0);
    expect(screen.getByText('Đã khóa')).toBeTruthy();
    expect(screen.getByText('Mở')).toBeTruthy();
  });
});
