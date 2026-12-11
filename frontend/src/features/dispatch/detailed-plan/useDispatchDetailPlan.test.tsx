import { act, renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import type { DispatchDetailPlanAssignmentCounts, DispatchDetailPlanPage, DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';
import { useDispatchDetailPlan } from './useDispatchDetailPlan';

vi.mock('../../../api/dispatchPlanningClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/dispatchPlanningClient')>();
  return {
    ...actual,
    listDispatchDetailPlanRows: vi.fn(),
    listDispatchDeliveryPointFacets: vi.fn(),
    listDispatchPickupPortFacets: vi.fn(),
    listDispatchDropoffPortFacets: vi.fn(),
    listZoneTruckPresence: vi.fn(),
    assignDispatchDetailPlate: vi.fn(),
    assignDispatchDetailCarrier: vi.fn(),
    updateDispatchDetailEstimates: vi.fn(),
    updateDispatchDetailPlan: vi.fn(),
    completeDispatchExternalTrip: vi.fn(),
  };
});

const { monthState } = vi.hoisted(() => ({ monthState: { month: 9, year: 2026 } }));

// K2.45 — the close can succeed while the carrier's payment deadline stays
// undeterminable; the reason rides the response and must reach the screen.
// The hook reads the toast through useToastOptional (no provider → no toast),
// so the provider is stubbed here to observe what the surface says.
const { toastMock } = vi.hoisted(() => ({ toastMock: vi.fn() }));

vi.mock('../../../components/shared/Toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../components/shared/Toast')>();
  return {
    ...actual,
    useToastOptional: () => ({ toast: toastMock, dismiss: vi.fn(), dismissAll: vi.fn() }),
  };
});

vi.mock('../../../hooks/useMonth', () => ({
  useMonth: () => monthState,
}));

vi.mock('../../../api/configClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/configClient')>();
  return {
    ...actual,
    configClient: {
      ...actual.configClient,
      getDispatchZones: vi.fn(),
    },
  };
});

import {
  assignDispatchDetailCarrier,
  assignDispatchDetailPlate,
  listDispatchDetailPlanRows,
  listZoneTruckPresence,
  updateDispatchDetailEstimates,
  updateDispatchDetailPlan,
  completeDispatchExternalTrip,
} from '../../../api/dispatchPlanningClient';
import { configClient } from '../../../api/configClient';

// FB-014: the hook now reads the deep link through react-router's
// useSearchParams — every hook mount in this file rides a MemoryRouter.
function renderPlanHook() {
  return renderHook(() => useDispatchDetailPlan(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={['/dispatch-detail']}>{children}</MemoryRouter>
    ),
  });
}

/** Fixture page in the API's response shape (card 20261008_3: the grid
 *  response also carries the chips' union counts — QA 28/11 UX-05 widens
 *  them to the three-state split). */
const page = (items: DispatchDetailPlanRow[], total = items.length, counts: DispatchDetailPlanAssignmentCounts = { UNASSIGNED: 0, AWAITING_PLATE: 0, ASSIGNED: 0 }): DispatchDetailPlanPage => ({
  items,
  total,
  page: 1,
  pageSize: 50,
  assignmentStatusCounts: counts,
});

const listDispatchDetailPlanRowsMock = vi.mocked(listDispatchDetailPlanRows);
const listZoneTruckPresenceMock = vi.mocked(listZoneTruckPresence);
const getDispatchZonesMock = vi.mocked(configClient.getDispatchZones);
const assignDispatchDetailPlateMock = vi.mocked(assignDispatchDetailPlate);
const assignDispatchDetailCarrierMock = vi.mocked(assignDispatchDetailCarrier);
const updateDispatchDetailEstimatesMock = vi.mocked(updateDispatchDetailEstimates);
const updateDispatchDetailPlanMock = vi.mocked(updateDispatchDetailPlan);
const completeDispatchExternalTripMock = vi.mocked(completeDispatchExternalTrip);

const assignmentResult = (assignedPlate: string | null) => ({
  fulfillmentId: 101,
  version: 4,
  lotFullyPlated: false,
  driverNotified: false,
  assignedPlate,
  assignedDriverId: null,
  assignedDriverName: null,
  assignedDriverPhone: null,
  driverHint: null,
});

const row = (overrides: Partial<DispatchDetailPlanRow> = {}): DispatchDetailPlanRow => ({
  fulfillmentId: 101,
  version: 3,
  shipmentId: 11,
  shipmentVersion: 5,
  shipmentCode: 'SS-000200',
  fulfillmentType: 'FCL_CONTAINER',
  cargoMode: 'FCL',
  taskStatus: 'READY',
  time: { deliveryDate: '2026-08-20', runHour: 8 },
  customerRoute: { customerName: 'Công ty ABC', factoryName: 'Nhà máy XYZ', deliveryPoint: 'Kho Bình Dương' },
  docs: { billNumber: 'BL-2026-010', tradeDirection: 'EXPORT', declarationNumbers: [] },
  container: { containerNumber: 'MSCU1234567', containerTypeLabel: '40HC', cargoWeightKg: '21500.00' },
  notes: { vehicleNote: 'Giao giờ hành chính', customerNote: 'Gặp anh Hùng' },
  dispatch: { carrierType: 'OWN', carrierName: 'SilverSea', externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: null },
  ports: { pickupPortId: null, pickupPortName: null, dropoffPortId: null, dropoffPortName: null },
  estimates: { plannedRevenue: null, plannedCarrierCost: null },
  lotFullyPlated: false,
  plannedEndAt: null,
  ...overrides,
} as DispatchDetailPlanRow);

