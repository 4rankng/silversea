/**
 * SIL-1395 (DEB-01) — /shipments-debit conflict law (CUS repro QA-R11-DEBIT):
 * - a 409 from Khóa lô leaves the server's clear message + its [Làm mới]
 *   remedy ON SCREEN (a toast fades before the operator can act) and re-syncs
 *   the board so the action availability follows the real lot state;
 * - the Chọn Debit form tracks picked lots LIVE: a lot-state change while the
 *   form is open (state lô đổi) blocks the submit outright — named lots,
 *   [Chốt đợt] disabled, no further submit possible.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getBootstrap, listMerge, listSummary, lockCost, unlockCost, createRound } = vi.hoisted(() => ({
  getBootstrap: vi.fn(),
  listMerge: vi.fn(),
  listSummary: vi.fn(),
  lockCost: vi.fn(),
  unlockCost: vi.fn(),
  createRound: vi.fn(),
}));
const { authRole } = vi.hoisted(() => ({ authRole: { value: 'CUS' } }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { role: authRole.value } }) }));
vi.mock('../api/tripClient', () => ({ tripClient: { getBootstrap } }));
vi.mock('../api/shipmentDebit', () => ({
  listShipmentDebitSummary: listSummary,
  listDebitMergeBoard: listMerge,
  lockShipmentCost: lockCost,
  unlockShipmentCost: unlockCost,
  adjustShipmentCost: vi.fn(),
  listShipmentCostAdjustments: vi.fn().mockResolvedValue([]),
  listShipmentCostLockHistory: vi.fn().mockResolvedValue([]),
  getShipmentDebitDetail: vi.fn().mockResolvedValue({}),
  saveShipmentDebitEdits: vi.fn(),
  debitMergeKeys: {
    all: ['accounting-debit-merge'] as const,
    board: (team: boolean) => ['accounting-debit-merge', 'board', team] as const,
  },
}));
vi.mock('../api/shipmentClient', () => ({
  getShipmentDebitDetail: vi.fn().mockResolvedValue({}),
  lockShipmentCost: lockCost,
  unlockShipmentCost: unlockCost,
  adjustShipmentCost: vi.fn(),
  listShipmentCostAdjustments: vi.fn().mockResolvedValue([]),
  listShipmentCostLockHistory: vi.fn().mockResolvedValue([]),
  saveShipmentDebitEdits: vi.fn(),
}));
vi.mock('../api/accountingDebitClient', () => ({
  createSettlementRound: createRound,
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
import { ApiError } from '../lib/api';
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

const mergeRow = (over: Partial<DebitMergeItem> = {}): DebitMergeItem => ({
  shipmentId: 101,
  code: 'SHP-26-0001',
  customerId: 1,
  customerName: 'KH A',
  factoryName: 'NM A',
  routeName: 'Hải Phòng → Bắc Ninh',
  deliveryDate: '2026-11-18',
  billOrBookNumber: 'BL-1',
  creatorName: 'Lê Văn Tài',
  creatorCode: 'NV001',
  containers: [],
  revenue: { cuoc: null, lachHuyen: null, phuPhi: null, phatSinh: null, tong: null },
  chiHo: { csht: [], lift: [], drop: [], other: [] },
  noInvoice: { gnFee: null, gnPaid: null, psFee: null, psPaid: null, fees: [] },
  control: { tongTc: null, lockStatus: 'OPEN', lockedAt: null },
  ...over,
});

const LOCKED_AT = '2026-11-18T00:00:00.000Z';
const CONFLICT_MESSAGE = 'Lô hàng đã khóa chi phí. Cần Quản trị, Giám đốc hoặc Kế toán mở khóa (kèm lý do) để chỉnh sửa chi phí.';
const conflict409 = () => new ApiError(409, { error: CONFLICT_MESSAGE }, CONFLICT_MESSAGE);

beforeEach(() => {
  authRole.value = 'CUS';
  sessionStorage.clear();
  localStorage.clear();
  getBootstrap.mockReset().mockResolvedValue({ customers: [{ id: 1, name: 'KH A' }], trucks: [] });
  listMerge.mockReset().mockResolvedValue({ items: [], total: 0 });
  listSummary.mockReset().mockResolvedValue({ items: [], total: 0, excludedCount: 0, excludedSum: '0' });
  lockCost.mockReset();
  unlockCost.mockReset();
  createRound.mockReset();
});

describe('SIL-1395 (DEB-01) — the 409 conflict surface', () => {
  it('keeps the message + [Làm mới] on screen after Khóa lô 409s and re-syncs the board', async () => {
    listMerge.mockResolvedValue({
      items: [mergeRow({ shipmentId: 101, control: { tongTc: '100', lockStatus: 'OPEN', lockedAt: null } })],
      total: 1,
    });
    lockCost.mockRejectedValue(conflict409());
    renderPage();

    fireEvent.click(await screen.findByLabelText('Chọn lô BL-1'));
    // The bulk bar duplicates the action; the toolbar copy renders first.
    fireEvent.click(screen.getAllByRole('button', { name: 'Khóa lô' })[0]!);
    await waitFor(() => expect(lockCost).toHaveBeenCalledWith(101, expect.any(String)));

    // The only [Làm mới] affordance on the surface lives in the conflict
    // banner (the toast carries the same message but no remedy).
    const refresh = await screen.findByRole('button', { name: 'Làm mới' });
    const banner = refresh.closest('[role="alert"]') as HTMLElement;
    expect(banner).toBeTruthy();
    expect(banner.textContent).toContain(CONFLICT_MESSAGE);

    const fetchesAfterConflict = listMerge.mock.calls.length;
    fireEvent.click(refresh);
    await waitFor(() => expect(listMerge.mock.calls.length).toBeGreaterThan(fetchesAfterConflict));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Làm mới' })).toBeNull());
  }, 30_000);
});

describe('SIL-1395 (DEB-01) — the Chọn Debit form follows live lot state', () => {
  it('blocks the submit when the lot state changes while the form is open', async () => {
    listMerge.mockResolvedValue({
      items: [mergeRow({ shipmentId: 101, control: { tongTc: '100', lockStatus: 'LOCKED', lockedAt: LOCKED_AT } })],
      total: 1,
    });
    renderPage();

    fireEvent.click(await screen.findByLabelText('Chọn lô BL-1'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Chọn Debit' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Chọn Debit — chốt đợt đối soát' });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Phải thu (từ khách hàng)' }));
    fireEvent.click(within(dialog).getByRole('radio', { name: '0%' }));
    const submit = within(dialog).getByRole('button', { name: 'Chốt đợt' });
    expect(submit).toBeEnabled();

    // The server refuses (state moved) AND the next board fetch now carries the
    // unlocked lot — the LIVE rows must reach the open form and block it.
    createRound.mockRejectedValue(conflict409());
    listMerge.mockResolvedValue({
      items: [mergeRow({ shipmentId: 101, control: { tongTc: '100', lockStatus: 'OPEN', lockedAt: null } })],
      total: 1,
    });
    fireEvent.click(submit);
    await waitFor(() => expect(createRound).toHaveBeenCalledTimes(1));

    const blocked = await screen.findByText(/trạng thái lô đã thay đổi, không thể chốt đợt/);
    expect(blocked.textContent).toContain('BL-1');
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(createRound).toHaveBeenCalledTimes(1);
  }, 30_000);
});
