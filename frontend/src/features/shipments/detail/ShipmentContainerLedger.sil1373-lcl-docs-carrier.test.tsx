/**
 * SIL-1373 (CUS-12, SS29) — 'Hãng tàu' is an FCL-only field (Folio ch.3/10):
 * the shared documents editor (ledger drawer → "Chỉnh sửa chứng từ và hãng
 * tàu") renders the carrier input ONLY on an FCL shipment. An LCL lot keeps
 * Số Bill + Số tờ khai and drops the carrier field entirely (QA repro surface
 * — the edit path). The FCL side stays pinned in
 * ShipmentContainerLedger.sil659-docs-cont.test.tsx. Display gating only —
 * the LCL save keeps its omit-key law (601df84d). Queries scope into the
 * editor grid: the multi-lot board keeps its 'Hãng tàu' display column by
 * design (display data đã lưu, không phải field edit).
 */
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type {
  ShipmentCusContainerFlatRow,
  ShipmentCusWorkspaceContainerLine,
  ShipmentCusWorkspaceDetail,
} from '@tingting/shared';
import { ShipmentContainerLedger } from './ShipmentContainerLedger';

vi.mock('../../../api/dispatchPlanningClient', () => ({
  updateLclTruck: vi.fn(async () => ({ updatedShipmentIds: [] })),
  listDispatchFleetResources: vi.fn(async () => ({ items: [] })),
}));

const access = (mode: 'DIRECT' | 'READ_ONLY' = 'DIRECT') => ({ mode, reason: 'trường kiểm thử' });

const row = (overrides: Partial<ShipmentCusContainerFlatRow> = {}) => ({
  id: -71,
  shipmentId: 71,
  shipmentVersion: 3,
  ordinal: 1,
  customerId: 1,
  customerName: 'LOG COM',
  factoryName: null,
  routeName: null,
  billOrBookNumber: 'EGLV1373LOT0001',
  declarationNumber: null,
  shippingLineName: null,
  isCombined: false,
  classification: 'LCL',
  direction: 'IMPORT',
  containerNumber: null,
  containerTypeLabel: null,
  dispatchStatus: 'AWAITING_VEHICLE',
  carrierName: 'Nhà xe Hùng',
  carrierType: null,
  plateNumber: null,
  actualTruckNo: null,
  billingTruckNo: null,
  revVehicleClassCode: null,
  costVehicleClassCode: null,
  liftSite: null,
  dropoffSite: null,
  transportDate: null,
  closingAt: null,
  plannedReturnAt: null,
  customerAppointmentAt: null,
  customerNotes: null,
  operationalNotes: null,
  raw: { containerNumber: null, containerTypeId: null, cargoWeightKg: null, cargoVolumeCbm: null },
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
  shipmentScheduleEditable: false,
  shipmentNotesEditable: false,
  carrierEditable: false,
  plateEditable: false,
  liftSiteEditable: false,
  dropoffEditable: false,
  routeEditable: false,
  customerAppointmentEditable: false,
  scheduleEditable: false,
  isLotLevel: true,
  ...overrides,
}) as ShipmentCusContainerFlatRow;

function ledgerView(rows: ShipmentCusContainerFlatRow[], activeEdit: Parameters<typeof ShipmentContainerLedger>[0]['activeEdit']) {
  return render(
    <MemoryRouter>
      <ShipmentContainerLedger
        rows={rows}
        totalContainers={rows.length}
        today="2026-10-26"
        sort={null}
        onSortChange={vi.fn()}
        activeEdit={activeEdit}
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
      />
    </MemoryRouter>,
  );
}

describe('SIL-1373 CUS-12 — documents editor carrier field is FCL-only', () => {
  it('LCL lot: the editor drops the carrier field entirely (Số Bill + Số tờ khai stay)', () => {
    const lot = row({ declarationNumber: 'TK-LOT-1373' });
    const pseudoLine = {
      id: -71,
      ordinal: 1,
      operationalSiteId: null,
      containerNumber: null,
      declarationNumber: 'TK-LOT-1373',
      containerTypeId: null,
      containerTypeLabel: null,
      routeId: null,
      routeName: null,
      dispatchStatus: 'AWAITING_VEHICLE',
      tripId: null,
      tripStatus: null,
      carrierType: null,
      externalCarrierId: null,
      externalCarrierVehicleId: null,
      carrierName: 'Nhà xe Hùng',
      plateNumber: null,
      liftSiteId: null,
      liftSite: null,
      dropoffSiteId: null,
      dropoffSite: null,
      customerAppointmentAt: null,
      raw: { containerNumber: null, containerTypeId: null, cargoWeightKg: null, cargoVolumeCbm: null, routeId: null },
      fieldAccess: Object.fromEntries([
        'operationalSiteId', 'containerNumber', 'containerTypeId', 'cargoWeightKg', 'cargoVolumeCbm',
        'routeId', 'carrierType', 'externalCarrierId', 'externalCarrierVehicleId', 'plateNumber',
        'liftSiteId', 'dropoffSiteId', 'customerAppointmentAt',
      ].map((key) => [key, access('READ_ONLY')])),
      permissions: {
        carrierEditable: false, plateEditable: false, containerTypeEditable: false,
        liftSiteEditable: false, dropoffSiteEditable: false, routeEditable: false,
        customerAppointmentEditable: false,
      },
      shipmentVersion: 3,
      relatedTripVersion: null,
    } as ShipmentCusWorkspaceContainerLine;
    const detail = {
      summary: {
        id: 71,
        version: 7,
        cargoMode: 'LCL',
        raw: {
          factoryName: null, routeId: null, deliveryLocation: null,
          blNumber: 'EGLV1373LOT0001', bookingRef: null, tradeDirection: 'IMPORT',
          shippingLineName: 'Evergreen', declarationNumber: null,
        },
        fieldAccess: {
          customerId: access(), factoryName: access(), routeId: access(), deliveryLocation: access(),
          blNumber: access(), bookingRef: access(), declarationNumber: access(),
          tradeDirection: access(), shippingLineName: access(),
        },
      },
      selectors: { routes: [], containerTypes: [], operationalSites: [], externalCarriers: [], carrierVehicles: [], ports: [] },
      containers: [],
    } as unknown as ShipmentCusWorkspaceDetail;

    ledgerView([lot], { row: lot, detail, line: pseudoLine, mode: 'documents' });

    // Session mounted — the keep-list fields prove the dialog rendered.
    expect(screen.getByText('Chỉnh sửa chứng từ và hãng tàu')).toBeTruthy();
    const grid = document.querySelector('.shipment-container-ledger__editor-grid--docs') as HTMLElement;
    expect(grid).toBeTruthy();
    expect(within(grid).getByText('Số Bill')).toBeTruthy();
    expect(within(grid).getByLabelText('Số tờ khai')).toBeTruthy();
    // CUS-12: no carrier input AND no carrier label on hàng lẻ — the stored
    // carrier (raw.shippingLineName 'Evergreen') never becomes an editable
    // field here (the board's display column keeps it, by design).
    expect(within(grid).queryByLabelText('Hãng tàu')).toBeNull();
    expect(within(grid).queryByText('Hãng tàu')).toBeNull();
  });
});