describe('useDispatchDetailPlan plate assignment vs assignment-status filter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([row(), row({ fulfillmentId: 102 })]));
    getDispatchZonesMock.mockResolvedValue({
      items: [
        { code: 'LACH_HUYEN', label: 'Lạch Huyện', sortOrder: 10 },
        { code: 'HAI_PHONG', label: 'Cảng Hải Phòng', sortOrder: 20 },
      ],
    });
    listZoneTruckPresenceMock.mockResolvedValue({
      date: '2026-08-20',
      zone: 'LACH_HUYEN',
      zoneLabel: 'Lạch Huyện',
      items: [],
    });
  });

  it('loads unfiltered by date by default (/dispatch parity)', async () => {
    renderPlanHook();

    await waitFor(() => expect(listDispatchDetailPlanRowsMock).toHaveBeenCalled());
    expect(listDispatchDetailPlanRowsMock).toHaveBeenCalledWith(expect.objectContaining({
      page: 1,
      limit: 50,
    }));
    // No transport-date filter is sent until the dispatcher picks a day.
    const call = listDispatchDetailPlanRowsMock.mock.calls[0][0];
    expect(call).not.toHaveProperty('date');
  });

  it('forwards the selected run-time range as HH:MM query values', async () => {
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => result.current.updateFilters({ hourFrom: '07:30', hourTo: '09:45' }));

    await waitFor(() => expect(listDispatchDetailPlanRowsMock).toHaveBeenLastCalledWith(expect.objectContaining({
      hourFrom: '07:30',
      hourTo: '09:45',
    })));
  });

  it('drops a row from the UNASSIGNED view once a plate is assigned to it', async () => {
    const { result } = renderPlanHook();

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.items).toHaveLength(2);

    // Simulate the dispatcher choosing "Chưa gán Biển số" in the filter bar.
    act(() => {
      result.current.updateFilters({ assignmentStatus: 'UNASSIGNED' });
    });
    await waitFor(() => expect(result.current.loading).toBe(false));

    assignDispatchDetailPlateMock.mockResolvedValue(assignmentResult('15C-167.31'));

    await act(async () => {
      await result.current.assignPlate(result.current.items[0], { truckId: 7 });
    });

    // The plated row no longer satisfies the filter and must leave the list.
    expect(result.current.items.map((item) => item.fulfillmentId)).toEqual([102]);
  });

  it('keeps the row in place when no assignment-status filter is active', async () => {
    const { result } = renderPlanHook();

    await waitFor(() => expect(result.current.loading).toBe(false));

    assignDispatchDetailPlateMock.mockResolvedValue(assignmentResult('15C-184.62'));

    await act(async () => {
      await result.current.assignPlate(result.current.items[0], { truckId: 8 });
    });

    expect(result.current.items).toHaveLength(2);
    expect(result.current.items[0].dispatch.assignedPlate).toBe('15C-184.62');
  });

  it('drops a row from the ASSIGNED view when its plate is cleared', async () => {
    const { result } = renderPlanHook();

    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => {
      result.current.updateFilters({ assignmentStatus: 'ASSIGNED' });
    });
    await waitFor(() => expect(result.current.loading).toBe(false));

    assignDispatchDetailPlateMock.mockResolvedValue(assignmentResult(null));

    await act(async () => {
      await result.current.assignPlate(result.current.items[0], { clear: true });
    });

    expect(result.current.items.map((item) => item.fulfillmentId)).toEqual([102]);
  });

  it('clears vehicle state when changing carrier and removes the row from the assigned view', async () => {
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([row({
      dispatch: { carrierType: 'OWN', carrierName: 'SilverSea', externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: '51C-123.45' },
    })]));
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.updateFilters({ assignmentStatus: 'ASSIGNED' }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    assignDispatchDetailCarrierMock.mockResolvedValue({
      fulfillmentId: 101, version: 4, carrierType: 'EXTERNAL', externalCarrierId: 77,
      carrierName: 'Nhà xe Việt', externalCarrierVehicleId: null, assignedPlate: null, lotFullyPlated: false,
    });

    await act(async () => {
      await result.current.assignCarrier(result.current.items[0], { carrierType: 'EXTERNAL', externalCarrierId: 77 });
    });

    expect(assignDispatchDetailCarrierMock).toHaveBeenCalledWith(101, { expectedVersion: 3, carrierType: 'EXTERNAL', externalCarrierId: 77 });
    expect(result.current.items).toEqual([]);
  });

  it('persists fee estimates and updates only the edited fulfillment row', async () => {
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    updateDispatchDetailEstimatesMock.mockResolvedValue({
      fulfillmentId: 101,
      version: 4,
      plannedRevenue: '2500000',
      plannedCarrierCost: '1900000',
    });

    await act(async () => {
      await result.current.updateEstimates(result.current.items[0], {
        plannedRevenue: 2_500_000,
        plannedCarrierCost: 1_900_000,
      });
    });

    expect(updateDispatchDetailEstimatesMock).toHaveBeenCalledWith(101, {
      expectedVersion: 3,
      plannedRevenue: 2_500_000,
      plannedCarrierCost: 1_900_000,
    });
    expect(result.current.items[0]).toMatchObject({
      version: 4,
      estimates: { plannedRevenue: '2500000', plannedCarrierCost: '1900000' },
    });
    expect(result.current.items[1]).toMatchObject({ version: 3, estimates: { plannedRevenue: null, plannedCarrierCost: null } });
  });

  it('replaces rows when moving between offset pages', async () => {
    listDispatchDetailPlanRowsMock
      .mockResolvedValueOnce(page([row({ fulfillmentId: 101 })], 51))
      .mockResolvedValueOnce(page([row({ fulfillmentId: 51 })], 51))
      .mockResolvedValueOnce(page([row({ fulfillmentId: 101 })], 51));

    const { result } = renderPlanHook();

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.page).toBe(1);
    expect(result.current.totalPages).toBe(2);
    expect(result.current.total).toBe(51);

    act(() => result.current.setPage(2));
    await waitFor(() => expect(result.current.page).toBe(2));
    expect(result.current.totalPages).toBe(2);
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(listDispatchDetailPlanRowsMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, limit: 50 }));
    expect(result.current.items.map((item) => item.fulfillmentId)).toEqual([51]);

    act(() => result.current.setPage(1));
    await waitFor(() => expect(result.current.page).toBe(1));
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(listDispatchDetailPlanRowsMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, limit: 50 }));
    expect(result.current.items.map((item) => item.fulfillmentId)).toEqual([101]);
  });

  it('forwards the zone filter to the rows query and the presence fetch', async () => {
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => result.current.updateFilters({ zone: 'HAI_PHONG' }));

    await waitFor(() => expect(listDispatchDetailPlanRowsMock).toHaveBeenLastCalledWith(expect.objectContaining({
      zone: 'HAI_PHONG',
    })));
    await waitFor(() => expect(listZoneTruckPresenceMock).toHaveBeenLastCalledWith(expect.objectContaining({
      zone: 'HAI_PHONG',
    })));
  });

  it('loads zone presence from the taxonomy and follows the viewing date', async () => {
    listZoneTruckPresenceMock.mockResolvedValue({
      date: '2026-08-21',
      zone: 'LACH_HUYEN',
      zoneLabel: 'Lạch Huyện',
      items: [{
        truckId: 7,
        plateNumber: '51C-123.45',
        evidence: [{ reason: 'D-1_DROP', date: '2026-08-20', containerNumber: 'MSCU1234567', portName: 'TC - HICT' }],
      }],
    });

    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // No zone filter set → presence follows the first active zone.
    await waitFor(() => expect(listZoneTruckPresenceMock).toHaveBeenCalledWith({ zone: 'LACH_HUYEN', date: undefined }));
    expect(result.current.presence?.zoneLabel).toBe('Lạch Huyện');
    expect(result.current.presence?.items[0]?.plateNumber).toBe('51C-123.45');

    // Presence refetches when the viewing date changes.
    act(() => result.current.updateFilters({ date: '2026-08-21' }));
    await waitFor(() => expect(listZoneTruckPresenceMock).toHaveBeenLastCalledWith({ zone: 'LACH_HUYEN', date: '2026-08-21' }));
  });
});

const { dispatchShipmentMock, updateCusShipmentContainerLineMock } = vi.hoisted(() => ({
  dispatchShipmentMock: vi.fn(),
  updateCusShipmentContainerLineMock: vi.fn(),
}));

vi.mock('../../../api/shipmentClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/shipmentClient')>();
  return {
    ...actual,
    dispatchShipment: dispatchShipmentMock,
    updateCusShipmentContainerLine: updateCusShipmentContainerLineMock,
  };
});

