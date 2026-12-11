import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ShipmentCusContainerFlatRow,
  ShipmentCusWorkspaceContainerLine,
  ShipmentCusWorkspaceDetail,
} from '@tingting/shared';
import { ShipmentContainerLedger } from './ShipmentContainerLedger';
import type { ShipmentDetailEditMode } from './edit-mode';

vi.mock('../../../api/dispatchPlanningClient', () => ({
  setLclLotRevClass: vi.fn(),
  updateLclTruck: vi.fn(),
  listDispatchFleetResources: vi.fn(async () => ({ items: [] })),
}));
vi.mock('../../../hooks/useCatalogQueries', () => ({
  useVehicleSizeClasses: () => ({ data: [], isLoading: false }),
}));

const access = (mode: 'DIRECT' | 'READ_ONLY' = 'DIRECT') => ({ mode, reason: 'Có thể sửa.' });

const makeRow = (overrides: Partial<ShipmentCusContainerFlatRow> = {}): ShipmentCusContainerFlatRow => ({
  id: 100,
  shipmentId: 2350,
  shipmentVersion: 3,
  ordinal: 1,
  customerId: 7,
  isAdHoc: false,
  customerName: 'LOG COM',
  creatorName: 'Vũ Văn Tiệp',
  creatorCode: 'tiepvv',
  factoryName: 'NEWEB-KHO 1',
  routeName: 'KCN ĐỒNG VĂN, HÀ NAM',
  billOrBookNumber: 'HANGN2383400',
  declarationNumber: null,
  shippingLineName: 'ONE',
  isCombined: false,
  classification: 'SINGLE',
  direction: 'EXPORT',
  containerNumber: null,
  containerTypeLabel: '20DC',
  dispatchStatus: 'COMPLETED',
  carrierName: 'SilverSea',
  carrierType: 'OWN',
  plateNumber: '15H-119.87',
  tripId: null,
  tripStatus: null,
  tripDepartureDate: null,
  actualTruckNo: null,
  billingTruckNo: null,
  revVehicleClassCode: null,
  costVehicleClassCode: null,
  liftSite: 'Bãi GLC',
  dropoffSite: 'Bãi Hà Hưng Hải',
  transportDate: '2026-12-11',
  closingAt: null,
  plannedReturnAt: null,
  customerAppointmentAt: '2026-12-11T01:00:00.000Z',
  customerNotes: 'Lưu ca sáng',
  operationalNotes: 'Cổng 1',
  raw: { containerNumber: null, containerTypeId: 1, cargoWeightKg: null, cargoVolumeCbm: null },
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
    declarationNumber: access(),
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
} as ShipmentCusContainerFlatRow);

const makeLine = (): ShipmentCusWorkspaceContainerLine => ({
  id: 100,
  ordinal: 1,
  containerNumber: null,
  declarationNumber: null,
  containerTypeId: 1,
  containerTypeLabel: '20DC',
  routeId: 2,
  operationalSiteId: 31,
  routeName: 'KCN ĐỒNG VĂN, HÀ NAM',
  dispatchStatus: 'COMPLETED',
  tripId: null,
  tripStatus: null,
  carrierType: 'OWN',
  externalCarrierId: null,
  externalCarrierVehicleId: null,
  carrierName: 'SilverSea',
  plateNumber: '15H-119.87',
  liftSiteId: 31,
  liftSite: 'Bãi GLC',
  dropoffSiteId: 32,
  dropoffSite: 'Bãi Hà Hưng Hải',
  customerAppointmentAt: '2026-12-11T01:00:00.000Z',
  shipmentVersion: 3,
  raw: { containerNumber: null, containerTypeId: 1, cargoWeightKg: null, cargoVolumeCbm: null, routeId: 2 },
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
} as unknown as ShipmentCusWorkspaceContainerLine);

