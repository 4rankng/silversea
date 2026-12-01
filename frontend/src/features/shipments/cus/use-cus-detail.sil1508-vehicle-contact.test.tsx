// SIL-1508 (DIS-09) — the CUS vehicle save carries 'Tên/SĐT tài xế (nhà xe
// ngoài)' onto the container-line command with the dispatch plan PATCH's
// touch-gating law: a touched pair rides the wire (a carried ''/null clears,
// the service maps both to the plan's two contact stores), an untouched pair
// is OMITTED so it can never clobber a value another editor saved.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ShipmentCusContainerFlatResponse,
  ShipmentCusContainerFlatRow,
  ShipmentCusWorkspaceContainerLine,
  ShipmentCusWorkspaceDetail,
} from '@tingting/shared';

const listCusShipmentContainers = vi.hoisted(() => vi.fn());
const getCusShipmentWorkspaceDetail = vi.hoisted(() => vi.fn());
const updateShipment = vi.hoisted(() => vi.fn());
const updateCusShipmentContainerLine = vi.hoisted(() => vi.fn());

vi.mock('../../../api/shipmentClient', () => ({
  listCusShipmentContainers,
  getCusShipmentWorkspaceDetail,
  updateShipment,
  updateCusShipmentContainerLine,
  createShipmentDeclaration: vi.fn(),
  updateShipmentDeclaration: vi.fn(),
}));

import type { ShipmentVehicleDraft } from '../detail/ShipmentContainerLedger';
import { CUS_DETAIL_PAGE_SIZE } from './cusDetailModel';
import { useCusDetail, type CusDetailListParams } from './use-cus-detail';

const baseParams: CusDetailListParams = {
  page: 1,
  pageSize: CUS_DETAIL_PAGE_SIZE,
  searchSuffix: '',
  transportDateFrom: '',
  transportDateTo: '',
  customerId: 0,
  direction: '',
  dispatchStatus: '', informationStatus: '',
  sortKey: null,
  sortDir: 'asc',
};

const flatRow = (overrides: Partial<ShipmentCusContainerFlatRow> = {}): ShipmentCusContainerFlatRow => ({
  id: 11,
  shipmentId: 5,
  shipmentVersion: 2,
  ordinal: 1,
  customerId: 1,
  customerName: 'TD Test',
  factoryName: null,
  routeName: null,
  billOrBookNumber: null,
  declarationNumber: null,
  shippingLineName: null,
  isCombined: false,
  classification: 'SINGLE',
  direction: 'IMPORT',
  containerNumber: 'TD700010',
  containerTypeLabel: null,
  dispatchStatus: 'AWAITING_VEHICLE',
  carrierName: 'Nhà xe A',
  carrierType: 'EXTERNAL',
  plateNumber: '29C-123.45',
  liftSite: null,
  dropoffSite: null,
  transportDate: null,
  closingAt: null,
  plannedReturnAt: null,
  customerAppointmentAt: null,
  customerNotes: null,
  operationalNotes: null,
  raw: { containerNumber: 'TD700010', containerTypeId: 1, cargoWeightKg: null, cargoVolumeCbm: null },
  fieldAccess: {},
  shipmentFieldAccess: {},
  informationStatus: 'MISSING',
  missingFields: [],
  shipmentScheduleEditable: true,
  shipmentNotesEditable: true,
  carrierEditable: true,
  plateEditable: true,
  liftSiteEditable: true,
  dropoffSiteEditable: true,
  routeEditable: true,
  customerAppointmentEditable: true,
  scheduleEditable: true,
  ...overrides,
} as ShipmentCusContainerFlatRow);

const line = (overrides: Partial<ShipmentCusWorkspaceContainerLine> = {}): ShipmentCusWorkspaceContainerLine => ({
  id: 11,
  ordinal: 1,
  containerNumber: 'TD700010',
  containerTypeId: 1,
  containerTypeLabel: null,
  routeId: null,
  routeName: null,
  dispatchStatus: 'AWAITING_VEHICLE',
  tripId: null,
  tripStatus: null,
  carrierType: 'EXTERNAL',
  externalCarrierId: 7,
  externalCarrierVehicleId: null,
  carrierName: 'Nhà xe A',
  plateNumber: '29C-123.45',
  liftSiteId: null,
  liftSite: null,
  dropoffSiteId: null,
  dropoffSite: null,
  customerAppointmentAt: null,
  raw: { containerNumber: 'TD700010', containerTypeId: 1, cargoWeightKg: null, cargoVolumeCbm: null, routeId: null },
  fieldAccess: {},
  permissions: {
    carrierEditable: true,
    plateEditable: true,
    containerTypeEditable: true,
    routeEditable: true,
    liftSiteEditable: true,
    dropoffSiteEditable: true,
    customerAppointmentEditable: true,
  },
  shipmentVersion: 2,
  relatedTripVersion: null,
  ...overrides,
} as ShipmentCusWorkspaceContainerLine);

