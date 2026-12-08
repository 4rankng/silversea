/**
 * SIL-1526 follow-through (defect D2) — the /shipments-detail ledger must not
 * read `isLotLevel` as synonymous-with-LCL. Since 2c782adf EVERY container-less
 * lot gets a lot-level row (the shared lotRowClassificationFallback: LCL→LCL,
 * FCL/null→SINGLE, ghép→COMBINED), but the row's hàng-lẻ chrome — "Nhập lẻ",
 * "Lô hàng lẻ", the cước/xe hints and the BKS thực/ảo editors — belongs to an
 * LCL-CLASSIFIED lot only. A container-less SINGLE lot renders neutral labels
 * matching the Tổng quan ("Đơn", plain "Nhập", badge Nhập·Cont) and no LCL
 * controls; the real LCL row (R4-class fixture) keeps its exact render.
 *
 * Fixtures parse through the SHARED wire schema (sil548 harness pattern), so a
 * stale classification on the wire breaks here at parse time like it would on
 * the real page.
 */
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { shipmentCusContainerFlatRowSchema, type ShipmentCusContainerFlatRow } from '@tingting/shared';

vi.mock('../../../api/dispatchPlanningClient', () => ({
  setLclLotRevClass: vi.fn(),
  updateLclTruck: vi.fn(),
  listDispatchFleetResources: vi.fn(async () => ({ items: [] })),
}));
vi.mock('../../../hooks/useCatalogQueries', () => ({
  useVehicleSizeClasses: () => ({ data: [], isLoading: false }),
}));

import { ShipmentContainerLedger } from './ShipmentContainerLedger';

const access = (mode: 'DIRECT' | 'READ_ONLY' = 'DIRECT') => ({ mode, reason: 'trường kiểm thử' });

const lotRow = (overrides: Partial<ShipmentCusContainerFlatRow> = {}): ShipmentCusContainerFlatRow =>
  shipmentCusContainerFlatRowSchema.parse({
    id: -2059,
    shipmentId: 2059,
    shipmentVersion: 3,
    ordinal: 1,
    customerId: 1,
    isAdHoc: false,
    customerName: 'LOG COM',
    creatorName: null,
    creatorCode: null,
    factoryName: null,
    routeName: null,
    billOrBookNumber: 'SIL1526-R1',
    declarationNumber: null,
    shippingLineName: null,
    isCombined: false,
    classification: 'SINGLE',
    direction: 'IMPORT',
    containerNumber: null,
    containerTypeLabel: null,
    dispatchStatus: 'AWAITING_VEHICLE',
    carrierName: null,
    carrierType: null,
    plateNumber: null,
    tripId: null,
    tripStatus: null,
    tripDepartureDate: null,
    actualTruckNo: null,
    billingTruckNo: null,
    revVehicleClassCode: null,
    costVehicleClassCode: null,
    revGroupId: null,
    costGroupId: null,
    revFreightManual: null,
    liftSite: null,
    dropoffSite: null,
    transportDate: '2026-12-08',
    closingAt: null,
    plannedReturnAt: null,
    customerAppointmentAt: null,
    customerNotes: null,
    operationalNotes: null,
    raw: { containerNumber: null, containerTypeId: null, cargoWeightKg: null, cargoVolumeCbm: null },
    fieldAccess: {
      operationalSiteId: access(),
      containerNumber: access('READ_ONLY'),
      containerTypeId: access('READ_ONLY'),
      cargoWeightKg: access('READ_ONLY'),
      cargoVolumeCbm: access('READ_ONLY'),
      routeId: access(),
      liftSiteId: access(),
      dropoffSiteId: access(),
    },
    shipmentFieldAccess: {
      customerId: access(),
      factoryName: access(),
      routeId: access(),
      deliveryLocation: access(),
      blNumber: access(),
      bookingRef: access(),
      declarationNumber: access(),
      tradeDirection: access(),
      shippingLineName: access(),
      packageCount: access(),
      packageType: access(),
      cargoWeightKg: access(),
      cargoVolumeCbm: access(),
      customsCutoffAt: access(),
      closingAt: access(),
      plannedReturnAt: access(),
      customerNotes: access(),
      operationalNotes: access(),
    },
    informationStatus: 'MISSING',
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
    isLotLevel: true,
    ...overrides,
  });

function ledgerView(rows: ShipmentCusContainerFlatRow[], props: Record<string, unknown> = {}) {
  return render(
    <MemoryRouter>
      <ShipmentContainerLedger
        rows={rows}
        totalContainers={rows.length}
        today="2026-12-08"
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
        {...props}
      />
    </MemoryRouter>,
  );
}

const rowCell = (bill: string, label: string) =>
  screen.getByText(bill).closest('tr')!.querySelector(`td[data-label="${label}"]`)!;

