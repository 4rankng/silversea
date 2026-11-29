/**
 * SIL-1416 (id 1857) — BUG-06 pins: the CUS toolbar carries the FULL
 * 3-action cluster with tooltips (Folio §6.3 — Lock cho cả 2 role; §10.7.4
 * Chứng từ bấm [Khóa lô] và [Chọn Debit] như Kế toán; ruling 29/11: «Folio
 * §6.3 im lặng về role của Export → gán Export cho CUS như Accounting», «không
 * chặn trước khi làm rõ»).
 *
 * Case: testplan/cases/case-SIL-1416-bug06-toolbar-export.md
 * QA fail: CUS chỉ hiện Khóa lô + Chọn Debit — toolbar THIẾU Xuất Debit
 * Note → fail test 3-tooltip (Accounting hiện 3 hành động + tooltip đầy đủ).
 *
 * Pins:
 *   1. CUS sees ALL THREE actions (Khóa lô · Chọn Debit · Xuất Debit Note)
 *      on the toolbar — each with its disabled-reason tooltip when blocked;
 *   2. pending fees hard-block all three WITH reasons (SIL-883 law);
 *   3. the Export role rule follows the issue endpoint
 *      (POST /shipments/debit-notes = CUS | ACCOUNTANT | ADMIN): CUS arms
 *      the action on a clean locked pick and the real preview chain opens;
 *   4. a role outside the rule still SEES the action with the role-reason
 *      tooltip (the 3-action law — never a hidden dead-end).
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
  createDebitNoteBatch: vi.fn(),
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

/** The toolbar's own copy of the cluster (the bulk bar mounts a second one
 *  while rows are picked — its reason ids carry the 'bulk' scope). */
function toolbarActions(): HTMLElement {
  return document.querySelector('.debit-merge__toolbar-actions') as HTMLElement;
}

function pickFirstRow() {
  fireEvent.click(screen.getByLabelText('Chọn lô BL-1'));
}

beforeEach(() => {
  authRole.value = 'CUS';
  sessionStorage.clear();
  localStorage.clear();
  getBootstrap.mockReset().mockResolvedValue({ customers: [{ id: 1, name: 'KH A' }], trucks: [] });
  listMerge.mockReset().mockResolvedValue({ items: [], total: 0 });
  listSummary.mockReset().mockResolvedValue({ items: [], total: 0 });
});

describe('ShipmentDebitPage — SIL-1416 (BUG-06) 3-action toolbar + tooltips', () => {
  it('CUS sees all THREE actions; each blocked state carries its reason tooltip', async () => {
    listMerge.mockResolvedValue({ items: [mergeRow()], total: 1 });
    renderPage();
    await screen.findByText('BL-1');
    const bar = toolbarActions();

    const lock = within(bar).getByRole('button', { name: 'Khóa lô' });
    const choose = within(bar).getByRole('button', { name: 'Chọn Debit' });
    const exportBtn = within(bar).getByRole('button', { name: 'Xuất Debit Note' });

    // Empty selection: all three disabled with the "pick a lot" reason.
    expect(lock).toHaveAttribute('aria-disabled', 'true');
    expect(choose).toHaveAttribute('aria-disabled', 'true');
    expect(exportBtn).toHaveAttribute('aria-disabled', 'true');
    expect(document.getElementById('debit-merge-lock-disabled-reason')?.textContent).toContain('Chọn ít nhất một lô');
    expect(document.getElementById('debit-merge-choose-disabled-reason')?.textContent).toContain('Chọn ít nhất một lô');
    expect(document.getElementById('debit-merge-export-disabled-reason')?.textContent).toContain('Chọn ít nhất một lô');
  });

  it('pending fees hard-block all three actions WITH the SIL-883 reason (the 3-tooltip fail test)', async () => {
    listMerge.mockResolvedValue({
      items: [mergeRow({ control: { tongTc: null, lockStatus: 'OPEN', lockedAt: null, pendingFeeCount: 3 } as never })],
      total: 1,
    });
    renderPage();
    await screen.findByText('BL-1');
    pickFirstRow();
    const bar = toolbarActions();

    const lock = within(bar).getByRole('button', { name: 'Khóa lô' });
    const choose = within(bar).getByRole('button', { name: 'Chọn Debit' });
    const exportBtn = within(bar).getByRole('button', { name: 'Xuất Debit Note' });
    expect(lock).toHaveAttribute('aria-disabled', 'true');
    expect(choose).toHaveAttribute('aria-disabled', 'true');
    expect(exportBtn).toHaveAttribute('aria-disabled', 'true');
    expect(document.getElementById('debit-merge-lock-disabled-reason')?.textContent).toContain('3 khoản chi phí chưa được Kế toán duyệt');
    expect(document.getElementById('debit-merge-choose-disabled-reason')?.textContent).toContain('3 khoản chi phí chưa được Kế toán duyệt');
    expect(document.getElementById('debit-merge-export-disabled-reason')?.textContent).toContain('3 khoản chi phí chưa được Kế toán duyệt');
  });

  it('Export role rule = the issue endpoint (CUS | ACCOUNTANT | ADMIN): CUS arms the action and the preview chain opens', async () => {
    listMerge.mockResolvedValue({
      items: [mergeRow({ control: { tongTc: '100', lockStatus: 'LOCKED', lockedAt: '2026-11-18T00:00:00.000Z' } })],
      total: 1,
    });
    renderPage();
    await screen.findByText('BL-1');
    pickFirstRow();
    const bar = toolbarActions();

    const exportBtn = within(bar).getByRole('button', { name: 'Xuất Debit Note' });
    expect(exportBtn).not.toHaveAttribute('aria-disabled');
    fireEvent.click(exportBtn);
    expect(await screen.findByRole('dialog', { name: 'Xem trước Debit Note' })).toBeTruthy();
  });

  it('a role outside the export rule still SEES the action with the role-reason tooltip (never a hidden dead-end)', async () => {
    authRole.value = 'MANAGER';
    listMerge.mockResolvedValue({
      items: [mergeRow({ control: { tongTc: '100', lockStatus: 'LOCKED', lockedAt: '2026-11-18T00:00:00.000Z' } })],
      total: 1,
    });
    renderPage();
    await screen.findByText('BL-1');
    pickFirstRow();
    const bar = toolbarActions();

    const exportBtn = within(bar).getByRole('button', { name: 'Xuất Debit Note' });
    expect(exportBtn).toHaveAttribute('aria-disabled', 'true');
    expect(document.getElementById('debit-merge-export-disabled-reason')?.textContent).toContain('Tài khoản không có quyền xuất Debit Note');
    fireEvent.click(exportBtn);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Xem trước Debit Note' })).toBeNull());
  });
});
