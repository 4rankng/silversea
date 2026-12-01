// SIL-1508 (DIS-09) — the CUS workboard's vehicle editor records the external
// driver's name + phone beside Nhà xe / Biển số xe, persists them through the
// editor's own save path (the draft rides onSaveVehicle → the container-line
// command's contact fields), and the PHÂN XE cell shows the saved pair — the
// discoverable readback. Pins: external drafts carry the pair, the fields seed
// from the line readback on reopen, OWN picks keep them hidden, and the read
// view prints the stored contact.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type {
  ShipmentCusContainerFlatRow,
  ShipmentCusWorkspaceContainerLine,
  ShipmentCusWorkspaceDetail,
} from '@tingting/shared';
import { ShipmentContainerLedger } from './ShipmentContainerLedger';

const access = (mode: 'DIRECT' | 'REQUEST' | 'READ_ONLY' = 'DIRECT') => ({ mode, reason: 'trường kiểm thử' });

const baseRow = (overrides: Partial<ShipmentCusContainerFlatRow> = {}): ShipmentCusContainerFlatRow => ({
  id: 1,
  shipmentId: 1,
  shipmentVersion: 1,
  ordinal: 1,
  customerId: 1,
  customerName: 'Long Minh',
  factoryName: null,
  routeName: null,
  billOrBookNumber: 'EGLV149607019409',
  declarationNumber: null,
  shippingLineName: null,
  isCombined: false,
  classification: 'SINGLE',
  direction: 'IMPORT',
  containerNumber: 'MSKU1234567',
  containerTypeLabel: "20'DC",
  dispatchStatus: 'AWAITING_VEHICLE',
  carrierName: 'Nhà xe A',
  carrierType: 'EXTERNAL',
  plateNumber: '29C-123.45',
  actualTruckNo: null,
  billingTruckNo: null,
  revVehicleClassCode: null,
  costVehicleClassCode: null,
  liftSite: null,
  dropoffSite: null,
  transportDate: '2026-09-10',
  closingAt: null,
  plannedReturnAt: null,
  customerAppointmentAt: null,
  customerNotes: null,
  operationalNotes: null,
  raw: { containerNumber: 'MSKU1234567', containerTypeId: 1, cargoWeightKg: null, cargoVolumeCbm: null },
  fieldAccess: {
    operationalSiteId: access(),
    containerNumber: access(),
    containerTypeId: access(),
    cargoWeightKg: access(),
    cargoVolumeCbm: access(),
    routeId: access(),
    liftSiteId: access(),
    dropoffSiteId: access(),
  },
  shipmentFieldAccess: {
    factoryName: access(),
    routeId: access(),
    deliveryLocation: access(),
    blNumber: access(),
    bookingRef: access(),
    tradeDirection: access(),
    shippingLineName: access(),
  },
  informationStatus: 'COMPLETE',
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
}) as ShipmentCusContainerFlatRow;

const baseLine = (overrides: Partial<ShipmentCusWorkspaceContainerLine> = {}): ShipmentCusWorkspaceContainerLine => ({
  id: 11,
  ordinal: 1,
  containerNumber: 'MSKU1234567',
  containerTypeId: 1,
  containerTypeLabel: "20'DC",
  routeId: null,
  operationalSiteId: null,
  routeName: null,
  dispatchStatus: 'AWAITING_VEHICLE',
  tripId: null,
  tripStatus: null,
  carrierType: 'EXTERNAL',
  externalCarrierId: 7,
  externalCarrierVehicleId: 9,
  carrierName: 'Nhà xe A',
  plateNumber: '29C-123.45',
  liftSiteId: null,
  liftSite: null,
  dropoffSiteId: null,
  dropoffSite: null,
  customerAppointmentAt: null,
  raw: { containerNumber: 'MSKU1234567', containerTypeId: 1, cargoWeightKg: null, cargoVolumeCbm: null, routeId: null },
  fieldAccess: {
    operationalSiteId: access(),
    containerNumber: access(),
    containerTypeId: access(),
    cargoWeightKg: access(),
    cargoVolumeCbm: access(),
    routeId: access(),
    carrierType: access(),
    externalCarrierId: access(),
    externalCarrierVehicleId: access(),
    plateNumber: access(),
    liftSiteId: access(),
    dropoffSiteId: access(),
    customerAppointmentAt: access(),
  },
  permissions: {
    carrierEditable: true,
    plateEditable: true,
    containerTypeEditable: true,
    routeEditable: true,
    liftSiteEditable: true,
    dropoffSiteEditable: true,
    customerAppointmentEditable: true,
  },
  shipmentVersion: 1,
  relatedTripVersion: null,
  ...overrides,
}) as ShipmentCusWorkspaceContainerLine;