describe('useDispatchDetailPlan issueOrder (phát lệnh)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([row()], 1));
    getDispatchZonesMock.mockResolvedValue({ items: [] });
    listZoneTruckPresenceMock.mockResolvedValue({ date: '2026-08-20', zone: 'LACH_HUYEN', zoneLabel: 'Lạch Huyện', items: [] });
  });

  it('flips the row to DISPATCHED with the new trip on a successful issue', async () => {
    dispatchShipmentMock.mockResolvedValue({
      fulfillmentId: 101,
      version: 4,
      trip: {
        id: 55, version: 2, tripCode: 'TRP-202608-1', status: 'CREATED',
        plannedStartAt: '2026-08-30T01:00:00.000Z', plannedEndAt: '2026-08-30T05:00:00.000Z',
        carrierType: 'OWN', truckId: 154, trailerId: 2, driverId: 8,
        externalCarrierId: null, externalPlateNumber: null, externalDriverName: null, externalDriverPhone: null,
      },
      notification: { type: 'TRIP_DISPATCHED', deliveredInApp: true, pushAttempted: true },
      replayed: false,
    });
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.issueOrder(result.current.items[0], {
        plannedStartAt: '2026-08-30T01:00:00.000Z',
        plannedEndAt: '2026-08-30T05:00:00.000Z',
        endTimeConfirmed: true,
        carrierType: 'OWN',
        truckId: 154,
        driverId: 8,
      });
    });

    // The call carries the row's identity contract: shipment path param +
    // fulfillmentId + expectedVersion injected from the row's version.
    expect(dispatchShipmentMock).toHaveBeenCalledWith(11, expect.objectContaining({
      fulfillmentId: 101,
      expectedVersion: 3,
      truckId: 154,
      driverId: 8,
      carrierType: 'OWN',
    }));
    const item = result.current.items.find((r) => r.fulfillmentId === 101)!;
    expect(item.taskStatus).toBe('DISPATCHED');
    expect(item.dispatch.tripId).toBe(55);
    expect(item.dispatch.tripStatus).toBe('CREATED');
    expect(item.version).toBe(4);
    expect(result.current.assignmentError).toBeNull();
  });

  it('keeps the row unchanged on a 409 so a refused issue never reads as issued', async () => {
    dispatchShipmentMock.mockRejectedValue(Object.assign(new Error('conflict'), { status: 409 }));
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await expect(result.current.issueOrder(result.current.items[0], {
        plannedStartAt: '2026-08-30T01:00:00.000Z',
        plannedEndAt: '2026-08-30T05:00:00.000Z',
        endTimeConfirmed: true,
        carrierType: 'OWN',
        truckId: 154,
        driverId: 8,
      })).rejects.toBeTruthy();
    });

    const item = result.current.items.find((r) => r.fulfillmentId === 101)!;
    expect(item.taskStatus).toBe('READY');
    expect(item.dispatch.tripId).toBeUndefined();
    // Card 0610261732 — the banner carries whatever the backend said, so a
    // refusal is always explained. (The no-message fallback is pinned below.)
    expect(result.current.assignmentError).toBe('conflict');
  });

  // Card 0610261732 — the backend refuses a phát lệnh for many concrete,
  // un-retriable business reasons ("Trọng lượng hàng vượt quá tải trọng xe.",
  // "Container chưa có tuyến đường hợp lệ.", "Tác vụ đã bị hủy.", …). The
  // generic "reload" banner told the dispatcher that data had changed and to
  // reload — advice that cannot fix any of them and hides the actual cause
  // behind a page-level role=alert. savePlan already surfaces the ApiError
  // message; the issue path must not swallow it.
  it.each([
    { status: 409, message: 'Trọng lượng hàng vượt quá tải trọng xe.' },
    { status: 409, message: 'Container chưa có tuyến đường hợp lệ.' },
    { status: 409, message: 'Tác vụ đã bị hủy.' },
    { status: 409, message: 'Xe đầu kéo chưa có rơ-moóc khả dụng.' },
  ])('surfaces the backend refusal "$message" instead of a generic reload banner', async ({ status, message }) => {
    dispatchShipmentMock.mockRejectedValue(Object.assign(new Error(message), { status }));
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await expect(result.current.issueOrder(result.current.items[0], {
        plannedStartAt: '2026-08-30T01:00:00.000Z',
        plannedEndAt: '2026-08-30T05:00:00.000Z',
        endTimeConfirmed: true,
        carrierType: 'OWN',
        truckId: 154,
        driverId: 8,
      })).rejects.toBeTruthy();
    });

    // The banner names the real refusal — not "Dữ liệu đã thay đổi".
    expect(result.current.assignmentError).toBe(message);
    expect(result.current.assignmentError).not.toContain('tải lại');
    // A refused issue must never leave a success reading on the row.
    const item = result.current.items.find((r) => r.fulfillmentId === 101)!;
    expect(item.taskStatus).toBe('READY');
    expect(item.dispatch.tripId).toBeUndefined();
  });

  it('falls back to the reload banner only when a 409 carries no usable message', async () => {
    dispatchShipmentMock.mockRejectedValue(Object.assign(new Error(''), { status: 409 }));
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await expect(result.current.issueOrder(result.current.items[0], {
        plannedStartAt: '2026-08-30T01:00:00.000Z',
        plannedEndAt: '2026-08-30T05:00:00.000Z',
        endTimeConfirmed: true,
        carrierType: 'OWN',
        truckId: 154,
        driverId: 8,
      })).rejects.toBeTruthy();
    });

    expect(result.current.assignmentError).toBe('Dữ liệu đã thay đổi. Vui lòng tải lại.');
  });
});

// Card 0610261732 class sweep — the same "blanket reload banner hides the real
// refusal" defect lived in the sibling assign handlers. Each backend refuses
// with a concrete, actionable reason ("Lô hàng đã kết thúc, không thể gán
// biển số.", "Nhà xe không còn hiệu lực."); a "reload" banner cannot fix any of
// them. The row must also stay untouched on refusal.
describe('useDispatchDetailPlan assign refusals keep the backend reason (card 0610261732 sweep)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([row()], 1));
    getDispatchZonesMock.mockResolvedValue({ items: [] });
    listZoneTruckPresenceMock.mockResolvedValue({ date: '2026-08-20', zone: 'LACH_HUYEN', zoneLabel: 'Lạch Huyện', items: [] });
  });

  it.each([
    { reason: 'Lô hàng đã kết thúc, không thể gán biển số.' },
    { reason: 'CUS chưa gán nhà xe cho tác vụ này.' },
  ])('assignPlate surfaces "$reason" rather than a generic reload banner', async ({ reason }) => {
    assignDispatchDetailPlateMock.mockRejectedValue(Object.assign(new Error(reason), { status: 409 }));
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await expect(result.current.assignPlate(result.current.items[0], { truckId: 154 })).rejects.toBeTruthy();
    });

    expect(result.current.assignmentError).toBe(reason);
    const item = result.current.items.find((r) => r.fulfillmentId === 101)!;
    expect(item.dispatch.assignedPlate).toBeNull();
  });

  it.each([
    { reason: 'Lô hàng đã kết thúc, không thể đổi nhà xe.' },
    { reason: 'Không thể đổi nhà xe sau khi đã phát hành lệnh điều xe.' },
    { reason: 'Nhà xe không còn hiệu lực.' },
  ])('assignCarrier surfaces "$reason" rather than a generic reload banner', async ({ reason }) => {
    assignDispatchDetailCarrierMock.mockRejectedValue(Object.assign(new Error(reason), { status: 409 }));
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await expect(result.current.assignCarrier(result.current.items[0], { carrierType: 'OWN' })).rejects.toBeTruthy();
    });

    expect(result.current.assignmentError).toBe(reason);
  });

  it.each([
    { reason: 'Chuyến đã bị hủy.' },
    { reason: 'Chuyến chưa có biển số xe — bổ sung biển (Cập nhật biển số) trước khi hoàn thành.' },
    // FB-018: a 500 carries the server's Vietnamese cause (e.g. the dangling
    // supplier link that killed every completion attempt). The banner must
    // show that cause — the generic retry line read as flakiness and the
    // dispatcher just clicked again.
    { reason: 'Không tìm thấy nhà cung cấp #105 để chốt hạn thanh toán', status: 500 },
  ])('completeExternalTrip surfaces "$reason" rather than a generic reload banner', async ({ reason, status = 409 }) => {
    const dispatched = row({ taskStatus: 'DISPATCHED', dispatch: { ...row().dispatch, tripId: 55 } });
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([dispatched], 1));
    completeDispatchExternalTripMock.mockRejectedValue(Object.assign(new Error(reason), { status }));
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await expect(result.current.completeExternalTrip(result.current.items[0])).rejects.toBeTruthy();
    });
    expect(result.current.assignmentError).toBe(reason);
  });
});