const detail = (): ShipmentCusWorkspaceDetail => ({
  summary: {
    id: 5,
    version: 2,
    cargoMode: 'LCL',
    operational: { transportDateEditable: true },
    raw: {
      factoryName: null, routeId: null, deliveryLocation: null,
      blNumber: null, bookingRef: null, tradeDirection: 'IMPORT', shippingLineName: null,
    },
    fieldAccess: {},
  },
  containers: [line()],
  selectors: { routes: [], containerTypes: [], operationalSites: [], externalCarriers: [], carrierVehicles: [], ports: [] },
} as unknown as ShipmentCusWorkspaceDetail);

function Probe({ row, line: lineProp, draft }: {
  row: ShipmentCusContainerFlatRow;
  line: ShipmentCusWorkspaceContainerLine;
  draft: ShipmentVehicleDraft;
}) {
  const api = useCusDetail(baseParams);
  return (
    <div>
      <button type="button" onClick={() => void api.startEdit(row, 'vehicle', 'trigger-1')}>start</button>
      <button type="button" onClick={() => void api.saveVehicle(lineProp, draft)}>save-vehicle</button>
      <span data-testid="editing">{api.activeEdit != null ? 'yes' : 'no'}</span>
    </div>
  );
}

async function setup(row: ShipmentCusContainerFlatRow, lineProp: ShipmentCusWorkspaceContainerLine, draft: ShipmentVehicleDraft) {
  listCusShipmentContainers.mockResolvedValue({ items: [row], total: 1, totalPages: 1 } as unknown as ShipmentCusContainerFlatResponse);
  getCusShipmentWorkspaceDetail.mockResolvedValue(detail());
  updateShipment.mockResolvedValue({ version: 3 });
  updateCusShipmentContainerLine.mockResolvedValue({});
  render(<Probe row={row} line={lineProp} draft={draft} />);
  await waitFor(() => expect(listCusShipmentContainers).toHaveBeenCalled());
  fireEvent.click(screen.getByRole('button', { name: 'start' }));
  await waitFor(() => expect(document.querySelector('[data-testid="editing"]')?.textContent).toBe('yes'));
}

const baseDraft: ShipmentVehicleDraft = {
  carrierType: 'EXTERNAL',
  externalCarrierId: 7,
  externalCarrierVehicleId: null,
  plateNumber: '29C-123.45',
  newExternalCarrier: null,
};

describe('useCusDetail saveVehicle — SIL-1508 external driver contact on the wire', () => {
  afterEach(() => vi.clearAllMocks());

  it('carries a touched pair on the container-line command beside the vehicle fields', async () => {
    await setup(flatRow(), line(), {
      ...baseDraft,
      externalDriverName: 'Nguyễn Văn Tài',
      externalDriverPhone: '0912345678',
    });
    fireEvent.click(screen.getByRole('button', { name: 'save-vehicle' }));
    await waitFor(() => expect(updateCusShipmentContainerLine).toHaveBeenCalledTimes(1));
    expect(updateCusShipmentContainerLine).toHaveBeenCalledWith(5, 11, expect.objectContaining({
      expectedShipmentVersion: 2,
      carrierType: 'EXTERNAL',
      externalCarrierId: 7,
      plateNumber: '29C-123.45',
      externalDriverName: 'Nguyễn Văn Tài',
      externalDriverPhone: '0912345678',
    }), expect.any(String));
  });

  it('omits an untouched pair so it can never clobber another editor value', async () => {
    const stored = line({ externalDriverName: 'Trần Thị Liên', externalDriverPhone: '0987654321' });
    await setup(flatRow(), stored, {
      ...baseDraft,
      plateNumber: '29C-999.99',
      externalDriverName: 'Trần Thị Liên',
      externalDriverPhone: '0987654321',
    });
    fireEvent.click(screen.getByRole('button', { name: 'save-vehicle' }));
    await waitFor(() => expect(updateCusShipmentContainerLine).toHaveBeenCalledTimes(1));
    const [, , body] = updateCusShipmentContainerLine.mock.calls[0] as [number, number, Record<string, unknown>];
    expect('externalDriverName' in body).toBe(false);
    expect('externalDriverPhone' in body).toBe(false);
  });

  it('a cleared pair rides as null (the service maps it to the clear)', async () => {
    const stored = line({ externalDriverName: 'Trần Thị Liên', externalDriverPhone: '0987654321' });
    await setup(flatRow(), stored, {
      ...baseDraft,
      externalDriverName: null,
      externalDriverPhone: null,
    });
    fireEvent.click(screen.getByRole('button', { name: 'save-vehicle' }));
    await waitFor(() => expect(updateCusShipmentContainerLine).toHaveBeenCalledTimes(1));
    expect(updateCusShipmentContainerLine).toHaveBeenCalledWith(5, 11, expect.objectContaining({
      externalDriverName: null,
      externalDriverPhone: null,
    }), expect.any(String));
  });
});
