// SIL-1508 (DIS-09) — the /shipments drawer's PHÂN XE contact surface. The
// retired CusLotView chip was dead code: the LIVE drawer is this intake-shaped
// workspace in edit mode, and its Phân xe section was view-mode-gated, so the
// drawer showed no driver name/phone at all (staging repro lot 1995,
// 02/12). This suite pins the drawer contract:
//   * edit-capable roles (ADMIN/MANAGER/DISPATCHER — the BE plan endpoint's
//     requireRoles law, the same one /dispatch-detail writes through) see the
//     seeded tên/SĐT inputs and save them through the SAME atomic plan
//     endpoint, with the row's stored estimates echoed unchanged and no
//     operationalNotes key (the lot note stays separate);
//   * an untouched contact never reaches the wire (touch-gating);
//   * CUS — admitted to the drawer's edit form but refused by every
//     driver-contact write route — reads the recorded pair as chips.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getBootstrap, getShipmentDetail, listOperationalSites, listSharedWarehouseSites, checkShipmentReferenceDuplicate, updateShipment, saveShipmentContainers, updateDispatchDetailPlan } = vi.hoisted(() => ({
  getBootstrap: vi.fn(),
  getShipmentDetail: vi.fn(),
  listOperationalSites: vi.fn(),
  listSharedWarehouseSites: vi.fn(),
  checkShipmentReferenceDuplicate: vi.fn(),
  updateShipment: vi.fn(),
  saveShipmentContainers: vi.fn(),
  updateDispatchDetailPlan: vi.fn(),
}));

vi.mock('../../../api/tripClient', () => ({ tripClient: { getBootstrap } }));
vi.mock('./FreightPreviewCard', () => ({ FreightPreviewCard: () => null }));
vi.mock('../../../api/shipmentDuplicateClient', () => ({ checkShipmentReferenceDuplicate }));
vi.mock('../../../api/shipmentClient', async (importOriginal) => ({
  ...await importOriginal<typeof ShipmentClientModule>(),
  getShipmentDetail,
  listOperationalSites,
  listSharedWarehouseSites,
  updateShipment,
  saveShipmentContainers,
}));
vi.mock('../../../api/dispatchPlanningClient', async (importOriginal) => ({
  ...await importOriginal<typeof DispatchPlanningClientModule>(),
  updateDispatchDetailPlan,
}));

import type * as ShipmentClientModule from '../../../api/shipmentClient';
import type * as DispatchPlanningClientModule from '../../../api/dispatchPlanningClient';
import { ToastProvider } from '../../../components/shared/Toast';
import { ShipmentCreateWorkspace } from './ShipmentCreateWorkspace';

/** The QA repro shape: one dispatched FCL container on an EXTERNAL carrier,
 *  driver contact recorded (read-through pair), stored revenue estimate. */
function driverLotDetail(): ShipmentClientModule.ShipmentDetail {
  return {
    accountingLock: null,
    hasLiveTrips: true,
    carrierAssignments: [
      {
        fulfillmentId: 601,
        fulfillmentVersion: 7,
        shipmentContainerId: 701,
        containerTypeCode: '20DV',
        containerTypeName: 'Container 20 feet',
        carrierType: 'EXTERNAL',
        externalCarrierId: 9,
        externalCarrierName: 'QA BIZ29 Carrier',
        externalDriverName: 'Nguyen Van Tai Xe Ngoai',
        externalDriverPhone: '0901234567',
        plannedRevenue: '2500000',
        plannedCarrierCost: null,
        hasLiveTrip: true,
      },
    ],
    shipment: {
      id: 1995,
      version: 3,
      customerId: 1,
      isAdHoc: false,
      rawCustomerName: null,
      rawRouteName: null,
      factoryName: null,
      routeId: null,
      cargoTypeId: null,
      bookingRef: '',
      blNumber: 'QA-DEC01-DIS10',
      shippingLineName: null,
      declarationNumber: null,
      tradeDirection: 'IMPORT',
      cargoMode: 'FCL',
      isCombined: false,
      operationalSiteId: null,
      pickupWarehouseSiteId: null,
      pickupLocation: null,
      deliveryLocation: null,
      customsCutoffAt: null,
      closingAt: null,
      plannedReturnAt: null,
      expectedDeliveryDate: null,
      cargoWeightKg: null,
      cargoVolumeCbm: null,
      packageCount: null,
      packageType: null,
      operationalNotes: null,
    },
    declarations: [],
    containers: [
      {
        id: 701,
        containerNumber: 'MSCU1508001',
        containerTypeId: 2,
        routeId: 7,
        rawRouteName: null,
        pickupPortId: 3,
        dropoffPortId: 4,
        rawPickupPortName: null,
        rawDropoffPortName: null,
        cargoWeightKg: null,
        cargoVolumeCbm: null,
        customerAppointmentAt: null,
        operationalSiteId: 1,
        rawFactoryName: null,
        declarationNumber: null,
      },
    ],
    documents: [],
    statusHistory: [],
  } as unknown as ShipmentClientModule.ShipmentDetail;
}