// K2.45 — the close SURVIVES a broken carrier link (FB-018), so a completed
// trip can still leave the carrier's payment deadline ("hạn thanh toán")
// undeterminable. The reason must reach the screen: the close result carries
// it, and the grid says it out loud instead of closing silently.
describe('useDispatchDetailPlan completeExternalTrip — the payment-term reason is visible (K2.45)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getDispatchZonesMock.mockResolvedValue({ items: [] });
    listZoneTruckPresenceMock.mockResolvedValue({ date: '2026-08-20', zone: 'LACH_HUYEN', zoneLabel: 'Lạch Huyện', items: [] });
  });

  it('says the carrier payment deadline could not be determined', async () => {
    const reason = 'Chưa xác định hạn thanh toán: nhà xe chưa có nhà cung cấp liên kết.';
    const dispatched = row({ taskStatus: 'DISPATCHED', dispatch: { ...row().dispatch, tripId: 55 } });
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([dispatched], 1));
    completeDispatchExternalTripMock.mockResolvedValue({
      tripId: 55,
      tripCode: 'TRP-55',
      fulfillmentId: 101,
      status: 'COMPLETED',
      version: 4,
      completedAt: '2026-08-20T10:00:00.000Z',
      replayed: false,
      paymentTermWarning: reason,
    } as never);
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.completeExternalTrip(result.current.items[0]);
    });

    expect(toastMock).toHaveBeenCalledWith({ kind: 'warning', message: reason });
    // A succeeded close is not a refusal — no red banner for it.
    expect(result.current.assignmentError).toBeNull();
  });

  it('stays silent when the carrier payment deadline resolves', async () => {
    const dispatched = row({ taskStatus: 'DISPATCHED', dispatch: { ...row().dispatch, tripId: 55 } });
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([dispatched], 1));
    completeDispatchExternalTripMock.mockResolvedValue({
      tripId: 55,
      tripCode: 'TRP-55',
      fulfillmentId: 101,
      status: 'COMPLETED',
      version: 4,
      completedAt: '2026-08-20T10:00:00.000Z',
      replayed: false,
      paymentTermWarning: null,
    } as never);
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.completeExternalTrip(result.current.items[0]);
    });

    expect(toastMock).not.toHaveBeenCalled();
  });
});

describe('useDispatchDetailPlan plan-save error mapping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listDispatchDetailPlanRowsMock.mockReset().mockResolvedValue(page([row()], 1));
    getDispatchZonesMock.mockResolvedValue({ items: [] });
    listZoneTruckPresenceMock.mockResolvedValue({ date: '2026-08-20', zone: 'LACH_HUYEN', zoneLabel: 'Lạch Huyện', items: [] });
  });

  it.each([
    { outcome: 'success', savedEnd: '2026-08-20T06:00:00.000Z' },
    { outcome: 'failure', savedEnd: '2026-08-20T06:00:00.000Z' },
    { outcome: 'success', savedEnd: null },
    { outcome: 'failure', savedEnd: null },
  ])('QA-SESSION-SCHEDULE-01 keeps saved return time $savedEnd against stale refresh $outcome (DSP-FU-006)', async ({ outcome, savedEnd }) => {
    const previous = row({ plannedEndAt: '2026-08-20T02:00:00.000Z' });
    const updated = row({
      version: 4, shipmentVersion: 6, classification: 'SINGLE', isCombined: false,
      plannedEndAt: savedEnd,
      dispatch: { ...previous.dispatch, assignedPlate: '15C-167.31', assignedDriverName: 'Nguyễn Văn A' },
      notes: { ...previous.notes, vehicleNote: 'Kiểm tra seal' },
      lotFullyPlated: true,
    });
    const previousPage = { ...page([previous], 51), page: 2 };
    const updatedPage = { ...page([updated], 52), page: 2 };
    listDispatchDetailPlanRowsMock.mockResolvedValue(previousPage);
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.setPage(2));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let resolveOld!: (value: typeof previousPage) => void;
    let rejectOld!: (error: Error) => void;
    listDispatchDetailPlanRowsMock.mockImplementationOnce(() => new Promise((resolve, reject) => {
      resolveOld = resolve; rejectOld = reject;
    }));
    act(() => result.current.refresh());
    let resolveFresh!: (value: typeof updatedPage) => void;
    listDispatchDetailPlanRowsMock.mockImplementationOnce(() => new Promise((resolve) => { resolveFresh = resolve; }));
    updateDispatchDetailPlanMock.mockResolvedValue({
      fulfillmentId: 101, fulfillmentVersion: 4, shipmentId: 11, shipmentVersion: 6,
      classification: 'SINGLE', isCombined: false, operationalNotes: 'Kiểm tra seal',
      plannedEndAt: savedEnd,
      dispatch: { ...updated.dispatch, carrierType: 'OWN' }, estimates: updated.estimates, lotFullyPlated: true,
      driverNotified: false, driverHint: null, replayed: false,
    });

    await act(async () => {
      await result.current.savePlan(previous, { carrierType: 'OWN', truckId: 7, plannedRevenue: null, plannedCarrierCost: null, plannedEndAt: savedEnd });
    });
    expect(result.current.items).toEqual([updated]);
    await act(async () => {
      if (outcome === 'success') resolveOld(previousPage);
      else rejectOld(new Error('stale refresh failed'));
    });
    expect(result.current.items).toEqual([updated]);
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.page).toBe(2);
    expect(listDispatchDetailPlanRowsMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));

    await act(async () => resolveFresh(updatedPage));
    expect(result.current.items).toEqual([updated]);
    expect(result.current.total).toBe(52);
    expect(result.current.page).toBe(2);
  });

  it.each([
    { filter: 'UNASSIGNED' as const, before: null, after: '15C-167.31' },
    { filter: 'ASSIGNED' as const, before: '15C-167.31', after: null },
  ])('removes the atomically saved row when it no longer matches $filter and refreshes counts (DSP-FU-003)', async ({ filter, before, after }) => {
    const plannedRow = row({ dispatch: { ...row().dispatch, assignedPlate: before } });
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([plannedRow], 1));
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.updateFilters({ assignmentStatus: filter }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([], 0));
    updateDispatchDetailPlanMock.mockResolvedValue({
      fulfillmentId: 101, fulfillmentVersion: 4, shipmentId: 11, shipmentVersion: 6,
      classification: 'SINGLE', isCombined: false, operationalNotes: null,
      dispatch: { ...plannedRow.dispatch, carrierType: 'OWN', assignedPlate: after, assignedDriverName: after ? 'Nguyễn Văn A' : null },
      estimates: { plannedRevenue: null, plannedCarrierCost: null },
      plannedEndAt: null, lotFullyPlated: after != null, driverNotified: false, driverHint: null, replayed: false,
    });
    const countBeforeSave = listDispatchDetailPlanRowsMock.mock.calls.length;
    await act(async () => {
      await result.current.savePlan(plannedRow, {
        carrierType: 'OWN', plannedRevenue: null, plannedCarrierCost: null,
        ...(after ? { truckId: 7 } : { clearVehicle: true }),
      });
    });
    expect(result.current.items).toEqual([]);
    await waitFor(() => expect(listDispatchDetailPlanRowsMock.mock.calls.length).toBeGreaterThan(countBeforeSave));
    expect(result.current.total).toBe(0);
  });

  it('keeps the updated plate and driver visible without an assignment filter (DSP-FU-003)', async () => {
    const plannedRow = row();
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    updateDispatchDetailPlanMock.mockResolvedValue({
      fulfillmentId: 101, fulfillmentVersion: 4, shipmentId: 11, shipmentVersion: 6,
      classification: 'SINGLE', isCombined: false, operationalNotes: 'Kiểm tra seal',
      dispatch: { ...plannedRow.dispatch, carrierType: 'OWN', assignedPlate: '15C-167.31', assignedDriverName: 'Nguyễn Văn A' },
      estimates: { plannedRevenue: null, plannedCarrierCost: null },
      plannedEndAt: null, lotFullyPlated: true, driverNotified: false, driverHint: null, replayed: false,
    });
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([row({
      version: 4, shipmentVersion: 6,
      dispatch: { ...plannedRow.dispatch, assignedPlate: '15C-167.31', assignedDriverName: 'Nguyễn Văn A' },
      notes: { ...plannedRow.notes, vehicleNote: 'Kiểm tra seal' },
      lotFullyPlated: true,
    })], 1));
    await act(async () => {
      await result.current.savePlan(plannedRow, { carrierType: 'OWN', truckId: 7, plannedRevenue: null, plannedCarrierCost: null });
    });
    expect(result.current.items).toHaveLength(1);
    expect(result.current.items[0]).toMatchObject({
      version: 4, shipmentVersion: 6,
      dispatch: { assignedPlate: '15C-167.31', assignedDriverName: 'Nguyễn Văn A' },
      notes: { vehicleNote: 'Kiểm tra seal' },
    });
    expect(result.current.total).toBe(1);
  });

  it('surfaces the backend 409 message instead of a blanket reload banner', async () => {
    updateDispatchDetailPlanMock.mockRejectedValue(
      Object.assign(new Error('Lô hàng đã kết thúc, không thể lưu kế hoạch.'), { status: 409 }),
    );
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await expect(result.current.savePlan(result.current.items[0], {
        carrierType: 'OWN',
        plannedRevenue: null,
        plannedCarrierCost: null,
        classification: 'SINGLE',
        operationalNotes: 'Trả về; Di động',
      })).rejects.toBeTruthy();
    });

    expect(result.current.assignmentError).toBe('Lô hàng đã kết thúc, không thể lưu kế hoạch.');
  });

  it('falls back to the reload banner when a 409 carries no message', async () => {
    updateDispatchDetailPlanMock.mockRejectedValue(Object.assign(new Error(''), { status: 409 }));
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await expect(result.current.savePlan(result.current.items[0], {
        carrierType: 'OWN',
        plannedRevenue: null,
        plannedCarrierCost: null,
        classification: 'SINGLE',
        operationalNotes: 'Trả về; Di động',
      })).rejects.toBeTruthy();
    });

    expect(result.current.assignmentError).toBe('Dữ liệu đã thay đổi. Vui lòng tải lại.');
  });

  it('keeps the generic save-failure banner for non-409 failures', async () => {
    updateDispatchDetailPlanMock.mockRejectedValue(Object.assign(new Error('boom'), { status: 500 }));
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await expect(result.current.savePlan(result.current.items[0], {
        carrierType: 'OWN',
        plannedRevenue: null,
        plannedCarrierCost: null,
        classification: 'SINGLE',
        operationalNotes: 'Trả về; Di động',
      })).rejects.toBeTruthy();
    });

    expect(result.current.assignmentError).toBe('Không thể lưu kế hoạch. Vui lòng thử lại.');
  });
});

