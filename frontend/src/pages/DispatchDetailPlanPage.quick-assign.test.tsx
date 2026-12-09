import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as UseDispatchDetailPlanModule from '../features/dispatch/detailed-plan/useDispatchDetailPlan';
import type * as DispatchPlanningClientModule from '../api/dispatchPlanningClient';
import type { DispatchDetailPlanRow } from '../api/dispatchPlanningClient';

// SIL-1139 (owner ruling 28/11, QA builds 2d15ef50/61999831) — outside Gộp
// hàng the toolbar [Gán xe] is disabled under its reason (lots get selected
// only inside Gộp hàng): the click arms NO quick-assign mode and never
// navigates (the filter-wipe defect stays dead). The quick-assign flow for
// FCL rows stays reachable from the Gộp hàng selection — the CR-011.2
// describe below owns it. Inside Gộp hàng the first toolbar branch owns
// [Gán xe] (Gán xe nhóm) — pinned in DetailedPlanFilters.test.tsx.

vi.mock('../components/shared/Toast', () => ({
  useToast: () => ({ toast: toastMock, dismiss: vi.fn() }),
  useToastOptional: () => ({ toast: toastMock, dismiss: vi.fn() }),
}));

const toastMock = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({ role: 'ADMIN' as string }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { userId: 1, role: auth.role } }) }));

const plan = vi.hoisted(() => ({ refresh: vi.fn(), savePlan: vi.fn(), items: [] as DispatchDetailPlanRow[] }));
const fleetResources = vi.hoisted(() => vi.fn());

vi.mock('../features/dispatch/detailed-plan/useDispatchDetailPlan', async (importOriginal) => {
  const actual = await importOriginal<typeof UseDispatchDetailPlanModule>();
  return {
    ...actual,
    useDispatchDetailPlan: () => ({
      filters: actual.EMPTY_DETAILED_PLAN_FILTERS,
      updateFilters: vi.fn(),
      loadDeliveryPointFacets: vi.fn().mockResolvedValue([]),
      loadPickupPortFacets: vi.fn().mockResolvedValue([]),
      loadDropoffPortFacets: vi.fn().mockResolvedValue([]),
      items: plan.items,
      loading: false,
      error: null,
      assignmentError: null,
      clearAssignmentError: vi.fn(),
      lotBanner: null,
      clearLotBanner: vi.fn(),
      presence: null,
      zones: [],
      sortKey: null,
      sortDirection: 'asc' as const,
      toggleSort: vi.fn(),
      savePlan: plan.savePlan,
      issueOrder: vi.fn(),
      ensureFulfillment: vi.fn(),
      autoOpenFulfillmentId: null,
      consumeAutoOpen: vi.fn(),
      total: plan.items.length,
      page: 1,
      pageSize: 50,
      totalPages: 1,
      setPage: vi.fn(),
      refresh: plan.refresh,
    }),
  };
});

vi.mock('../api/dispatchPlanningClient', async (importOriginal) => {
  const actual = await importOriginal<typeof DispatchPlanningClientModule>();
  return {
    ...actual,
    listDispatchFleetResources: fleetResources,
    deleteCusShipment: vi.fn(),
    unmergeLclGroup: vi.fn(),
    unmergeLclLot: vi.fn(),
  };
});

vi.mock('../features/dispatch/detailed-plan/TripReassignDialog', () => ({ TripReassignDialog: () => null }));
// SIL-1528 — the tag pool is per-test mutable so a task-chip pick can ride
// the quick-assign payload; the default (empty) keeps every earlier pin.
const taskTags = vi.hoisted(() => ({ list: [] as Array<{ id: number; label: string }> }));
vi.mock('../features/dispatch/detailed-plan/useDispatchTaskTags', () => ({
  useDispatchTaskTags: () => ({ tags: taskTags.list, isLoading: false, error: null }),
  useCreateDispatchTaskTag: () => ({ createTag: vi.fn(), isCreating: false }),
}));
const useTripDetailMock = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useTripQueries', () => ({ useTripDetail: useTripDetailMock }));
vi.mock('../api/tripClient', () => ({
  tripClient: { getTrip: vi.fn(), createPair: vi.fn(), cancelTrip: vi.fn().mockResolvedValue({}) },
}));