describe('SIL-1526 — container-less SINGLE lot row renders neutral, not hàng lẻ (defect D2)', () => {
  it('FCL/null lot (SINGLE): plain "Nhập", neutral lot spec, no LCL hint/controls, PHÂN LOẠI "Đơn"', () => {
    ledgerView([lotRow()]);

    // Direction cell reads plain "Nhập" — "Nhập lẻ" is the LCL reading only.
    const directionCell = rowCell('SIL1526-R1', 'Nhập/Xuất');
    expect(directionCell.querySelector('.shipment-container-ledger__direction')!.textContent).toBe('Nhập');

    // THÔNG SỐ cell: the neutral lot identity — never "Lô hàng lẻ".
    const specCell = rowCell('SIL1526-R1', 'Thông số container');
    expect(within(specCell as HTMLElement).getByText('lô SIL1526-R1')).toBeTruthy();
    expect(within(specCell as HTMLElement).queryByText('Lô hàng lẻ')).toBeNull();
    expect(within(specCell as HTMLElement).queryByText('Chưa chọn loại xe tính cước')).toBeNull();
    expect(within(specCell as HTMLElement).queryByRole('button', { name: /Sửa cước thu khách/ })).toBeNull();

    // PHÂN XE cell: neutral pending line, no LCL BKS chrome.
    const vehicleCell = rowCell('SIL1526-R1', 'Phân xe');
    expect(within(vehicleCell as HTMLElement).getByText('Chưa phân xe')).toBeTruthy();
    expect(within(vehicleCell as HTMLElement).queryByRole('button', { name: /Nhập BKS/ })).toBeNull();

    // PHÂN LOẠI tag matches the Tổng quan: "Đơn" for SINGLE.
    const scheduleCell = rowCell('SIL1526-R1', 'Lịch trình');
    expect(within(scheduleCell as HTMLElement).getByText('Đơn')).toBeTruthy();
  });

  it('ghép lot (COMBINED fallback): neutral spec + "Đóng kết hợp" badge, no LCL controls', () => {
    ledgerView([lotRow({ classification: 'COMBINED', isCombined: true, direction: 'EXPORT' })]);

    const directionCell = rowCell('SIL1526-R1', 'Nhập/Xuất');
    expect(directionCell.querySelector('.shipment-container-ledger__direction')!.textContent).toBe('Xuất');

    const specCell = rowCell('SIL1526-R1', 'Thông số container');
    expect(within(specCell as HTMLElement).getByText('lô SIL1526-R1')).toBeTruthy();
    expect(within(specCell as HTMLElement).queryByText('Chưa chọn loại xe tính cước')).toBeNull();
    expect(within(specCell as HTMLElement).getByText('Đóng kết hợp')).toBeTruthy();

    const vehicleCell = rowCell('SIL1526-R1', 'Phân xe');
    expect(within(vehicleCell as HTMLElement).queryByRole('button', { name: /Nhập BKS/ })).toBeNull();
  });

  it('merge mode offers the ghép checkbox to LCL lots only — SINGLE lot keeps the muted dash', () => {
    const onSelectLot = vi.fn();
    ledgerView(
      [
        lotRow({ id: -2060, shipmentId: 2060, billOrBookNumber: 'SIL1526-R4', classification: 'LCL' }),
        lotRow(),
      ],
      { mergeMode: true, selectedLotIds: new Set<number>(), onSelectLot },
    );

    const lclCell = rowCell('SIL1526-R4', 'Chọn');
    expect(lclCell.querySelector('input[type="checkbox"]')).toBeTruthy();
    const singleCell = rowCell('SIL1526-R1', 'Chọn');
    expect(singleCell.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it('the real LCL lot row keeps its exact hàng-lẻ render (R4 regression pin)', () => {
    ledgerView([lotRow({ billOrBookNumber: 'SIL1526-R4', classification: 'LCL' })]);

    const directionCell = rowCell('SIL1526-R4', 'Nhập/Xuất');
    expect(directionCell.querySelector('.shipment-container-ledger__direction')!.textContent).toBe('Nhập lẻ');

    const specCell = rowCell('SIL1526-R4', 'Thông số container');
    expect(within(specCell as HTMLElement).getByText('Lô hàng lẻ')).toBeTruthy();
    expect(within(specCell as HTMLElement).getByText('Chưa chọn loại xe tính cước')).toBeTruthy();
    expect(within(specCell as HTMLElement).getByRole('button', { name: 'Sửa cước thu khách cho lô SIL1526-R4' })).toBeTruthy();

    const vehicleCell = rowCell('SIL1526-R4', 'Phân xe');
    expect(within(vehicleCell as HTMLElement).getByRole('button', { name: 'Nhập BKS thực cho lô SIL1526-R4' })).toBeTruthy();

    const scheduleCell = rowCell('SIL1526-R4', 'Lịch trình');
    expect(within(scheduleCell as HTMLElement).getByText('Lẻ')).toBeTruthy();
  });
});