describe('useDispatchDetailPlan background refresh vs loading skeleton', () => {
  // The grid swaps to a skeleton while `loading` is true. A background
  // refresh (30s auto-refresh tick / manual refresh) must not flip it:
  // the skeleton unmounts the whole table including an open row editor,
  // silently discarding drafted changes (2026-09-09 dialog self-close).
  const deferredRow = () => ({
    ...row(),
    container: { containerNumber: 'MSCU9999999', containerTypeLabel: '40HC', cargoWeightKg: '1000.00' },
  });

  function deferredResponse() {
    let resolve!: (value: DispatchDetailPlanPage) => void;
    const promise = new Promise<DispatchDetailPlanPage>((res) => { resolve = res; });
    return { promise, resolve };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([row()], 1));
    getDispatchZonesMock.mockResolvedValue({ items: [] });
    listZoneTruckPresenceMock.mockResolvedValue({ date: '2026-08-20', zone: 'LACH_HUYEN', zoneLabel: 'Lạch Huyện', items: [] });
  });

  it('keeps loading false during a background refresh so the table stays mounted', async () => {
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    const pending = deferredResponse();
    listDispatchDetailPlanRowsMock.mockImplementationOnce(() => pending.promise);

    act(() => { result.current.refresh(); });
    // Fetch in flight, same view → no skeleton flip: the editor dialog and
    // its draft survive the background tick.
    expect(result.current.loading).toBe(false);
    await act(async () => {
      pending.resolve(page([deferredRow()], 1));
    });
    await waitFor(() => expect(result.current.items[0]?.container.containerNumber).toBe('MSCU9999999'));
    expect(result.current.loading).toBe(false);
  });

  it('still flips loading true on a real view change (filter edit)', async () => {
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    const pending = deferredResponse();
    listDispatchDetailPlanRowsMock.mockImplementationOnce(() => pending.promise);

    act(() => { result.current.updateFilters({ date: '2026-09-09' }); });
    expect(result.current.loading).toBe(true);
    await act(async () => {
      pending.resolve(page([deferredRow()], 1));
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
  });

  it('surfaces a visible error when a branch row carries no container id', async () => {
    // 2026-09-12 closing-row repro: the branch serializer dropped
    // shipmentContainerId and the editor click no-op'd invisibly.
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    const branchRow = {
      ...row(),
      fulfillmentId: null,
      shipmentContainerId: undefined,
    } as unknown as DispatchDetailPlanRow;

    await act(async () => {
      const outcome = await result.current.ensureFulfillment(branchRow);
      expect(outcome).toBeNull();
    });
    expect(result.current.assignmentError).toContain('không thể tạo tác vụ');
  });
});

// QA-001 (appointment minutes): run-time sorting orders by the full runAt
// timestamp — minutes decide within the same hour (the hour-int sort could
// not distinguish 20:30 from 20:45) — and rows with no time source sort
// last, matching the ?? 99 behaviour it replaces.
describe('useDispatchDetailPlan run-time sorting (QA-001)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getDispatchZonesMock.mockResolvedValue({ items: [] });
    listZoneTruckPresenceMock.mockResolvedValue({
      date: '2026-09-11',
      zone: 'LACH_HUYEN',
      zoneLabel: 'Lạch Huyện',
      items: [],
    });
  });

  it('orders same-hour rows by minutes from runAt and keeps time-less rows last', async () => {
    // Deliberately same-hour: 20:45 first, then a no-time row, then 20:30 —
    // the hour-int sort would leave this order untouched (all "hour 20").
    const late = row({ fulfillmentId: 201, time: { deliveryDate: '2026-09-11', runAt: '2026-09-11T13:45:00.000Z', runHour: 20 } });
    const noTime = row({ fulfillmentId: 203, time: { deliveryDate: '2026-09-11', runHour: null } });
    const early = row({ fulfillmentId: 202, time: { deliveryDate: '2026-09-11', runAt: '2026-09-11T13:30:00.000Z', runHour: 20 } });
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([late, noTime, early]));

    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => result.current.toggleSort('runHour'));
    expect(result.current.items.map((item) => item.fulfillmentId)).toEqual([202, 201, 203]);
  });

  it('second toggle flips to descending while time-less rows stay last', async () => {
    // Staging repro (QA-001 AC4): the second header click showed no visible
    // change — the old two-state toggle silently reverted to the server's
    // cargo-priority order. The flip must reverse the timed rows and keep the
    // unknown-time rows anchored at the bottom.
    const late = row({ fulfillmentId: 201, time: { deliveryDate: '2026-09-11', runAt: '2026-09-11T13:45:00.000Z', runHour: 20 } });
    const early = row({ fulfillmentId: 202, time: { deliveryDate: '2026-09-11', runAt: '2026-09-11T13:30:00.000Z', runHour: 20 } });
    const noTime = row({ fulfillmentId: 203, time: { deliveryDate: '2026-09-11', runHour: null } });
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([early, late, noTime]));

    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => result.current.toggleSort('runHour'));
    expect(result.current.items.map((item) => item.fulfillmentId)).toEqual([202, 201, 203]);

    act(() => result.current.toggleSort('runHour'));
    expect(result.current.sortDirection).toBe('desc');
    expect(result.current.items.map((item) => item.fulfillmentId)).toEqual([201, 202, 203]);
  });

  it('third toggle returns to the unsorted server order', async () => {
    const late = row({ fulfillmentId: 201, time: { deliveryDate: '2026-09-11', runAt: '2026-09-11T13:45:00.000Z', runHour: 20 } });
    const early = row({ fulfillmentId: 202, time: { deliveryDate: '2026-09-11', runAt: '2026-09-11T13:30:00.000Z', runHour: 20 } });
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([late, early]));

    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => result.current.toggleSort('runHour'));
    act(() => result.current.toggleSort('runHour'));
    act(() => result.current.toggleSort('runHour'));
    expect(result.current.sortKey).toBeNull();
    // Back to the server's row order (cargo priority), not a residual sort.
    expect(result.current.items.map((item) => item.fulfillmentId)).toEqual([201, 202]);
  });

  it('switching columns restarts the cycle at ascending', async () => {
    const a = row({ fulfillmentId: 201, customerRoute: { customerName: 'Công ty ABC', factoryName: null, deliveryPoint: 'Kho Bình Dương' }, time: { deliveryDate: '2026-09-11', runAt: '2026-09-11T13:45:00.000Z', runHour: 20 } });
    const b = row({ fulfillmentId: 202, customerRoute: { customerName: 'Công ty ABC', factoryName: null, deliveryPoint: 'Kho An Phú' }, time: { deliveryDate: '2026-09-11', runAt: '2026-09-11T13:30:00.000Z', runHour: 20 } });
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([a, b]));

    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    // Take the time column to descending, then pick the other column: the new
    // column must start ascending, not inherit the descending direction.
    act(() => result.current.toggleSort('runHour'));
    act(() => result.current.toggleSort('runHour'));
    expect(result.current.sortDirection).toBe('desc');
    act(() => result.current.toggleSort('deliveryPoint'));
    expect(result.current.sortKey).toBe('deliveryPoint');
    expect(result.current.sortDirection).toBe('asc');
    // Ascending delivery-point order: An Phú before Bình Dương (vi collation).
    expect(result.current.items.map((item) => item.fulfillmentId)).toEqual([202, 201]);
  });

  it('keeps merged LCL group members contiguous in both default and column-sorted views', async () => {
    const grp = {
      dimension: 'COST' as const,
      groupId: 'grp-sort-keep',
      memberCount: 2,
      actualTruckNo: '15C-888.88',
      billingTruckNo: null,
      vehicleClassCode: '3.5T',
      vehicleClassName: 'Xe 3.5 tấn',
    };
    const lot1 = row({
      fulfillmentId: 301,
      shipmentId: 301,
      cargoMode: 'LCL',
      fulfillmentType: 'LCL_SHIPMENT',
      customerRoute: { customerName: 'An Phát', factoryName: null, deliveryPoint: 'Kho A' },
      lcl: { packageCount: 2, packageType: 'PALLET', cargoVolumeCbm: '1.0', group: { ...grp, order: 1 } },
    });
    const mid = row({
      fulfillmentId: 302,
      shipmentId: 302,
      cargoMode: 'LCL',
      fulfillmentType: 'LCL_SHIPMENT',
      customerRoute: { customerName: 'Bình Minh', factoryName: null, deliveryPoint: 'Kho B' },
      lcl: { packageCount: 1, packageType: 'CARTON', cargoVolumeCbm: '0.5', group: null },
    });
    const lot2 = row({
      fulfillmentId: 303,
      shipmentId: 303,
      cargoMode: 'LCL',
      fulfillmentType: 'LCL_SHIPMENT',
      customerRoute: { customerName: 'Zeta Logistics', factoryName: null, deliveryPoint: 'Kho Z' },
      lcl: { packageCount: 3, packageType: 'PALLET', cargoVolumeCbm: '2.0', group: { ...grp, order: 2 } },
    });
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([lot2, mid, lot1]));

    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    // Default order clusters the group contiguously in 1 -> 2 order.
    expect(result.current.items.map((item) => item.fulfillmentId)).toEqual([301, 303, 302]);

    // Sorting by customer ascending anchors at An Phát and pulls Zeta right below it.
    act(() => result.current.toggleSort('customer'));
    expect(result.current.items.map((item) => item.fulfillmentId)).toEqual([301, 303, 302]);

    // Sorting descending anchors at Zeta and keeps the group contiguous (1 -> 2) ahead of Bình Minh.
    act(() => result.current.toggleSort('customer'));
    expect(result.current.items.map((item) => item.fulfillmentId)).toEqual([301, 303, 302]);
  });
});