import { MonthProvider } from '../hooks/useMonth';
import DispatchDetailPlanPage from './DispatchDetailPlanPage';

function plannedRow(key: number, overrides: Partial<DispatchDetailPlanRow> = {}): DispatchDetailPlanRow {
  return {
    fulfillmentId: 400 + key,
    version: 3,
    shipmentId: 11,
    shipmentVersion: 5,
    shipmentCode: 'SS-000200',
    fulfillmentType: 'FCL_CONTAINER',
    cargoMode: 'FCL',
    taskStatus: 'PLANNED',
    time: { deliveryDate: '2026-09-08', runHour: 8 },
    customerRoute: { customerName: 'Công ty ABC', factoryName: 'Nhà máy XYZ', deliveryPoint: 'Kho', routeName: 'LH — Biên Hòa' },
    docs: { billNumber: `BL-QA-${key}`, tradeDirection: 'EXPORT', declarationNumbers: [] },
    container: { containerNumber: `TGHU${key}`, containerTypeLabel: "20'GP", cargoWeightKg: '11000.00' },
    notes: { vehicleNote: null, customerNote: null },
    dispatch: { carrierType: null, carrierName: null, externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: null, tripId: null, tripStatus: null, pairKind: null },
    ports: { pickupPortId: null, pickupPortName: null, dropoffPortId: null, dropoffPortName: null },
    isCombined: false,
    estimates: { plannedRevenue: null, plannedCarrierCost: null },
    lotFullyPlated: false,
    ...overrides,
  } as DispatchDetailPlanRow;
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <MonthProvider>
          <DispatchDetailPlanPage />
        </MonthProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  taskTags.list = [];
  useTripDetailMock.mockReturnValue({ data: undefined, isLoading: false });
  plan.items = [plannedRow(1), plannedRow(2)];
  fleetResources.mockResolvedValue({ items: [] });
});

