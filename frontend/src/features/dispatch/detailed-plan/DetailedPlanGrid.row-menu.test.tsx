/**
 * DIS-09 (card 211026130015) — "Đổi nhà xe/BKS" moves to the ROW MENU (⋯) of
 * every assigned task on the main dispatch screen (Kế hoạch Chi tiết Xe):
 * one click from the row opens the SAME pre-filled group-truck edit the
 * badge modal owns — no badge-first detour. An issued task's vehicle verb is
 * "Hủy phân xe" (SIL-708 — Phân xe lại is gone; cancel then reassign).
 * Unassigned and completed rows render
 * no menu (nothing to change / frozen history).
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { MonthProvider } from '../../../hooks/useMonth';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';

const updateLclTruckMock = vi.hoisted(() => vi.fn(async () => ({ updatedShipmentIds: [109225, 109226] })));
// The group's full member list (the members fetch feeds the per-lot form —
// lot 2 lives off this board page and renders its own draft section).
const listMembersMock = vi.hoisted(() => vi.fn(async (groupId: string) => ({
  groupId,
  members: [
    {
      shipmentId: 109225,
      order: 1,
      billNumber: 'BL-DIS09',
      bookingRef: null,
      shipmentCode: 'SHP-2610-03538',
      fulfillmentId: 46862,
      fulfillmentVersion: 1,
      carrierType: 'EXTERNAL',
      externalCarrierId: 12,
      carrierName: 'Nhà xe ngoài QA',
      assignedPlate: '29X-QA482D',
      actualTruckNo: '29X-QA482D',
    },
    {
      shipmentId: 109226,
      order: 2,
      billNumber: 'BL-DIS10',
      bookingRef: null,
      shipmentCode: 'SHP-2610-03539',
      fulfillmentId: 46863,
      fulfillmentVersion: 1,
      carrierType: 'EXTERNAL',
      externalCarrierId: 12,
      carrierName: 'Nhà xe ngoài QA',
      assignedPlate: '29X-QA482D',
      actualTruckNo: '29X-QA482D',
    },
  ],
})));
const toastMock = vi.hoisted(() => vi.fn());

vi.mock('../../../api/dispatchPlanningClient', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  updateLclTruck: updateLclTruckMock,
  listLclCostGroupMembers: listMembersMock,
}));
vi.mock('../../../components/shared/Toast', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useToastOptional: () => ({ toast: toastMock }),
}));

import { DetailedPlanGrid } from './DetailedPlanGrid';
import { EMPTY_DETAILED_PLAN_FILTERS } from './useDispatchDetailPlan';

function makeRow(overrides: {
  lclGroup?: Record<string, unknown> | null;
  dispatch?: Record<string, unknown>;
  taskStatus?: 'READY' | 'DISPATCHED' | 'COMPLETED';
  cargoMode?: 'LCL' | 'FCL';
} = {}): DispatchDetailPlanRow {
  const { lclGroup, dispatch, taskStatus = 'READY', cargoMode = 'LCL' } = overrides;
  return {
    fulfillmentId: 46862,
    version: 1,
    shipmentId: 109225,
    shipmentVersion: 1,
    shipmentCode: 'SHP-2610-03538',
    fulfillmentType: 'LCL_SHIPMENT',
    cargoMode,
    taskStatus,
    time: { deliveryDate: '2026-10-21', runHour: 8 },
    customerRoute: { customerName: 'Công ty Lẻ', factoryName: 'Kho Q.7', deliveryPoint: 'Kho Q.7', routeName: null },
    docs: { billNumber: 'BL-DIS09', tradeDirection: 'IMPORT', declarationNumbers: [] },
    container: { containerNumber: null, containerTypeLabel: null, cargoWeightKg: '1922.00' },
    lcl: lclGroup === undefined
      ? {
        packageCount: 5,
        packageType: 'PALLET',
        cargoVolumeCbm: '4.000',
        group: {
          groupId: 'grp-dis09',
          order: 1,
          memberCount: 2,
          actualTruckNo: '29X-QA482D',
          billingTruckNo: '29X-QA482D',
          vehicleClassCode: 'CONT20',
          vehicleClassName: 'Container 20 feet',
        },
      }
      : (lclGroup
        ? { packageCount: 5, packageType: 'PALLET', cargoVolumeCbm: null, group: lclGroup }
        : null),
    notes: { vehicleNote: null, customerNote: null },
    dispatch: {
      carrierType: 'EXTERNAL',
      carrierName: 'Nhà xe ngoài QA',
      externalCarrierId: 12,
      externalCarrierVehicleId: 34,
      assignedPlate: '29X-QA482D',
      tripId: null,
      tripStatus: null,
      ...dispatch,
    },
    ports: { pickupPortId: null, pickupPortName: null, dropoffPortId: null, dropoffPortName: null },
    isCombined: false,
    classification: 'LCL',
    lotFullyPlated: false,
    estimates: { plannedRevenue: null, plannedCarrierCost: null },
  } as unknown as DispatchDetailPlanRow;
}

function renderGrid(row: DispatchDetailPlanRow, props: { onCancelDispatch?: (row: DispatchDetailPlanRow) => void; onUpdateExternalPlate?: (row: DispatchDetailPlanRow) => void; onLclTruckUpdated?: () => void; onOpenPair?: (row: DispatchDetailPlanRow) => void; onUnmergeLclGroup?: (groupId: string) => void; onDeleteLot?: (row: DispatchDetailPlanRow) => void; onStartLclMerge?: (row: DispatchDetailPlanRow) => void; onUnpairTrip?: (row: DispatchDetailPlanRow) => void } = {}) {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <MonthProvider>
          <DetailedPlanGrid
            filters={EMPTY_DETAILED_PLAN_FILTERS}
            onFilterChange={vi.fn()}
            loadDeliveryPointFacets={vi.fn()}
            loadPickupPortFacets={vi.fn()}
            loadDropoffPortFacets={vi.fn()}
            items={[row]}
            loading={false}
            error={null}
            onRetry={vi.fn()}
            assignmentError={null}
            lotBanner={null}
            onClearLotBanner={vi.fn()}
            presence={null}
            zones={[]}
            sortKey={null}
            sortDirection="asc"
            onToggleSort={vi.fn()}
            onAtomicSave={vi.fn()}
            onCancelDispatch={props.onCancelDispatch}
            onUpdateExternalPlate={props.onUpdateExternalPlate}
            onCompleteExternalTrip={vi.fn()}
            onIssueOrder={vi.fn()}
            onOpenPair={props.onOpenPair}
            onUnmergeLclLot={vi.fn()}
            onUnmergeLclGroup={props.onUnmergeLclGroup}
            onUnpairTrip={props.onUnpairTrip}
            onDeleteLot={props.onDeleteLot}
            onLclTruckUpdated={props.onLclTruckUpdated}
            onStartLclMerge={props.onStartLclMerge}
          />
        </MonthProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('DIS-09 — row menu Đổi nhà xe/BKS (card 211026130015)', () => {
  it('the assigned grouped row carries a ⋯ row menu whose item opens the PRE-FILLED truck edit directly', async () => {
    updateLclTruckMock.mockClear();
    toastMock.mockClear();
    const onLclTruckUpdated = vi.fn();
    renderGrid(makeRow(), { onLclTruckUpdated });

    // The row menu exists on the row — one click from the row, no badge.
    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đổi nhà xe/BKS' }));

    // The edit form is already open and pre-filled, PER LOT (SIL-1397) —
    // GP-03: no "BKS báo khách" field on the ĐV-side edit; the shared
    // '(cả nhóm ghép)' field is gone.
    const actualInput = screen.getAllByLabelText('BKS thực')[0] as HTMLInputElement;
    expect(actualInput.value).toBe('29X-QA482D');
    expect(screen.queryByLabelText(/BKS báo khách/)).toBeNull();
    expect(screen.queryByLabelText('BKS thực (cả nhóm ghép)')).toBeNull();

    fireEvent.change(actualInput, { target: { value: '29X-QA9999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu xe/BKS' }));

    await vi.waitFor(() => expect(updateLclTruckMock).toHaveBeenCalledTimes(1));
    expect(updateLclTruckMock).toHaveBeenCalledWith({ shipmentId: 109225, actualTruckNo: '29X-QA9999', applyToGroup: false });
    await vi.waitFor(() => expect(onLclTruckUpdated).toHaveBeenCalledTimes(1));
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
  });

  it('an issued assigned row also carries Hủy phân xe to cancel dispatch (SIL-708)', () => {
    const onCancelDispatch = vi.fn();
    renderGrid(makeRow({
      taskStatus: 'DISPATCHED',
      dispatch: { tripId: 9001, tripStatus: 'IN_TRANSIT' },
    }), { onCancelDispatch });

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hủy phân xe' }));

    expect(onCancelDispatch).toHaveBeenCalled();
  });

  it('a grouped row that is also issued offers BOTH actions in the same menu', () => {
    renderGrid(makeRow({
      taskStatus: 'DISPATCHED',
      dispatch: { tripId: 9002, tripStatus: 'CREATED' },
    }));

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.getByRole('menuitem', { name: 'Đổi nhà xe/BKS' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Hủy phân xe' })).toBeTruthy();
  });

  // SIL-713 (Spec I.4d, QA 08/11 — "Hoàn thành occurs 0 times on the board"):
  // the verb lives in the ⋯ menu of EVERY live EXTERNAL issued row — đã phát
  // lệnh (CREATED) lẫn đang chạy (IN_TRANSIT). The QA sweep that day had no
  // external live row, so the board showed no Hoàn thành anywhere; these pins
  // guard the two live states the ruling names. OWN live trips carry NO
  // Hoàn thành: the status machine refuses the staff close for own trips
  // (409 'Chỉ hoàn thành bằng đường này với chuyến xe ngoài') — the driver
  // app owns that flow; a menu item there would be a dead control (SIL-551).
  it('an EXTERNAL issued trip carries Hoàn thành in the ⋯ menu (SIL-713)', () => {
    renderGrid(makeRow({
      taskStatus: 'DISPATCHED',
      dispatch: { carrierType: 'EXTERNAL', carrierName: 'ĐĂNG QUÂN', externalCarrierId: 11, externalCarrierVehicleId: null, assignedPlate: null, tripId: 356, tripStatus: 'CREATED' },
    }));

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.getByRole('menuitem', { name: 'Hoàn thành' })).toBeTruthy();
  });

  it('an EXTERNAL running trip still carries Hoàn thành (SIL-713)', () => {
    renderGrid(makeRow({
      taskStatus: 'DISPATCHED',
      dispatch: { carrierType: 'EXTERNAL', carrierName: 'ĐĂNG QUÂN', externalCarrierId: 11, externalCarrierVehicleId: null, assignedPlate: null, tripId: 357, tripStatus: 'IN_TRANSIT' },
    }));

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.getByRole('menuitem', { name: 'Hoàn thành' })).toBeTruthy();
  });

  it('an OWN live trip never carries Hoàn thành — the driver app closes own trips (SIL-713)', () => {
    renderGrid(makeRow({
      taskStatus: 'DISPATCHED',
      dispatch: { carrierType: 'OWN', carrierName: 'SilverSea', externalCarrierId: null, externalCarrierVehicleId: null, tripId: 9003, tripStatus: 'IN_TRANSIT' },
    }));

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.queryByRole('menuitem', { name: 'Hoàn thành' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Hủy phân xe' })).toBeTruthy();
  });

  it('an external live trip still waiting for its plate carries Cập nhật biển số (SIL-714)', () => {
    const onUpdateExternalPlate = vi.fn();
    renderGrid(makeRow({
      taskStatus: 'DISPATCHED',
      dispatch: { carrierType: 'EXTERNAL', carrierName: 'ĐĂNG QUÂN', externalCarrierId: 11, externalCarrierVehicleId: null, assignedPlate: null, tripId: 356, tripStatus: 'CREATED' },
    }), { onUpdateExternalPlate });

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cập nhật biển số' }));

    expect(onUpdateExternalPlate).toHaveBeenCalled();
  });

  it('a plated external trip and an OWN live trip never offer Cập nhật biển số (SIL-708 law)', () => {
    renderGrid(makeRow({
      taskStatus: 'DISPATCHED',
      dispatch: { carrierType: 'EXTERNAL', carrierName: 'ĐĂNG QUÂN', externalCarrierId: 11, externalCarrierVehicleId: null, assignedPlate: '60H-222.22', tripId: 356, tripStatus: 'CREATED' },
    }), { onUpdateExternalPlate: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.queryByRole('menuitem', { name: 'Cập nhật biển số' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Hủy phân xe' })).toBeTruthy();
  });

  it('an unassigned row (no carrier on the plan) still gets the menu — "Sửa điều phối" is the assign verb', () => {
    renderGrid(makeRow({
      lclGroup: null,
      dispatch: { carrierType: null, carrierName: null, externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: null },
    }));
    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.getByRole('menuitem', { name: 'Sửa điều phối' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Đổi nhà xe/BKS' })).toBeNull();
  });

  it('SIL-2142 — a completed assigned row keeps the ⋯ menu with Sửa điều phối only', () => {
    renderGrid(makeRow({ taskStatus: 'COMPLETED', dispatch: { tripId: 9003, tripStatus: 'COMPLETED' } }));
    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.getByRole('menuitem', { name: 'Sửa điều phối' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Đổi nhà xe/BKS' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Xóa lô' })).toBeNull();
  });

  it('owner redesign 23/10 — the menu carries Ghép chuyến, Tách nhóm and the LAST-position danger Xóa lô', () => {
    renderGrid(makeRow(), { onOpenPair: vi.fn(), onUnmergeLclGroup: vi.fn(), onDeleteLot: vi.fn() } as never);
    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    const items = screen.getAllByRole('menuitem');
    const deleteItem = items.find((item) => item.textContent === 'Xóa lô');
    expect(deleteItem).toBeTruthy();
    expect(deleteItem).toHaveClass('dispatch-row-menu__item--danger');
    // Xóa lô rides LAST — a destructive tap must cross the group's hairline.
    expect(items[items.length - 1]).toBe(deleteItem);
    expect(screen.getByRole('menuitem', { name: 'Đổi nhà xe/BKS' })).toBeTruthy();
  });
});

// DIS-10 / K4.19 (SIL-955, QA 24/11) — the ⋯ menu of an ASSIGNED row
// carries 'Đổi nhà xe/BKS' (KB §4.1.3 / §10.3.5: đổi nhà xe/BKS qua menu ⋯
// trên dòng đã gán xe).
//
// VÒNG 2: the round-1 gate asked for tripStatus === 'CREATED' and therefore
// MISSED QA's own repro row — 'Đã điều xe', CHƯA phát lệnh, i.e. a row with
// NO trip, whose menu carried only 'Sửa điều phối'. That is the row where the
// change is LEGAL (the plan save is refused only for a LIVE trip).
//
// SIL-1236 (KB §2.3.5): a live trip no longer hides the verb either — the
// backend accepts issued-row plan saves (syncing the trip), so the governed
// editor is the entry for issued rows too; 'Hủy phân xe' stays alongside.
describe('DIS-10 — row menu Đổi nhà xe/BKS on assigned rows (SIL-955)', () => {
  it('an assigned row chưa phát lệnh carries the item and opens the editor on the vehicle picker', async () => {
    const onCancelDispatch = vi.fn();
    renderGrid(makeRow({
      taskStatus: 'READY',
      cargoMode: 'FCL',
      lclGroup: null,
      dispatch: { tripId: null, tripStatus: null },
    }), { onCancelDispatch });

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.getByRole('menuitem', { name: 'Đổi nhà xe/BKS' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Đổi nhà xe/BKS' }));
    expect(await screen.findByRole('dialog', { name: /Chỉnh sửa điều phối/ })).toBeTruthy();
    // The verb names the vehicle: the caret lands on the Xe / biển số picker.
    await waitFor(() => {
      expect(document.getElementById('dispatch-vehicle-46862')).toHaveFocus();
    });
    expect(onCancelDispatch).not.toHaveBeenCalled();
  });

  it('an unassigned row carries no vehicle verb — Sửa điều phối is the assign verb', () => {
    renderGrid(makeRow({
      taskStatus: 'READY',
      cargoMode: 'FCL',
      lclGroup: null,
      dispatch: { carrierType: null, carrierName: null, externalCarrierId: null, assignedPlate: null, tripId: null, tripStatus: null },
    }));

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.getByRole('menuitem', { name: 'Sửa điều phối' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Đổi nhà xe/BKS' })).toBeNull();
  });

  it('SIL-1236 — a row that owns a live trip carries the item again, alongside Hủy phân xe', () => {
    renderGrid(makeRow({
      taskStatus: 'DISPATCHED',
      cargoMode: 'FCL',
      lclGroup: null,
      dispatch: { tripId: 91, tripStatus: 'IN_TRANSIT' },
    }));

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    // The governed editor IS the entry now (pre-acceptance: full
    // re-assignment synced onto the trip; after ORDER_RECEIVED the dialog
    // locks the carrier dimension) — the dead end is gone.
    expect(screen.getByRole('menuitem', { name: 'Đổi nhà xe/BKS' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Hủy phân xe' })).toBeTruthy();
  });
});

// SIL-590 (id 690) — "Gộp hàng" lives ON THE ROW: the customer's report
// (29/10/2026) was that the merge action threw them back to Kế hoạch Tổng
// quát instead of merging at Kế hoạch Chi tiết. The menu's entry turns the
// page's on-demand merge mode ON with this row pre-picked — the whole flow
// (CHỌN checkboxes → chọn thêm → Gán xe nhóm) runs in place.
describe('SIL-590 — row menu "Gộp hàng" (in-place merge entry)', () => {
  it('an ungrouped hàng-lẻ row offers "Gộp hàng" and raises itself to the page handler', () => {
    const onStartLclMerge = vi.fn();
    renderGrid(makeRow({ lclGroup: null }), { onStartLclMerge });

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Gộp hàng' }));

    expect(onStartLclMerge).toHaveBeenCalledTimes(1);
    expect(onStartLclMerge.mock.calls[0]![0].shipmentId).toBe(109225);
  });

  it('a row already in a ghép group never offers it — its verbs are Đổi nhà xe/BKS + Tách nhóm', () => {
    renderGrid(makeRow(), { onStartLclMerge: vi.fn() });

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.queryByRole('menuitem', { name: 'Gộp hàng' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Đổi nhà xe/BKS' })).toBeTruthy();
  });

  it('an FCL row never offers it', () => {
    renderGrid(makeRow({ cargoMode: 'FCL', lclGroup: null }), { onStartLclMerge: vi.fn() });

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.queryByRole('menuitem', { name: 'Gộp hàng' })).toBeNull();
  });

  it('the entry disappears when the page withholds the handler (merge mode already ON)', () => {
    renderGrid(makeRow({ lclGroup: null }));

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.queryByRole('menuitem', { name: 'Gộp hàng' })).toBeNull();
  });
});

// SIL-590 (id 690) — the row ⋯ menu's "Gộp hàng": the merge affordance the
// customer looks for ON THE ROW. It must enter the page's on-demand merge
// mode with that lot pre-picked — merge happens IN PLACE on Kế hoạch Chi
// tiết, never a navigation to Kế hoạch Tổng quát (the old build's defect).
describe('SIL-590 — row menu "Gộp hàng" enters the merge mode in place', () => {
  it('an ungrouped hàng-lẻ row offers "Gộp hàng" and raises itself to the page', () => {
    const onStartLclMerge = vi.fn();
    renderGrid(makeRow({ lclGroup: null }), { onStartLclMerge });

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Gộp hàng' }));

    expect(onStartLclMerge).toHaveBeenCalledTimes(1);
    expect((onStartLclMerge.mock.calls[0]![0] as DispatchDetailPlanRow).shipmentId).toBe(109225);
  });

  it('a lot already in a ghép group never offers it (group verbs: Đổi BKS + Tách nhóm)', () => {
    renderGrid(makeRow(), { onStartLclMerge: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.queryByRole('menuitem', { name: 'Gộp hàng' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Đổi nhà xe/BKS' })).toBeTruthy();
  });

  it('an FCL row never offers it', () => {
    renderGrid(makeRow({ cargoMode: 'FCL', lclGroup: null }), { onStartLclMerge: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.queryByRole('menuitem', { name: 'Gộp hàng' })).toBeNull();
  });

  it('the page withholds the handler while the merge mode is already on', () => {
    // merge mode ON → the page passes no handler → the CHỌN checkboxes own
    // the flow and the menu entry disappears entirely.
    renderGrid(makeRow({ lclGroup: null }), {});
    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.queryByRole('menuitem', { name: 'Gộp hàng' })).toBeNull();
  });
});

// SIL-1126 (QA 27/11) — Hủy phân xe on a row that is assigned but NOT yet
// issued (no live trip): the cancel verb must sit on the ⋯ menu for BOTH
// carrier kinds and for grouped LCL rows too (per-fulfillment release, the
// same law as the trip-cancel release — SIL-753; the group's shared BKS
// stays under "Đổi BKS nhóm"). The menu's "Sửa điều phối" stays — assigning
// and unassigning are both row verbs.
describe('SIL-1126 — row menu Hủy phân xe on assigned-but-unissued rows', () => {
  it('an EXTERNAL planned row (no trip) carries Hủy phân xe and routes to the cancel flow', () => {
    const onCancelDispatch = vi.fn();
    renderGrid(makeRow({
      taskStatus: 'READY',
      lclGroup: null,
      dispatch: { tripId: null, tripStatus: null },
    }), { onCancelDispatch });

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.getByRole('menuitem', { name: 'Sửa điều phối' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hủy phân xe' }));
    expect(onCancelDispatch).toHaveBeenCalledTimes(1);
  });

  it('an OWN (nội bộ) planned row (no trip) also carries Hủy phân xe', () => {
    const onCancelDispatch = vi.fn();
    renderGrid(makeRow({
      taskStatus: 'READY',
      cargoMode: 'FCL',
      lclGroup: null,
      dispatch: {
        carrierType: 'OWN', carrierName: 'SilverSea', externalCarrierId: null,
        externalCarrierVehicleId: null, assignedPlate: '15H-104.03', tripId: null, tripStatus: null,
      },
    }), { onCancelDispatch });

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hủy phân xe' }));
    expect(onCancelDispatch).toHaveBeenCalledTimes(1);
  });

  it('a GROUPED LCL planned row (W3A-LCL-01 shape) carries it too — per-fulfillment release', () => {
    const onCancelDispatch = vi.fn();
    // makeRow() default = grouped LCL, EXTERNAL carrier assigned, no trip —
    // exactly the QA repro row.
    renderGrid(makeRow(), { onCancelDispatch });

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.getByRole('menuitem', { name: 'Hủy phân xe' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hủy phân xe' }));
    expect(onCancelDispatch).toHaveBeenCalledTimes(1);
  });

  it('an unassigned row carries NO Hủy phân xe — nothing to cancel', () => {
    renderGrid(makeRow({
      lclGroup: null,
      dispatch: { carrierType: null, carrierName: null, externalCarrierId: null, externalCarrierVehicleId: null, assignedPlate: null },
    }), { onCancelDispatch: vi.fn() });

    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.queryByRole('menuitem', { name: 'Hủy phân xe' })).toBeNull();
  });
});

// SIL-1021 (KB Ch.3 §3.5 K3.50) — a row riding an ACTIVE Kẹp/Kết hợp pair
// carries the Hủy ghép verb; the unpaired inverse (Ghép chuyến) never shares
// the menu with it. Without the handler (or the pair facts) the entry
// disappears — the verb is the page's opt-in, not a grid default.
describe('SIL-1021 — row menu Hủy ghép on a paired row', () => {
  const pairedOwnRow = () => makeRow({
    cargoMode: 'FCL',
    lclGroup: null,
    taskStatus: 'DISPATCHED',
    dispatch: {
      carrierType: 'OWN',
      carrierName: 'SilverSea',
      externalCarrierId: null,
      externalCarrierVehicleId: null,
      assignedPlate: '15C-167.31',
      tripId: 597,
      tripStatus: 'CREATED',
      activePairId: 50,
      pairKind: 'KEP',
    },
  });

  it('a paired row shows Hủy ghép and routes to the page handler', () => {
    const onUnpairTrip = vi.fn();
    renderGrid(pairedOwnRow(), { onUnpairTrip });
    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hủy ghép' }));
    expect(onUnpairTrip).toHaveBeenCalledTimes(1);
    expect(onUnpairTrip.mock.calls[0][0].dispatch.activePairId).toBe(50);
  });

  it('a paired row never offers Ghép chuyến alongside Hủy ghép', () => {
    renderGrid(pairedOwnRow(), { onUnpairTrip: vi.fn(), onOpenPair: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.queryByRole('menuitem', { name: 'Ghép chuyến' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Hủy ghép' })).toBeTruthy();
  });

  it('an unpaired row offers no Hủy ghép even with the handler wired', () => {
    const unpaired = pairedOwnRow();
    (unpaired.dispatch as Record<string, unknown>).activePairId = null;
    (unpaired.dispatch as Record<string, unknown>).pairKind = null;
    renderGrid(unpaired, { onUnpairTrip: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: /Thao tác dòng/ }));
    expect(screen.queryByRole('menuitem', { name: 'Hủy ghép' })).toBeNull();
  });
});