const makeDetail = (line: ShipmentCusWorkspaceContainerLine): ShipmentCusWorkspaceDetail => ({
  summary: {
    id: 2350,
    version: 3,
    cargoMode: 'FCL',
    raw: {
      factoryName: 'NEWEB-KHO 1',
      routeId: 2,
      deliveryLocation: null,
      blNumber: null,
      bookingRef: 'HANGN2383400',
      tradeDirection: 'EXPORT',
      shippingLineName: 'ONE',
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
  containers: [line],
  selectors: {
    routes: [{ id: 2, name: 'KCN ĐỒNG VĂN, HÀ NAM', label: 'KCN ĐỒNG VĂN, HÀ NAM' }],
    ports: [
      { id: 31, code: 'GLC', name: 'Bãi GLC', label: 'GLC · Bãi GLC' },
      { id: 32, code: 'HHH', name: 'Bãi Hà Hưng Hải', label: 'HHH · Bãi Hà Hưng Hải' },
    ],
    operationalSites: [{ id: 31, siteType: 'WAREHOUSE', code: 'GLC', name: 'Bãi GLC', label: 'GLC · Bãi GLC' }],
    externalCarriers: [{ id: 41, name: 'Nhà xe Bắc', shortName: null, label: 'Nhà xe Bắc' }],
    carrierVehicles: [{ id: 51, carrierId: 41, licensePlate: '15C-123.45', label: '15C-123.45' }],
    containerTypes: [{ id: 1, code: '20DC', name: '20DC', label: '20DC' }],
  },
} as unknown as ShipmentCusWorkspaceDetail);

function mockDesktopGeometry(
  anchorRect: { top: number; left: number; width: number; height: number },
  editorSize: { width: number; height: number } = { width: 420, height: 304 },
) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('shipment-container-ledger__cell-editor')) {
      return {
        x: anchorRect.left,
        y: anchorRect.top,
        top: anchorRect.top,
        left: anchorRect.left,
        width: anchorRect.width,
        height: anchorRect.height,
        right: anchorRect.left + anchorRect.width,
        bottom: anchorRect.top + anchorRect.height,
        toJSON: () => ({}),
      } as DOMRect;
    }
    return { x: 0, y: 0, top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0, toJSON: () => ({}) } as DOMRect;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('shipment-container-ledger__inline-editor') ? editorSize.width : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('shipment-container-ledger__inline-editor') ? editorSize.height : 0;
  });
}