function renderEdit(canEditDriverContact: boolean, onSaved = vi.fn()) {
  return render(
    <MemoryRouter initialEntries={['/shipments/1995/edit']}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <ShipmentCreateWorkspace
            editTarget={{ shipmentId: 1995, canEditDriverContact }}
            hostExits={{ onSaved, onCanceled: vi.fn() }}
          />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('ShipmentCreateWorkspace — SIL-1508 the drawer PHÂN XE driver contact', { timeout: 30000 }, () => {
  beforeEach(() => {
    getBootstrap.mockReset();
    getShipmentDetail.mockReset();
    listOperationalSites.mockReset();
    listSharedWarehouseSites.mockReset();
    checkShipmentReferenceDuplicate.mockReset();
    updateShipment.mockReset();
    saveShipmentContainers.mockReset();
    updateDispatchDetailPlan.mockReset();
    // The mount debounce fires with the prefill Bill — an unresolved mock
    // crashes the guard's .then after teardown.
    checkShipmentReferenceDuplicate.mockResolvedValue([]);
    listSharedWarehouseSites.mockResolvedValue([]);
    listOperationalSites.mockResolvedValue([]);
    getBootstrap.mockResolvedValue({
      customers: [{ id: 1, name: 'KH A' }],
      routes: [{ id: 7, name: 'Route A' }],
    });
    getShipmentDetail.mockResolvedValue(driverLotDetail());
    updateShipment.mockResolvedValue({ id: 1995, version: 4 });
    saveShipmentContainers.mockResolvedValue({ shipmentVersion: 5 });
    updateDispatchDetailPlan.mockResolvedValue({
      fulfillmentId: 601,
      fulfillmentVersion: 8,
      shipmentId: 1995,
      shipmentVersion: 5,
      classification: 'SINGLE',
      isCombined: false,
      operationalNotes: null,
      dispatch: {},
      estimates: { plannedRevenue: '2500000', plannedCarrierCost: null },
      plannedEndAt: null,
      lotFullyPlated: true,
      driverNotified: false,
      driverHint: null,
    });
  });

  it('seeds and saves the contact through the dispatch plan endpoint, estimates echoed, note untouched', async () => {
    const onSaved = vi.fn();
    renderEdit(true, onSaved);

    const nameInput = await screen.findByLabelText('Tên tài xế — QA BIZ29 Carrier');
    const phoneInput = screen.getByLabelText('SĐT tài xế — QA BIZ29 Carrier');
    expect((nameInput as HTMLInputElement).value).toBe('Nguyen Van Tai Xe Ngoai');
    expect((phoneInput as HTMLInputElement).value).toBe('0901234567');

    fireEvent.change(nameInput, { target: { value: 'Nguyen Van Tai Xe Ngoai (sua)' } });
    fireEvent.change(phoneInput, { target: { value: '0911999888' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));

    await waitFor(() => expect(updateDispatchDetailPlan).toHaveBeenCalledTimes(1));
    const [fulfillmentId, body] = updateDispatchDetailPlan.mock.calls[0] as [number, Record<string, unknown>];
    expect(fulfillmentId).toBe(601);
    // Same write law as /dispatch-detail's post-issue editor.
    expect(body).toMatchObject({
      expectedFulfillmentVersion: 7,
      expectedShipmentVersion: 5,
      carrierType: 'EXTERNAL',
      externalCarrierId: 9,
      externalDriverName: 'Nguyen Van Tai Xe Ngoai (sua)',
      externalDriverPhone: '0911999888',
      // The strict plan contract's estimates echo — a contact-only save must
      // never rewrite the dispatcher's numbers.
      plannedRevenue: 2500000,
      plannedCarrierCost: null,
    });
    // The lot note stays separate: the plan body carries no note key.
    expect('operationalNotes' in body).toBe(false);
    // The plan write touches neither the trip status nor the lot row, so the
    // drawer's own save body carries no status field either way — the drawer
    // closes only after the contact landed.
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(1995));
  });

  it('saves the lot without a plan call when the contact is untouched', async () => {
    const onSaved = vi.fn();
    renderEdit(true, onSaved);
    await screen.findByLabelText('Tên tài xế — QA BIZ29 Carrier');

    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(1995));
    expect(updateShipment).toHaveBeenCalled();
    expect(updateDispatchDetailPlan).not.toHaveBeenCalled();
  });

  it('reads the recorded pair as chips for CUS — no inputs, no write surface', async () => {
    renderEdit(false);
    await screen.findAllByText('MSCU1508001');

    expect(screen.queryByLabelText('Tên tài xế — QA BIZ29 Carrier')).toBeNull();
    expect(screen.queryByLabelText('SĐT tài xế — QA BIZ29 Carrier')).toBeNull();
    expect(screen.getByText('Tài xế: Nguyen Van Tai Xe Ngoai · 0901234567')).toBeTruthy();
  });
});