describe('card 20260922_32 — topbar month scope actually filters', () => {
  it('initial mount seeds the inclusive month range into the query', async () => {
    monthState.month = 9; monthState.year = 2026;
    renderPlanHook();
    await waitFor(() => expect(listDispatchDetailPlanRowsMock).toHaveBeenCalled());
    const call = listDispatchDetailPlanRowsMock.mock.calls.at(-1)![0]!;
    expect(call.dateFrom).toBe('2026-09-01');
    expect(call.dateTo).toBe('2026-09-30');
    expect(call.date).toBeUndefined();
  });

  it('switching the topbar month rewrites the range and re-queries', async () => {
    monthState.month = 9; monthState.year = 2026;
    const { rerender } = renderPlanHook();
    await waitFor(() => expect(listDispatchDetailPlanRowsMock).toHaveBeenCalled());
    const callsBefore = listDispatchDetailPlanRowsMock.mock.calls.length;
    monthState.month = 8;
    rerender();
    await waitFor(() => expect(listDispatchDetailPlanRowsMock.mock.calls.length).toBeGreaterThan(callsBefore));
    const call = listDispatchDetailPlanRowsMock.mock.calls.at(-1)![0]!;
    expect(call.dateFrom).toBe('2026-08-01');
    expect(call.dateTo).toBe('2026-08-31');
  });

  it('the screen presets overwrite the month range (last writer wins)', async () => {
    monthState.month = 9; monthState.year = 2026;
    const { result } = renderPlanHook();
    await waitFor(() => expect(listDispatchDetailPlanRowsMock).toHaveBeenCalled());
    act(() => result.current.updateFilters({ date: '2026-09-22', dateFrom: '', dateTo: '' }));
    await waitFor(() => expect(listDispatchDetailPlanRowsMock).toHaveBeenCalled());
    const call = listDispatchDetailPlanRowsMock.mock.calls.at(-1)![0]!;
    expect(call.date).toBe('2026-09-22');
    expect(call.dateFrom).toBeUndefined();
    expect(call.dateTo).toBeUndefined();
  });
});

describe('card 20261008_3 — chip counts ride the grid response', () => {
  it('surfaces the fetched page union counts as assignmentStatusCounts (the chips read these)', async () => {
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([row()], 1, { UNASSIGNED: 4, AWAITING_PLATE: 1, ASSIGNED: 2 }));
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    // Full-set over the union of both branches (fulfillment + điều phối),
    // computed server-side per chip — equals what clicking each chip returns.
    expect(result.current.assignmentStatusCounts).toEqual({ UNASSIGNED: 4, AWAITING_PLATE: 1, ASSIGNED: 2 });
  });
});

describe('card 20261008_7 — period change re-numerals the chips consistently', () => {
  it('switching the topbar month refetches with the new range and the chips follow that response', async () => {
    monthState.month = 9; monthState.year = 2026;
    // Two period-scoped responses: September totals 7 (4 + 1 + 2), August
    // totals 4 (1 + 0 + 3) — the counts differ per period so stale numbers
    // would show.
    listDispatchDetailPlanRowsMock.mockImplementation(async (query) => page(
      [row()],
      query?.dateFrom === '2026-09-01' ? 7 : 4,
      query?.dateFrom === '2026-09-01'
        ? { UNASSIGNED: 4, AWAITING_PLATE: 1, ASSIGNED: 2 }
        : { UNASSIGNED: 1, AWAITING_PLATE: 0, ASSIGNED: 3 },
    ));
    const { result, rerender } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.assignmentStatusCounts).toEqual({ UNASSIGNED: 4, AWAITING_PLATE: 1, ASSIGNED: 2 });
    // Chips partition the fetched total — the consistency invariant the
    // server keeps by construction (same builder for rows and counts).
    expect(result.current.assignmentStatusCounts.UNASSIGNED
      + result.current.assignmentStatusCounts.AWAITING_PLATE
      + result.current.assignmentStatusCounts.ASSIGNED)
      .toBe(result.current.total);

    monthState.month = 8;
    rerender();
    await waitFor(() => expect(result.current.assignmentStatusCounts).toEqual({ UNASSIGNED: 1, AWAITING_PLATE: 0, ASSIGNED: 3 }));
    // The numbers came from the NEW period's query — the range rode the
    // request that re-numeraled the chips …
    const call = listDispatchDetailPlanRowsMock.mock.calls.at(-1)![0]!;
    expect(call.dateFrom).toBe('2026-08-01');
    expect(call.dateTo).toBe('2026-08-31');
    // … and the chips still partition that response's total.
    expect(result.current.total).toBe(4);
    expect(result.current.assignmentStatusCounts.UNASSIGNED + result.current.assignmentStatusCounts.ASSIGNED)
      .toBe(result.current.total);
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([row()]));
  });
});