function renderOpenEditor(mode: ShipmentDetailEditMode) {
  const row = makeRow();
  const line = makeLine();
  const detail = makeDetail(line);
  return render(
    <MemoryRouter>
      <ShipmentContainerLedger
        rows={[row]}
        totalContainers={1}
        today="2026-12-11"
        sort={null}
        onSortChange={vi.fn()}
        activeEdit={{ row, detail, line, mode }}
        editLoadingRowId={null}
        editError={null}
        onStartEdit={vi.fn()}
        onCancelEdit={vi.fn()}
        onSaveIdentity={vi.fn(async () => {})}
        onSaveDocuments={vi.fn(async () => {})}
        onSaveContainer={vi.fn(async () => {})}
        onSaveRoute={vi.fn(async () => {})}
        onSaveVehicle={vi.fn(async () => {})}
        onSaveSchedule={vi.fn(async () => {})}
        onSaveNotes={vi.fn(async () => {})}
        hiddenColumns={[]}
      />
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('inline editor viewport floating and upward flip when table clips below', () => {
  it('floats the 1-row documents editor out of the scroll clip box with all 5 fields and Save/Cancel intact', () => {
    mockDesktopGeometry({ top: 365, left: 557, width: 128, height: 109 }, { width: 420, height: 304 });
    const { container } = renderOpenEditor('documents');

    const editor = container.querySelector<HTMLElement>('td[data-label="Số tờ khai"] .shipment-container-ledger__inline-editor');
    expect(editor).not.toBeNull();
    expect(editor!.classList.contains('shipment-container-ledger__inline-editor--floating')).toBe(true);
    // Anchor bottom 474 + 4px gap = 478px; fits comfortably in 900px viewport (bottom 782 <= 888).
    expect(editor!.style.getPropertyValue('--led-editor-top')).toBe('478px');
    expect(editor!.style.getPropertyValue('--led-editor-left')).toBe('557px');

    const scope = within(editor!);
    expect(scope.getByLabelText('Số Booking')).toBeTruthy();
    expect(scope.getByLabelText('Số tờ khai')).toBeTruthy();
    expect(scope.getByRole('button', { name: /Nhập \/ Xuất/ })).toBeTruthy();
    expect(scope.getByLabelText('Hãng tàu')).toBeTruthy();
    expect(scope.getByLabelText('Số cont')).toBeTruthy();
    expect(scope.getByRole('button', { name: /^Lưu chứng từ và hãng tàu/ })).toBeTruthy();
    expect(scope.getByRole('button', { name: /^Hủy chứng từ và hãng tàu/ })).toBeTruthy();
  });

  it('flips the documents editor ABOVE the cell when opened on the last row without enough room below', () => {
    mockDesktopGeometry({ top: 664, left: 557, width: 128, height: 108 }, { width: 420, height: 304 });
    const { container } = renderOpenEditor('documents');

    const editor = container.querySelector<HTMLElement>('.shipment-container-ledger__inline-editor');
    expect(editor).not.toBeNull();
    expect(editor!.classList.contains('shipment-container-ledger__inline-editor--floating')).toBe(true);
    // spaceBelow = 900 - 772 - 4 - 12 = 112 < 304; flips above: 664 - 4 - 304 = 356px.
    const topPx = Number.parseInt(editor!.style.getPropertyValue('--led-editor-top'), 10);
    expect(topPx).toBe(356);
    expect(topPx + 304).toBeLessThanOrEqual(664);
  });

  it.each<[ShipmentDetailEditMode, 'start' | 'end']>([
    ['identity', 'start'],
    ['container', 'start'],
    ['route', 'start'],
    ['schedule', 'end'],
    ['vehicle', 'end'],
    ['notes', 'end'],
  ])('applies the same viewport floating and flip mechanism to %s (%s-aligned)', (mode, align) => {
    mockDesktopGeometry({ top: 670, left: 900, width: 125, height: 108 }, { width: 420, height: 300 });
    const { container } = renderOpenEditor(mode);

    const editor = container.querySelector<HTMLElement>('.shipment-container-ledger__inline-editor');
    expect(editor).not.toBeNull();
    expect(editor!.classList.contains('shipment-container-ledger__inline-editor--floating')).toBe(true);
    const topPx = Number.parseInt(editor!.style.getPropertyValue('--led-editor-top'), 10);
    // Flips above: 670 - 4 - 300 = 366px
    expect(topPx).toBe(366);
    const expectedLeft = align === 'start' ? 900 : 900 + 125 - 420;
    expect(editor!.style.getPropertyValue('--led-editor-left')).toBe(`${expectedLeft}px`);
  });

  it('keeps the phone (<=640px) bottom sheet portaled to body without floating desktop positioning', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockImplementation((query: string) => ({
      matches: query === '(max-width: 640px)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })));
    mockDesktopGeometry({ top: 365, left: 10, width: 350, height: 80 }, { width: 390, height: 420 });
    renderOpenEditor('documents');

    const sheet = document.body.querySelector<HTMLElement>('.shipment-container-ledger__inline-editor--sheet');
    expect(sheet).not.toBeNull();
    expect(sheet!.classList.contains('shipment-container-ledger__inline-editor--floating')).toBe(false);
    expect(sheet!.style.getPropertyValue('--led-editor-top')).toBe('');
  });

  it('CSS fixes floating desktop editors in the >=1119px table band while preserving <=1118px static card mode', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/pages/ShipmentContainersPage.css'), 'utf8');
    const desktopBand = css.match(/@container shipments-detail \(min-width:\s*1119px\)\s*\{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(desktopBand).not.toBe('');
    expect(desktopBand).toMatch(/\.shipment-container-ledger__inline-editor--floating[\s\S]*?position:\s*fixed;/);
    expect(desktopBand).toMatch(/top:\s*var\(--led-editor-top\);/);
    expect(desktopBand).toMatch(/left:\s*var\(--led-editor-left\);/);
    expect(desktopBand).toMatch(/right:\s*auto;/);
    expect(desktopBand).toMatch(/overflow-y:\s*auto;/);
    // Card mode <=1118px stays in-flow static.
    expect(css).toMatch(/@container shipments-detail \(max-width:\s*1118px\)[\s\S]*\.shipment-container-ledger__cell-editor > \.shipment-container-ledger__inline-editor\s*\{[^}]*position:\s*static;/);
  });
});