const baseDetail = (lines: ShipmentCusWorkspaceContainerLine[]): ShipmentCusWorkspaceDetail => ({
  summary: {
    id: 1,
    version: 5,
    cargoMode: 'FCL',
    raw: {
      factoryName: null,
      routeId: null,
      deliveryLocation: null,
      blNumber: 'EGLV149607019409',
      bookingRef: null,
      tradeDirection: 'IMPORT',
      shippingLineName: null,
    },
    fieldAccess: {
      customerId: access(),
      factoryName: access(),
      routeId: access(),
      deliveryLocation: access(),
      blNumber: access(),
      bookingRef: access(),
      declarationNumber: access(),
      tradeDirection: access(),
      shippingLineName: access(),
    },
  },
  selectors: {
    routes: [],
    containerTypes: [{ id: 1, code: '20DC', name: "20'DC", label: "20'DC" }],
    operationalSites: [],
    externalCarriers: [{ id: 7, name: 'Nhà xe A', shortName: 'Nhà xe A', label: 'Nhà xe A' }],
    carrierVehicles: [{ id: 9, carrierId: 7, licensePlate: '29C-123.45', label: '29C-123.45' }],
    ports: [],
  },
  containers: lines,
}) as unknown as ShipmentCusWorkspaceDetail;

function renderVehicleEditor(line: ShipmentCusWorkspaceContainerLine, row = baseRow()) {
  const onSaveVehicle = vi.fn(async () => {});
  render(
    <ShipmentContainerLedger
      rows={[row]}
      totalContainers={1}
      today="2026-09-10"
      sort={null}
      onSortChange={vi.fn()}
      activeEdit={{ row, detail: baseDetail([line]), line, mode: 'vehicle' }}
      editLoadingRowId={null}
      editError={null}
      onStartEdit={vi.fn()}
      onCancelEdit={vi.fn()}
      onSaveRoute={vi.fn(async () => {})}
      onSaveVehicle={onSaveVehicle}
      onSaveSchedule={vi.fn(async () => {})}
      onSaveNotes={vi.fn(async () => {})}
      onSaveIdentity={vi.fn(async () => {})}
      onSaveDocuments={vi.fn(async () => {})}
      onSaveContainer={vi.fn(async () => {})}
    />,
    { wrapper: MemoryRouter },
  );
  return { onSaveVehicle };
}

function renderReadView(row: ShipmentCusContainerFlatRow) {
  return render(
    <ShipmentContainerLedger
      rows={[row]}
      totalContainers={1}
      today="2026-09-10"
      sort={null}
      onSortChange={vi.fn()}
      activeEdit={null}
      editLoadingRowId={null}
      editError={null}
      onStartEdit={vi.fn()}
      onCancelEdit={vi.fn()}
      onSaveRoute={vi.fn(async () => {})}
      onSaveVehicle={vi.fn(async () => {})}
      onSaveSchedule={vi.fn(async () => {})}
      onSaveNotes={vi.fn(async () => {})}
      onSaveIdentity={vi.fn(async () => {})}
      onSaveDocuments={vi.fn(async () => {})}
      onSaveContainer={vi.fn(async () => {})}
    />,
    { wrapper: MemoryRouter },
  );
}

describe('SIL-1508 (DIS-09) — CUS vehicle editor external driver contact', () => {
  it('shows the pair for an external vehicle and the save draft carries them', async () => {
    const line = baseLine();
    const { onSaveVehicle } = renderVehicleEditor(line);
    fireEvent.change(screen.getByLabelText('Tên tài xế (nhà xe ngoài)'), { target: { value: 'Nguyễn Văn Tài' } });
    fireEvent.change(screen.getByLabelText('SĐT tài xế (nhà xe ngoài)'), { target: { value: '0912345678' } });
    fireEvent.click(screen.getByRole('button', { name: /^Lưu/ }));
    await waitFor(() => expect(onSaveVehicle).toHaveBeenCalledTimes(1));
    expect(onSaveVehicle).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      carrierType: 'EXTERNAL',
      externalCarrierId: 7,
      plateNumber: '29C-123.45',
      externalDriverName: 'Nguyễn Văn Tài',
      externalDriverPhone: '0912345678',
    }));
  });

  it('reopens seeded from the line contact readback (save + reopen keeps the pair beside the plate)', () => {
    const line = baseLine({ externalDriverName: 'Trần Thị Liên', externalDriverPhone: '0987654321' });
    renderVehicleEditor(line);
    expect(screen.getByLabelText('Tên tài xế (nhà xe ngoài)')).toHaveValue('Trần Thị Liên');
    expect(screen.getByLabelText('SĐT tài xế (nhà xe ngoài)')).toHaveValue('0987654321');
  });

  it('hides the pair on an OWN vehicle pick (external vehicles only)', () => {
    renderVehicleEditor(baseLine({
      carrierType: 'OWN',
      externalCarrierId: null,
      externalCarrierVehicleId: null,
      carrierName: 'SilverSea',
    }));
    expect(screen.queryByLabelText('Tên tài xế (nhà xe ngoài)')).toBeNull();
    expect(screen.queryByLabelText('SĐT tài xế (nhà xe ngoài)')).toBeNull();
  });

  it('the PHÂN XE cell prints the saved pair beside carrier + plate (discoverable readback)', () => {
    renderReadView(baseRow({ externalDriverName: 'Nguyễn Văn Tài', externalDriverPhone: '0912345678' }));
    expect(screen.getByText('Tài xế: Nguyễn Văn Tài · 0912345678')).toBeTruthy();
  });

  it('the read view stays silent when no contact is recorded', () => {
    renderReadView(baseRow());
    expect(screen.queryByText(/Tài xế:/)).toBeNull();
  });
});
