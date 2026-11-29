/**
 * SIL-1415 (id 1856) — CUS-04 pins on the Chi tiết lô container editor.
 *
 * Case: testplan/cases/case-SIL-1415-cus04-goai-y-loai-cont.md
 * QA-R13-FIVE (29/11, "trong CUS"): focus ô Số cont → Tab → gõ '20' —
 * 0 gợi ý hiện ra, phải thoát keyboard để chọn loại. Root cause: the editor's
 * Loại container was a click-only `SearchableSelect` (button trigger + inner
 * search popover) — typing on the closed trigger could never surface
 * suggestions. The field is the type-to-open combobox now (same primitive the
 * create-form picker runs):
 *   1. typing opens the menu and filters it (openOnType 20260921_1);
 *   2. bare focus never opens;
 *   3. Tab leaving Số container opens the Loại menu (paired-field hand-off,
 *      card 20261002_272);
 *   4. Arrow Down + Enter commits the pick.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

const access = (mode: 'DIRECT' | 'READ_ONLY' = 'DIRECT', reason = 'trường kiểm thử') => ({ mode, reason } as { mode: 'DIRECT' | 'READ_ONLY'; reason: string });

const CONT_NUMBER = 'MSKU6590005';

const row = (overrides: Partial<ShipmentCusContainerFlatRow> = {}) => ({
  id: 55,
  shipmentId: 5,
  shipmentVersion: 3,
  ordinal: 5,
  customerId: 1,
  customerName: 'LOG COM',
  factoryName: null,
  routeName: null,
  billOrBookNumber: 'EGLV-R13-FIVE',
  declarationNumber: null,
  shippingLineName: 'Evergreen',
  isCombined: false,
  classification: 'SINGLE',
  direction: 'IMPORT',
  containerNumber: CONT_NUMBER,
  containerTypeLabel: '40HC',
  dispatchStatus: 'AWAITING_VEHICLE',
  carrierName: null,
  carrierType: null,
  plateNumber: null,
  actualTruckNo: null,
  billingTruckNo: null,
  revVehicleClassCode: null,
  costVehicleClassCode: null,
  liftSite: null,
  dropoffSite: null,
  transportDate: '2026-11-03',
  closingAt: null,
  plannedReturnAt: null,
  customerAppointmentAt: null,
  customerNotes: null,
  operationalNotes: null,
  raw: { containerNumber: CONT_NUMBER, containerTypeId: 3, cargoWeightKg: '24000', cargoVolumeCbm: '33.0' },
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
  dropoffSiteEditable: false,
  routeEditable: false,
  customerAppointmentEditable: false,
  scheduleEditable: false,
  isLotLevel: undefined,
  ...overrides,
}) as ShipmentCusContainerFlatRow;

const line = (overrides: Partial<ShipmentCusWorkspaceContainerLine> = {}): ShipmentCusWorkspaceContainerLine => ({
  id: 55,
  ordinal: 5,
  operationalSiteId: null,
  factoryName: null,
  containerNumber: CONT_NUMBER,
  declarationNumber: null,
  containerTypeId: 3,
  containerTypeLabel: '40HC',
  routeId: null,
  routeName: null,
  dispatchStatus: 'AWAITING_VEHICLE',
  tripId: null,
  tripStatus: null,
  tripDepartureDate: null,
  carrierType: null,
  externalCarrierId: null,
  externalCarrierVehicleId: null,
  carrierName: null,
  plateNumber: null,
  liftSiteId: null,
  liftSite: null,
  dropoffSiteId: null,
  dropoffSite: null,
  customerAppointmentAt: null,
  raw: { containerNumber: CONT_NUMBER, containerTypeId: 3, cargoWeightKg: '24000', cargoVolumeCbm: '33.0', routeId: null },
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
    carrierEditable: false,
    plateEditable: false,
    containerTypeEditable: true,
    routeEditable: false,
    liftSiteEditable: false,
    dropoffSiteEditable: false,
    customerAppointmentEditable: false,
  },
  shipmentVersion: 3,
  relatedTripVersion: null,
  ...overrides,
});

const detail = (): ShipmentCusWorkspaceDetail => ({
  summary: {
    id: 5,
    version: 3,
    cargoMode: 'FCL',
    operational: { transportDateEditable: false },
    raw: {
      factoryName: null, routeId: null, deliveryLocation: null,
      blNumber: 'EGLV-R13-FIVE', bookingRef: null, tradeDirection: 'IMPORT',
      shippingLineName: 'Evergreen', declarationNumber: null,
    },
    fieldAccess: {
      customerId: access(), factoryName: access(), routeId: access(), deliveryLocation: access(),
      blNumber: access(), bookingRef: access(), declarationNumber: access(),
      tradeDirection: access(), shippingLineName: access(),
    },
  },
  containers: [line()],
  selectors: {
    routes: [],
    containerTypes: [
      { id: 1, code: '20DC', name: "20' Dry", label: "20DC — 20' Dry" },
      { id: 2, code: '20HC', name: "20' High Cube", label: "20HC — 20' High Cube" },
      { id: 3, code: '40HC', name: "40' High Cube", label: "40HC — 40' High Cube" },
    ],
    operationalSites: [],
    externalCarriers: [],
    carrierVehicles: [],
    ports: [],
  },
} as unknown as ShipmentCusWorkspaceDetail);

function renderContainerEditor() {
  const activeRow = row();
  const activeLine = line();
  const onSaveContainer = vi.fn(async () => {});
  render(
    <MemoryRouter>
      <ShipmentContainerLedger
        rows={[activeRow]}
        totalContainers={1}
        today="2026-11-03"
        sort={null}
        onSortChange={vi.fn()}
        activeEdit={{ row: activeRow, detail: detail(), line: activeLine, mode: 'container' }}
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
        onSaveContainer={onSaveContainer}
      />
    </MemoryRouter>,
  );
  const number = screen.getByLabelText('Số container') as HTMLInputElement;
  const combo = screen.getByRole('combobox', { name: 'Loại container' }) as HTMLInputElement;
  return { onSaveContainer, number, combo };
}

describe('ShipmentContainerLedger — SIL-1415 (CUS-04) type-to-open Loại cont', () => {
  it('typing after Tab surfaces the matching types and filters the menu (QA-R13-FIVE AC)', async () => {
    const { combo } = renderContainerEditor();
    combo.focus();
    fireEvent.change(combo, { target: { value: '20' } });

    expect(await screen.findByRole('option', { name: /20DC/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /20HC/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /40HC/ })).toBeNull();
  });

  it('bare focus never opens the menu (20260921_1)', async () => {
    const { combo } = renderContainerEditor();
    combo.focus();
    await waitFor(() => expect(document.activeElement).toBe(combo));
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 20);
    await promise;
    expect(screen.queryByRole('option')).toBeNull();
  });

  it('Tab leaving Số container opens the Loại menu (paired-field hand-off, card 20261002_272)', async () => {
    const { number } = renderContainerEditor();
    fireEvent.keyDown(number, { key: 'Tab' });
    expect(await screen.findByRole('option', { name: /20DC/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /40HC/ })).toBeTruthy();
  });

  it('Arrow Down + Enter commits the typed pick', async () => {
    const { combo, onSaveContainer } = renderContainerEditor();
    combo.focus();
    fireEvent.change(combo, { target: { value: '20' } });
    await screen.findByRole('option', { name: /20DC/ });
    fireEvent.keyDown(combo, { key: 'ArrowDown' });
    fireEvent.keyDown(combo, { key: 'Enter' });

    await waitFor(() => expect(combo.value).toContain('20DC'));
    // Picking is not saving — the editor's Lưu path stays the operator's call.
    expect(onSaveContainer).not.toHaveBeenCalled();
  });
});