/**
 * FB-014 (card 201026112500): a lot clicked on Kế hoạch Tổng quát lands on
 * this board through /dispatch-detail?q=<Số Bill/Booking>&date=<day>. The
 * deep link seeds the initial filter state ONCE — afterwards the filter bar
 * owns the state.
 */
describe('useDispatchDetailPlan FB-014 deep link seeding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The last plate/filter case above leaves the shared monthState on
    // August — restore the default topbar month these expectations quote.
    monthState.month = 9;
    monthState.year = 2026;
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([row()]));
    getDispatchZonesMock.mockResolvedValue({ items: [] });
    listZoneTruckPresenceMock.mockResolvedValue({ date: '2026-08-20', zone: 'LACH_HUYEN', zoneLabel: 'Lạch Huyện', items: [] });
  });

  function renderAtUrl(search: string) {
    return renderHook(() => useDispatchDetailPlan(), {
      wrapper: ({ children }) => (
        <MemoryRouter initialEntries={[`/dispatch-detail${search}`]}>{children}</MemoryRouter>
      ),
    });
  }

  it('seeds q + single-day scope from the deep link and drops the month bounds', async () => {
    renderAtUrl('?q=BL-2026-001&date=2026-08-20');
    await waitFor(() => expect(listDispatchDetailPlanRowsMock).toHaveBeenCalled());
    const call = listDispatchDetailPlanRowsMock.mock.calls[0][0]!;
    expect(call.q).toBe('BL-2026-001');
    expect(call.date).toBe('2026-08-20');
    // The topbar-month range would exclude the lot on another month — the
    // deep link replaces it with its own day scope.
    expect(call).not.toHaveProperty('dateFrom');
    expect(call).not.toHaveProperty('dateTo');
  });

  it('seeds q alone when the deep link carries no date (board month scope applies)', async () => {
    renderAtUrl('?q=BOOK-9');
    await waitFor(() => expect(listDispatchDetailPlanRowsMock).toHaveBeenCalled());
    const call = listDispatchDetailPlanRowsMock.mock.calls[0][0]!;
    expect(call.q).toBe('BOOK-9');
    expect(call).not.toHaveProperty('date');
    expect(call.dateFrom).toBe('2026-09-01');
    expect(call.dateTo).toBe('2026-09-30');
  });

  it('an unparseable date param is ignored (no crash, default scope)', async () => {
    renderAtUrl('?q=BL-2026-001&date=yesterday');
    await waitFor(() => expect(listDispatchDetailPlanRowsMock).toHaveBeenCalled());
    const call = listDispatchDetailPlanRowsMock.mock.calls[0][0]!;
    expect(call.q).toBe('BL-2026-001');
    expect(call).not.toHaveProperty('date');
    expect(call.dateFrom).toBe('2026-09-01');
  });

  it('no params = the pre-FB-014 default (month bounds, no q)', async () => {
    renderAtUrl('');
    await waitFor(() => expect(listDispatchDetailPlanRowsMock).toHaveBeenCalled());
    const call = listDispatchDetailPlanRowsMock.mock.calls[0][0]!;
    expect(call).not.toHaveProperty('q');
    expect(call.dateFrom).toBe('2026-09-01');
    expect(call.dateTo).toBe('2026-09-30');
  });
});

describe('SIL-473 — savePlan sequences the Giờ điều vận appointment write (DIS-05 theo SIL-80)', () => {
  const plannedResult = {
    fulfillmentId: 101, fulfillmentVersion: 4, shipmentId: 11, shipmentVersion: 6,
    classification: 'SINGLE' as const, isCombined: false, operationalNotes: null,
    plannedEndAt: null,
    dispatch: { carrierType: 'OWN' as const, carrierName: 'SilverSea', externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: '15C-167.31' },
    estimates: { plannedRevenue: null, plannedCarrierCost: null },
    lotFullyPlated: false, driverNotified: false, driverHint: null, replayed: false,
  };
  const planBody = { carrierType: 'OWN' as const, plannedRevenue: null, plannedCarrierCost: null };

  beforeEach(() => {
    vi.clearAllMocks();
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([row({ shipmentContainerId: 777 })]));
    updateDispatchDetailPlanMock.mockResolvedValue(plannedResult);
    updateCusShipmentContainerLineMock.mockResolvedValue({ line: {} as never });
  });

  it('writes the edited appointment through the cus-workspace line command on the plan save returned shipmentVersion', async () => {
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    // The post-save refetch hangs — the assertion observes the optimistic
    // row patch, not the refetched page.
    listDispatchDetailPlanRowsMock.mockImplementation(() => new Promise(() => {}));

    await act(async () => {
      await result.current.savePlan(result.current.items[0], {
        ...planBody,
        customerAppointmentAt: '2026-10-26T07:00:00.000Z',
      });
    });

    // SIL-1539 — the plan PATCH carries the declared hour so the save's
    // rig-overlap gates judge it (the line write below stays the
    // persistence authority on the plan save's returned shipmentVersion).
    const planCall = updateDispatchDetailPlanMock.mock.calls[0]![1] as Record<string, unknown>;
    expect(planCall.customerAppointmentAt).toBe('2026-10-26T07:00:00.000Z');
    expect(updateCusShipmentContainerLineMock).toHaveBeenCalledTimes(1);
    expect(updateCusShipmentContainerLineMock).toHaveBeenCalledWith(11, 777, {
      expectedShipmentVersion: 6,
      customerAppointmentAt: '2026-10-26T07:00:00.000Z',
    });
    // The written instant lands on the row immediately — the schedule column
    // and a dialog reopen read the saved value even before the refetch lands.
    expect(result.current.items[0]?.time.runAt).toBe('2026-10-26T07:00:00.000Z');
  });

  it('skips the appointment write when the save body omits the key — omit = untouched', async () => {
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.savePlan(result.current.items[0], { ...planBody });
    });

    expect(updateCusShipmentContainerLineMock).not.toHaveBeenCalled();
  });

  it('skips the appointment write on rows without a container line (LCL lots)', async () => {
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([row({ shipmentContainerId: null, cargoMode: 'LCL', fulfillmentType: 'LCL_SHIPMENT' })]));
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.savePlan(result.current.items[0], {
        ...planBody,
        customerAppointmentAt: '2026-10-26T07:00:00.000Z',
      });
    });

    expect(updateCusShipmentContainerLineMock).not.toHaveBeenCalled();
  });

  it('surfaces the server refusal and keeps the plan-save versions patched so a retry cannot 409', async () => {
    updateCusShipmentContainerLineMock.mockRejectedValue(
      Object.assign(new Error('Container đã gắn chuyến xe (TRP-9). Vui lòng đổi lịch trên chuyến xe hoặc gỡ phân xe trước khi sửa.'), { status: 409 }),
    );
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await expect(result.current.savePlan(result.current.items[0], {
        ...planBody,
        customerAppointmentAt: '2026-10-26T07:00:00.000Z',
      })).rejects.toBeTruthy();
    });

    expect(result.current.assignmentError).toBe('Container đã gắn chuyến xe (TRP-9). Vui lòng đổi lịch trên chuyến xe hoặc gỡ phân xe trước khi sửa.');
    // The plan write DID commit — the row carries its fresh versions, so the
    // dialog's retry runs a no-op plan save and re-attempts only the schedule.
    expect(result.current.items[0]?.version).toBe(4);
    expect(result.current.items[0]?.shipmentVersion).toBe(6);
  });
});