describe('DispatchDetailPlanPage — SIL-1139 [Gán xe] outside Gộp hàng is inert', () => {
  it('is disabled at zero picks; clicking flips no mode, opens no popup, navigates nowhere', async () => {
    renderPage();
    const button = await screen.findByRole('button', { name: 'Gán xe' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button);

    // No mode switch (the behavior QA bounced): the toolbar keeps [Gán xe] —
    // never [Thoát gán xe] — and the GÁN XE checkbox column never appears.
    expect(screen.queryByRole('button', { name: 'Thoát gán xe' })).toBeNull();
    await screen.findByRole('table');
    expect(screen.queryByRole('columnheader', { name: 'Gán xe' })).toBeNull();
    expect(screen.queryByText('Gán nhà xe nhanh (1 dòng)')).toBeNull();
  });
});

// CR-011.2 HOT-04 (QA 28/11 retest) — inside Gộp hàng the unassigned FCL
// rows tick (HOT-04 supersedes the LCL-only checkbox law), and [Gán xe]
// routes a selection holding cont rows to the quick-assign modal — the
// acceptance "tích chọn 2 dòng container chưa phân xe và gán nhanh ... thành
// công". runQuickAssign then saves each row individually (the per-row save
// the plan editor uses), and the ĐIỀU PHỐI column updates on the refresh.
describe('DispatchDetailPlanPage — CR-011.2 HOT-04 quick assign from Gộp hàng', () => {
  it('ticks unassigned FCL rows and [Gán xe] opens the quick-assign modal for them', async () => {
    plan.items = [
      plannedRow(1, { shipmentId: 11 }),
      plannedRow(2, { shipmentId: 12 }),
    ];
    renderPage();
    await screen.findByRole('table');

    // Enter Gộp hàng — the on-demand checkbox column appears.
    fireEvent.click(screen.getByRole('button', { name: 'Gộp hàng' }));

    // The two unassigned cont rows are TICKABLE now (they used to sit dimmed
    // behind the old LCL-only law).
    const firstTick = await screen.findByRole('checkbox', { name: 'Chọn lô BL-QA-1 · cont TGHU1' });
    const secondTick = screen.getByRole('checkbox', { name: 'Chọn lô BL-QA-2 · cont TGHU2' });
    expect(firstTick.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(firstTick);
    fireEvent.click(secondTick);

    // The floating bar reads the quick-assign session and [Gán xe nhanh]
    // carries the whole pick into QuickAssignCarrierModal.
    const bar = screen.getByRole('status');
    expect(bar.textContent).toContain('Đang chọn 2 dòng để gán nhà xe');
    fireEvent.click(within(bar).getByRole('button', { name: 'Gán xe nhanh' }));

    expect(await screen.findByText('Gán nhà xe nhanh (2 dòng)')).toBeTruthy();
  });
});

// DSP-02 (SS29) — "Chọn 2 dòng chỉ gán nhà xe được 1 dòng": a lot-level
// fulfillment can cover SEVERAL container rows (2×20DC). The selection used
// to key on the shipment id, so one tick lit BOTH rows while the count, the
// dialog and the saved carrier held one — and clicking the second row cleared
// both ticks. Each checkbox, the count and the payload now bind to the same
// CONTAINER-ROW identifier.
describe('DispatchDetailPlanPage — DSP-02 container rows select independently', () => {
  it('select A → add B → remove A → clear → both: checks, count, modal scope and saves agree', async () => {
    const shared = {
      shipmentId: 11,
      shipmentCode: 'SS-000200',
      fulfillmentId: 500,
      docs: { billNumber: 'BL-QA-PAIR', tradeDirection: 'EXPORT' as const, declarationNumbers: [] },
    };
    plan.items = [
      plannedRow(1, { ...shared, shipmentContainerId: 41, container: { containerNumber: 'QATU1296010', containerTypeLabel: "20'GP", cargoWeightKg: '11000.00' } }),
      plannedRow(2, { ...shared, shipmentContainerId: 42, container: { containerNumber: 'QATU1296025', containerTypeLabel: "20'GP", cargoWeightKg: '11000.00' } }),
    ] as DispatchDetailPlanRow[];
    fleetResources.mockImplementation(((resource: string) => (resource === 'EXTERNAL_CARRIER'
      ? Promise.resolve({ items: [{ id: 77, name: 'KHÁCH TỰ VC' }], total: 1, limit: 1, nextCursor: null })
      : Promise.resolve({ items: [], total: 0, limit: 1, nextCursor: null }))) as never);
    renderPage();
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: 'Gộp hàng' }));

    const tickA = await screen.findByRole('checkbox', { name: 'Chọn lô BL-QA-PAIR · cont QATU1296010' });
    const tickB = screen.getByRole('checkbox', { name: 'Chọn lô BL-QA-PAIR · cont QATU1296025' });

    // Select A: exactly ONE row ticks (QA saw both light up) and the bar counts one.
    fireEvent.click(tickA);
    expect(tickA).toHaveAttribute('aria-checked', 'true');
    expect(tickB).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('status').textContent).toContain('Đang chọn 1 dòng để gán nhà xe');

    // Add B — both carry their own tick; the count says two.
    fireEvent.click(tickB);
    expect(screen.getByRole('checkbox', { name: 'Chọn lô BL-QA-PAIR · cont QATU1296010' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('checkbox', { name: 'Chọn lô BL-QA-PAIR · cont QATU1296025' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('status').textContent).toContain('Đang chọn 2 dòng để gán nhà xe');

    // Remove A — only B stays (QA saw BOTH clear).
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn lô BL-QA-PAIR · cont QATU1296010' }));
    expect(screen.getByRole('checkbox', { name: 'Chọn lô BL-QA-PAIR · cont QATU1296010' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('checkbox', { name: 'Chọn lô BL-QA-PAIR · cont QATU1296025' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('status').textContent).toContain('Đang chọn 1 dòng để gán nhà xe');

    // Clear, then select both again — the report's final verification step.
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Bỏ chọn' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn lô BL-QA-PAIR · cont QATU1296010' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn lô BL-QA-PAIR · cont QATU1296025' }));

    // The dialog scope names BOTH container rows — never "(1 dòng)".
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Gán xe nhanh' }));
    expect(await screen.findByText('Gán nhà xe nhanh (2 dòng)')).toBeTruthy();
    const scope = screen.getByTestId('quick-assign-scope');
    expect(scope.textContent).toContain('QATU1296010');
    expect(scope.textContent).toContain('QATU1296025');

    // Save persists a carrier for EVERY picked container row.
    fireEvent.click(await screen.findByRole('button', { name: 'Chọn SilverSea hoặc nhà thầu ngoài' }));
    fireEvent.click(await screen.findByRole('option', { name: 'KHÁCH TỰ VC' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));
    await waitFor(() => expect(plan.savePlan).toHaveBeenCalledTimes(2));
    const savedContainers = plan.savePlan.mock.calls.map((call) => (call[0] as DispatchDetailPlanRow).shipmentContainerId);
    expect(savedContainers.sort()).toEqual([41, 42]);
  });

  // SIL-1365 retest (QA-R12-QUICK, QATU1721314 + QATU1721320) — the
  // pre-decompose wire shape: two container rows of ONE bill whose rows carry
  // NO container id at all. The shipment-namespace key collided, so one tick
  // lit both rows, the count held one, and the save covered one container.
  it('selects two containerless-id rows of one bill independently and saves both', async () => {
    const shared = {
      shipmentId: 11,
      shipmentCode: 'SS-000200',
      fulfillmentId: null as unknown as number,
      shipmentContainerId: null as unknown as number,
      docs: { billNumber: 'QA-R12-QUICK', tradeDirection: 'EXPORT' as const, declarationNumbers: [] },
    };
    plan.items = [
      plannedRow(1, { ...shared, container: { containerNumber: 'QATU1721314', containerTypeLabel: "20'GP", cargoWeightKg: '11000.00' } }),
      plannedRow(2, { ...shared, container: { containerNumber: 'QATU1721320', containerTypeLabel: "20'GP", cargoWeightKg: '11000.00' } }),
    ] as DispatchDetailPlanRow[];
    fleetResources.mockImplementation(((resource: string) => (resource === 'EXTERNAL_CARRIER'
      ? Promise.resolve({ items: [{ id: 77, name: 'KHÁCH TỰ VC' }], total: 1, limit: 1, nextCursor: null })
      : Promise.resolve({ items: [], total: 0, limit: 1, nextCursor: null }))) as never);
    renderPage();
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: 'Gộp hàng' }));

    const tickA = await screen.findByRole('checkbox', { name: 'Chọn lô QA-R12-QUICK · cont QATU1721314' });
    const tickB = screen.getByRole('checkbox', { name: 'Chọn lô QA-R12-QUICK · cont QATU1721320' });

    // First tick: exactly ONE row paints — never both (the QA defect).
    fireEvent.click(tickA);
    expect(tickA).toHaveAttribute('aria-checked', 'true');
    expect(tickB).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('status').textContent).toContain('Đang chọn 1 dòng để gán nhà xe');

    // Second tick adds its own row; clicking again removes only itself.
    fireEvent.click(tickB);
    expect(screen.getByRole('status').textContent).toContain('Đang chọn 2 dòng để gán nhà xe');

    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Gán xe nhanh' }));
    expect(await screen.findByText('Gán nhà xe nhanh (2 dòng)')).toBeTruthy();
    const scope = screen.getByTestId('quick-assign-scope');
    expect(scope.textContent).toContain('QATU1721314');
    expect(scope.textContent).toContain('QATU1721320');

    fireEvent.click(await screen.findByRole('button', { name: 'Chọn SilverSea hoặc nhà thầu ngoài' }));
    fireEvent.click(await screen.findByRole('option', { name: 'KHÁCH TỰ VC' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));
    await waitFor(() => expect(plan.savePlan).toHaveBeenCalledTimes(2));
    const savedContainers = plan.savePlan.mock.calls.map((call) => (call[0] as DispatchDetailPlanRow).container.containerNumber);
    expect(savedContainers.sort()).toEqual(['QATU1721314', 'QATU1721320']);
  });

  // SIL-1365 bounce evidence QA-R13 (hermes-ops 29/11 PM — QA-R13-QUICK lô
  // 1760: click cont QATU1821313 → CẢ HAI tick, click dòng 2 → TẮT cả hai,
  // dialog đếm 1 dòng) plus the ticket's own verify at scale: five container
  // rows of ONE bill tick independently, the bar counts FIVE, the dialog
  // names all five, and the save covers every picked row.
  it('QA-R13-QUICK: five containerless-id rows of one bill count "5 dòng" and save all five', async () => {
    const shared = {
      shipmentId: 11,
      shipmentCode: 'SS-000200',
      fulfillmentId: null as unknown as number,
      shipmentContainerId: null as unknown as number,
      docs: { billNumber: 'QA-R13-QUICK', tradeDirection: 'EXPORT' as const, declarationNumbers: [] },
    };
    const numbers = ['QATU1821313', 'QATU1821314', 'QATU1821315', 'QATU1821316', 'QATU1821317'];
    plan.items = numbers.map((n, i) => plannedRow(i + 1, {
      ...shared,
      container: { containerNumber: n, containerTypeLabel: "20'GP", cargoWeightKg: '11000.00' },
    })) as DispatchDetailPlanRow[];
    fleetResources.mockImplementation(((resource: string) => (resource === 'EXTERNAL_CARRIER'
      ? Promise.resolve({ items: [{ id: 77, name: 'KHÁCH TỰ VC' }], total: 1, limit: 1, nextCursor: null })
      : Promise.resolve({ items: [], total: 0, limit: 1, nextCursor: null }))) as never);
    renderPage();
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: 'Gộp hàng' }));

    // First tick (QA-R13 clicked QATU1821313): exactly ONE row lights and the
    // bar counts one — never the shared-key "cả 2 tick, đếm 1 dòng".
    const ticks = numbers.map((n) => screen.getByRole('checkbox', { name: `Chọn lô QA-R13-QUICK · cont ${n}` }));
    fireEvent.click(ticks[0]!);
    expect(ticks[0]).toHaveAttribute('aria-checked', 'true');
    for (const other of ticks.slice(1)) expect(other).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('status').textContent).toContain('Đang chọn 1 dòng để gán nhà xe');

    // Ticking the rest accumulates — QA-R13's "click dòng 2 → tắt cả 2" never
    // happens, and the ticket verify string lands at five picks.
    for (const tick of ticks.slice(1)) fireEvent.click(tick);
    expect(screen.getByRole('status').textContent).toContain('Đang chọn 5 dòng để gán nhà xe');

    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Gán xe nhanh' }));
    expect(await screen.findByText('Gán nhà xe nhanh (5 dòng)')).toBeTruthy();
    const scope = screen.getByTestId('quick-assign-scope');
    for (const n of numbers) expect(scope.textContent).toContain(n);

    // Save persists a carrier for EVERY picked container row (5/5).
    fireEvent.click(await screen.findByRole('button', { name: 'Chọn SilverSea hoặc nhà thầu ngoài' }));
    fireEvent.click(await screen.findByRole('option', { name: 'KHÁCH TỰ VC' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));
    await waitFor(() => expect(plan.savePlan).toHaveBeenCalledTimes(5));
    const savedContainers = plan.savePlan.mock.calls.map((call) => (call[0] as DispatchDetailPlanRow).container.containerNumber);
    expect([...savedContainers].sort()).toEqual([...numbers].sort());
  });
});

// SIL-1525 (FB-152, KB Ch.3 §3.7.4) — clicking the 'Chưa phân nhà xe'
// placeholder in the Điều phối cell (tab Chưa gán xe) opens the SAME
// quick-assign modal the [Gán xe] selection flow uses, preloaded with just
// that row: nhà xe LẪN xe (biển số + tài xế) chọn ngay tại ô. The save rides
// the per-row savePlan path into shipment_fulfillments and the refetch —
// the shared read model the master plan's 3-mức counters render — so the
// Kế hoạch Tổng quát counts move in lockstep (no separate sync path).
describe('DispatchDetailPlanPage — SIL-1525 the unassigned cell click opens quick assign', () => {
  it('the unassigned cell renders the Gán nhà xe / xe trigger and opens the modal with ONLY that row', async () => {
    renderPage();
    await screen.findByRole('table');

    fireEvent.click(screen.getByRole('button', { name: 'Gán nhà xe / xe · TGHU1' }));

    expect(await screen.findByText('Gán nhà xe nhanh (1 dòng)')).toBeTruthy();
    const scope = screen.getByTestId('quick-assign-scope');
    expect(scope.textContent).toContain('TGHU1');
    expect(scope.textContent).not.toContain('TGHU2');
    // No floating selection bar — the cell session owns one row, mode stays OFF.
    expect(screen.queryByText(/Đang chọn .* dòng để gán nhà xe/)).toBeNull();
  });

  it('closing the cell session without saving leaves no stale pick behind', async () => {
    renderPage();
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: 'Gán nhà xe / xe · TGHU1' }));
    await screen.findByText('Gán nhà xe nhanh (1 dòng)');
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));

    expect(screen.queryByText('Gán nhà xe nhanh (1 dòng)')).toBeNull();
    // Reopening the SAME row preloads exactly one row again (the map reset).
    fireEvent.click(screen.getByRole('button', { name: 'Gán nhà xe / xe · TGHU2' }));
    expect(await screen.findByText('Gán nhà xe nhanh (1 dòng)')).toBeTruthy();
    expect(screen.getByTestId('quick-assign-scope').textContent).toContain('TGHU2');
    expect(screen.getByTestId('quick-assign-scope').textContent).not.toContain('TGHU1');
  });

  it('a full pick saves through the per-row savePlan path and refetches (master-plan counts stay in sync)', async () => {
    renderPage();
    await screen.findByRole('table');

    fireEvent.click(screen.getByRole('button', { name: 'Gán nhà xe / xe · TGHU1' }));
    await screen.findByText('Gán nhà xe nhanh (1 dòng)');
    fireEvent.click(await screen.findByRole('button', { name: 'Chọn SilverSea hoặc nhà thầu ngoài' }));
    fireEvent.click(await screen.findByRole('option', { name: 'SilverSea (Xe nhà)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));

    await waitFor(() => expect(plan.savePlan).toHaveBeenCalledTimes(1));
    const [savedRow, savedBody] = plan.savePlan.mock.calls[0] as unknown as [DispatchDetailPlanRow, Record<string, unknown>];
    expect(savedRow.container.containerNumber).toBe('TGHU1');
    expect(savedBody).toMatchObject({ carrierType: 'OWN', externalCarrierId: null });
    // The refetch carries the assignment to both plan screens' counters.
    await waitFor(() => expect(plan.refresh).toHaveBeenCalled());
    expect(screen.queryByText('Gán nhà xe nhanh (1 dòng)')).toBeNull();
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
  });

  // SIL-1528 — Phân loại + Ghi chú tác vụ picked in the quick-assign dialog
  // ride the per-row savePlan payload and persist through the plan PATCH;
  // an empty pick must OMIT both keys (the PATCH's omitted-key law leaves
  // each row's stored classification/note untouched — the old flow intact).
  it('SIL-1528: a Phân loại + task-chip pick rides savePlan; an empty pick omits both keys', async () => {
    taskTags.list = [{ id: 1, label: 'HẾT HẠN' }];
    renderPage();
    await screen.findByRole('table');

    // With picks: classification + operationalNotes ride the row save.
    fireEvent.click(screen.getByRole('button', { name: 'Gán nhà xe / xe · TGHU1' }));
    await screen.findByText('Gán nhà xe nhanh (1 dòng)');
    fireEvent.click(await screen.findByRole('button', { name: 'Chọn SilverSea hoặc nhà thầu ngoài' }));
    fireEvent.click(await screen.findByRole('option', { name: 'SilverSea (Xe nhà)' }));
    fireEvent.click(screen.getByRole('button', { name: /Phân loại/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Đơn' }));
    fireEvent.click(screen.getByRole('button', { name: 'HẾT HẠN' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));

    await waitFor(() => expect(plan.savePlan).toHaveBeenCalledTimes(1));
    const [, bodyWithPicks] = plan.savePlan.mock.calls[0] as unknown as [DispatchDetailPlanRow, Record<string, unknown>];
    expect(bodyWithPicks).toMatchObject({ carrierType: 'OWN', classification: 'SINGLE', operationalNotes: 'HẾT HẠN' });
    await waitFor(() => expect(plan.refresh).toHaveBeenCalled());

    // Without picks: BOTH keys absent from the wire body.
    fireEvent.click(screen.getByRole('button', { name: 'Gán nhà xe / xe · TGHU2' }));
    await screen.findByText('Gán nhà xe nhanh (1 dòng)');
    fireEvent.click(await screen.findByRole('button', { name: 'Chọn SilverSea hoặc nhà thầu ngoài' }));
    fireEvent.click(await screen.findByRole('option', { name: 'SilverSea (Xe nhà)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));

    await waitFor(() => expect(plan.savePlan).toHaveBeenCalledTimes(2));
    const [, bodyWithoutPicks] = plan.savePlan.mock.calls[1] as unknown as [DispatchDetailPlanRow, Record<string, unknown>];
    expect(bodyWithoutPicks).not.toHaveProperty('classification');
    expect(bodyWithoutPicks).not.toHaveProperty('operationalNotes');
  });

  // The batch's own soft-409 confirm (QA 02/12 — 'điều 1 xe 2 kế hoạch là bị
  // trùng lịch'): the confirmable RIG_OVERLAP_COMPLETED warn the backend asks
  // with 'Vẫn lưu?' must render its dialog in the batch flow and proceed on
  // the confirmed retry — never die in an error toast with no way to answer.
  it('an overlap warn asks Vẫn lưu? in a dialog and the confirmed retry carries the flag', async () => {
    plan.savePlan.mockImplementationOnce(() => Promise.reject(Object.assign(
      new Error('Đầu xe 15E-018.83 đã được gán cho lô/tác vụ khác trong khung giờ trùng lặp: Lô HANGM1466400 - LOG COM - 09:00 02/12 → 11:00 02/12. Vẫn lưu?'),
      { status: 409, raw: { code: 'RIG_OVERLAP_COMPLETED' } },
    )));
    renderPage();
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: 'Gán nhà xe / xe · TGHU1' }));
    await screen.findByText('Gán nhà xe nhanh (1 dòng)');
    fireEvent.click(await screen.findByRole('button', { name: 'Chọn SilverSea hoặc nhà thầu ngoài' }));
    fireEvent.click(await screen.findByRole('option', { name: 'SilverSea (Xe nhà)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));

    const warningDialog = await screen.findByRole('dialog', { name: 'Xác nhận thao tác' });
    expect(warningDialog.textContent).toContain('Vẫn lưu?');
    fireEvent.click(within(warningDialog).getByRole('button', { name: 'Xác nhận' }));

    await waitFor(() => expect(plan.savePlan).toHaveBeenCalledTimes(2));
    const [, retryBody] = plan.savePlan.mock.calls[1] as unknown as [DispatchDetailPlanRow, Record<string, unknown>];
    expect(retryBody.rigOverlapCompletedConfirmed).toBe(true);
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
    expect(toastMock).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
  });

  it('declining the warn skips the row: no retry, a skip notice, no terminal error', async () => {
    plan.savePlan.mockImplementation(() => Promise.reject(Object.assign(
      new Error('Đầu xe 15E-018.83 đã được gán cho lô/tác vụ khác trong khung giờ trùng lặp. Vẫn lưu?'),
      { status: 409, raw: { code: 'RIG_OVERLAP_COMPLETED' } },
    )));
    renderPage();
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: 'Gán nhà xe / xe · TGHU1' }));
    await screen.findByText('Gán nhà xe nhanh (1 dòng)');
    fireEvent.click(await screen.findByRole('button', { name: 'Chọn SilverSea hoặc nhà thầu ngoài' }));
    fireEvent.click(await screen.findByRole('option', { name: 'SilverSea (Xe nhà)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu gán xe' }));

    const warningDialog = await screen.findByRole('dialog', { name: 'Xác nhận thao tác' });
    fireEvent.click(within(warningDialog).getByRole('button', { name: 'Hủy' }));

    await waitFor(() => expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'info' })));
    // No confirmed retry and no dead-end error toast for a declined warn.
    expect(plan.savePlan).toHaveBeenCalledTimes(1);
    expect(toastMock).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
  });
});
