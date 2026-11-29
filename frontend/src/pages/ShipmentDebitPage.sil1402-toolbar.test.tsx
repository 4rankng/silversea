/**
 * SIL-1402 (DEB-03) — cross-role toolbar parity on /shipments-debit.
 *
 * The role model (backend routes + the grid's action gates):
 *  - Khóa lô:  ADMIN | ACCOUNTANT | CUS          (POST cost-lock channel);
 *  - Chọn Debit: ADMIN | MANAGER | ACCOUNTANT | CUS (SETTLEMENT_ROUND_ROLES
 *    + the SIL-970 accounting bridge opens exactly the settlement POST);
 *  - Mở khóa lô: the unlock trio — CUS sees the read-only [Đã khóa] face
 *    (24/11 ruling item 11);
 *  - Xuất Debit Note: the preview-first chain (SIL-866) needs the đợt
 *    preview reads, which are OFFICE-only routes; the issue endpoint
 *    additionally names CUS, but the debit-note chain is deliberately NOT
 *    part of the CUS surface (SIL-970, backend authz-grants). So the button
 *    rides this surface for ADMIN + ACCOUNTANT only, and CUS keeps exactly
 *    the action set its role model grants — every granted action VISIBLE
 *    (even disabled) with the grid's complete disabled-reason tooltips.
 *
 * Pinned here: CUS never gains a dead-end Export step; the office roles on
 * this surface DO get the export step their role model grants (parity with
 * /accounting/ghep-bo-debit); the disabled reasons are the shared grid's.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getBootstrap, listMerge, listSummary } = vi.hoisted(() => ({
  getBootstrap: vi.fn(),
  listMerge: vi.fn(),
  listSummary: vi.fn(),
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

const row = (over: Partial<DebitMergeItem> = {}, shipmentId = 101): DebitMergeItem => ({
  shipmentId,
  code: `SHP-26-0${shipmentId}`,
  customerId: 1,
  customerName: 'KH A',
  factoryName: null,
  routeName: null,
  deliveryDate: null,
  billOrBookNumber: `BL-${shipmentId}`,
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

describe('SIL-1402 — cross-role toolbar parity on /shipments-debit', () => {
  it('CUS sees exactly its granted actions (Khóa lô + Chọn Debit), never an Export step', async () => {
    listMerge.mockResolvedValue({ items: [row()], total: 1 });
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Chọn lô BL-101' }));

    // Both granted actions render (toolbar + bulk bar mount the cluster).
    expect(screen.getAllByRole('button', { name: 'Khóa lô' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Chọn Debit' }).length).toBeGreaterThan(0);
    // The action the role model does NOT grant this surface stays absent —
    // the debit-note chain is office-only by the SIL-970 surface law.
    expect(screen.queryByRole('button', { name: 'Xuất Debit Note' })).toBeNull();
    // The open pick disables Chọn Debit with the grid's complete reason.
    const choose = screen.getAllByRole('button', { name: 'Chọn Debit' })[0]!;
    expect(choose.getAttribute('aria-disabled')).toBe('true');
  });

  it('an office role (ACCOUNTANT) on the same surface gets the export step its role model grants', async () => {
    authRole.value = 'ACCOUNTANT';
    listMerge.mockResolvedValue({ items: [row()], total: 1 });
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Chọn lô BL-101' }));

    expect(screen.getAllByRole('button', { name: 'Xuất Debit Note' }).length).toBeGreaterThan(0);
    // No pending fee, so a known-complete pick leaves export armed like on
    // the staff merge page (the FB-094 consent rides [Khóa & xem trước]).
  });

  it('a CUS selection of every-LOCKED lots shows the read-only Đã khóa face with its contact tooltip', async () => {
    listMerge.mockResolvedValue({
      items: [row({ control: { tongTc: '100', lockStatus: 'LOCKED', lockedAt: '2026-11-20T00:00:00.000Z' } })],
      total: 1,
    });
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Chọn lô BL-101' }));

    expect(screen.queryByRole('button', { name: 'Khóa lô' })).toBeNull();
    const lockedFace = document.querySelector<HTMLElement>('.debit-merge__action--locked-state');
    expect(lockedFace?.textContent).toBe('Đã khóa');
    expect(lockedFace?.getAttribute('title')).toBe('Liên hệ Kế toán hoặc Quản trị viên để mở khóa nếu cần điều chỉnh');
    // Chọn Debit arms (the lot is fee-complete + locked) and export stays absent.
    const choose = screen.getAllByRole('button', { name: 'Chọn Debit' })[0]!;
    expect(choose.getAttribute('aria-disabled')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Xuất Debit Note' })).toBeNull();
  });

  it('a CUS pick carrying pending fees names the exact blocker on both granted actions', async () => {
    listMerge.mockResolvedValue({
      items: [row({ control: { tongTc: '100', lockStatus: 'OPEN', lockedAt: null, pendingFeeCount: 2 } })],
      total: 1,
    });
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Chọn lô BL-101' }));

    const lock = screen.getAllByRole('button', { name: 'Khóa lô' })[0]!;
    const choose = screen.getAllByRole('button', { name: 'Chọn Debit' })[0]!;
    expect(lock.getAttribute('aria-disabled')).toBe('true');
    expect(choose.getAttribute('aria-disabled')).toBe('true');
    // The hard-block reason (SIL-883) rides the shared DisabledActionTip of
    // the toolbar mount: the description names the bill + the count.
    expect(document.getElementById('debit-merge-lock-disabled-reason')?.textContent).toContain('BL-101');
    expect(document.getElementById('debit-merge-lock-disabled-reason')?.textContent).toContain('2 khoản chi phí chưa được Kế toán duyệt');
    expect(document.getElementById('debit-merge-choose-disabled-reason')?.textContent).toContain('BL-101');
  });
});