describe('SIL-644 (id 749) — savePlan sequences the cargo-weight line write', () => {
  const plannedResult = {
    fulfillmentId: 101, fulfillmentVersion: 4, shipmentId: 11, shipmentVersion: 6,
    classification: 'SINGLE' as const, isCombined: false, operationalNotes: null,
    plannedEndAt: null,
    dispatch: { carrierType: 'OWN' as const, carrierName: 'SilverSea', externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: '15C-167.31' },
    estimates: { plannedRevenue: null, plannedCarrierCost: null },
    lotFullyPlated: false, driverNotified: false, driverHint: null, replayed: false,
  };
  const planBody = { carrierType: 'OWN' as const, plannedRevenue: null, plannedCarrierCost: null };

  beforeEach(() => {
    vi.clearAllMocks();
    listDispatchDetailPlanRowsMock.mockResolvedValue(page([row({ shipmentContainerId: 777, container: { containerNumber: 'MSCU1234567', containerTypeLabel: '40HC', cargoWeightKg: null } })]));
    updateDispatchDetailPlanMock.mockResolvedValue(plannedResult);
    // Wire shape: the line result carries raw.cargoWeightKg (the canonical
    // decimal string the row patch reads back).
    updateCusShipmentContainerLineMock.mockResolvedValue({ line: { shipmentVersion: 7, raw: { cargoWeightKg: '20000.00' } } as never });
  });

  it('writes an edited weight through the cus-workspace line command (cargoWeightKg wire key) and patches the row', async () => {
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    // Freeze the post-save refetch — the assertion reads the optimistic patch.
    listDispatchDetailPlanRowsMock.mockImplementation(() => new Promise(() => {}));

    await act(async () => {
      await result.current.savePlan(result.current.items[0], {
        ...planBody,
        containerCargoWeightKg: 20000,
      });
    });

    // The strict plan schema must never see the weight key.
    const planCall = updateDispatchDetailPlanMock.mock.calls[0]![1] as Record<string, unknown>;
    expect('containerCargoWeightKg' in planCall).toBe(false);
    expect('cargoWeightKg' in planCall).toBe(false);
    expect(updateCusShipmentContainerLineMock).toHaveBeenCalledTimes(1);
    expect(updateCusShipmentContainerLineMock).toHaveBeenCalledWith(11, 777, {
      expectedShipmentVersion: 6,
      cargoWeightKg: '20000',
    });
    // The row reads the saved weight immediately (the grid's container cell +
    // a dialog reopen must not show the stale empty value).
    expect(result.current.items[0]?.container.cargoWeightKg).toBe('20000.00');
  });

  it('merges weight + appointment into ONE line write when both are touched (one version bump)', async () => {
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));
    // Freeze the post-save refetch — the assertion reads the optimistic patch.
    listDispatchDetailPlanRowsMock.mockImplementation(() => new Promise(() => {}));

    await act(async () => {
      await result.current.savePlan(result.current.items[0], {
        ...planBody,
        customerAppointmentAt: '2026-10-26T07:00:00.000Z',
        containerCargoWeightKg: 20000,
      });
    });

    expect(updateCusShipmentContainerLineMock).toHaveBeenCalledTimes(1);
    expect(updateCusShipmentContainerLineMock).toHaveBeenCalledWith(11, 777, {
      expectedShipmentVersion: 6,
      customerAppointmentAt: '2026-10-26T07:00:00.000Z',
      cargoWeightKg: '20000',
    });
    expect(result.current.items[0]?.time.runAt).toBe('2026-10-26T07:00:00.000Z');
    expect(result.current.items[0]?.container.cargoWeightKg).toBe('20000.00');
  });

  it('null clears the weight (clear is a write, not an omit)', async () => {
    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.savePlan(result.current.items[0], {
        ...planBody,
        containerCargoWeightKg: null,
      });
    });

    expect(updateCusShipmentContainerLineMock).toHaveBeenCalledWith(11, 777, {
      expectedShipmentVersion: 6,
      cargoWeightKg: null,
    });
  });
});

describe('SIL-638 TC6.2 (id 742) — soft weight warning contract (KEP_WEIGHT_WARNING)', () => {
  const KEP_WARNING = 'Tổng tải trọng hàng ước tính có thể vượt tải trọng cho phép của phương tiện, Điều vận vui lòng kiểm tra lại';

  it('savePlan intercepts KEP_WEIGHT_WARNING and provides confirm callback with kepWeightWarningConfirmed: true', async () => {
    updateDispatchDetailPlanMock.mockRejectedValueOnce(
      Object.assign(new Error(KEP_WARNING), { status: 409, raw: { code: 'KEP_WEIGHT_WARNING' } }),
    );

    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await expect(
        result.current.savePlan(result.current.items[0], { carrierType: 'OWN', plannedRevenue: null, plannedCarrierCost: null }),
      ).rejects.toBeTruthy();
    });

    expect(result.current.assignmentError).toBe(KEP_WARNING);
    expect(result.current.pendingWeightWarning).not.toBeNull();
    expect(result.current.pendingWeightWarning?.message).toBe(KEP_WARNING);

    // Mock successful retry
    updateDispatchDetailPlanMock.mockResolvedValueOnce({
      fulfillmentId: 101, fulfillmentVersion: 4, shipmentId: 11, shipmentVersion: 6,
      classification: 'SINGLE', isCombined: false, operationalNotes: null,
      plannedEndAt: null,
      dispatch: { carrierType: 'OWN', carrierName: 'SilverSea', externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: '15C-167.31' },
      estimates: { plannedRevenue: null, plannedCarrierCost: null },
      lotFullyPlated: false, driverNotified: false, driverHint: null, replayed: false,
    });

    await act(async () => {
      await result.current.pendingWeightWarning?.confirm();
    });

    expect(updateDispatchDetailPlanMock).toHaveBeenLastCalledWith(101, expect.objectContaining({
      kepWeightWarningConfirmed: true,
    }));
    expect(result.current.pendingWeightWarning).toBeNull();
    expect(result.current.assignmentError).toBeNull();
  });

  it('issueOrder intercepts KEP_WEIGHT_WARNING and provides confirm callback with kepWeightWarningConfirmed: true', async () => {
    dispatchShipmentMock.mockRejectedValueOnce(
      Object.assign(new Error(KEP_WARNING), { status: 409, raw: { code: 'KEP_WEIGHT_WARNING' } }),
    );

    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await expect(
        result.current.issueOrder(result.current.items[0], {
          plannedStartAt: '2026-08-30T01:00:00.000Z',
          plannedEndAt: '2026-08-30T05:00:00.000Z',
          endTimeConfirmed: true,
          carrierType: 'OWN',
          truckId: 154,
          driverId: 8,
        }),
      ).rejects.toBeTruthy();
    });

    expect(result.current.assignmentError).toBe(KEP_WARNING);
    expect(result.current.pendingWeightWarning).not.toBeNull();

    // Mock successful retry
    dispatchShipmentMock.mockResolvedValueOnce({
      fulfillmentId: 101,
      version: 4,
      trip: {
        id: 55, version: 2, tripCode: 'TRP-202608-1', status: 'CREATED',
        plannedStartAt: '2026-08-30T01:00:00.000Z', plannedEndAt: '2026-08-30T05:00:00.000Z',
        carrierType: 'OWN',
      },
    });

    await act(async () => {
      await result.current.pendingWeightWarning?.confirm();
    });

    expect(dispatchShipmentMock).toHaveBeenLastCalledWith(11, expect.objectContaining({
      kepWeightWarningConfirmed: true,
    }));
    expect(result.current.pendingWeightWarning).toBeNull();
  });

  it('cancel clears the pendingWeightWarning without re-submitting', async () => {
    dispatchShipmentMock.mockRejectedValueOnce(
      Object.assign(new Error(KEP_WARNING), { status: 409, raw: { code: 'KEP_WEIGHT_WARNING' } }),
    );

    const { result } = renderPlanHook();
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await expect(
        result.current.issueOrder(result.current.items[0], {
          plannedStartAt: '2026-08-30T01:00:00.000Z',
          plannedEndAt: '2026-08-30T05:00:00.000Z',
          endTimeConfirmed: true,
          carrierType: 'OWN',
          truckId: 154,
          driverId: 8,
        }),
      ).rejects.toBeTruthy();
    });

    expect(result.current.pendingWeightWarning).not.toBeNull();

    act(() => {
      result.current.pendingWeightWarning?.cancel();
    });

    expect(result.current.pendingWeightWarning).toBeNull();
    expect(result.current.assignmentError).toBeNull();
  });
});
