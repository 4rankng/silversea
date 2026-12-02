// SIL-1508 (DIS-09) — CUS detail readback: the lot drawer's Nhà xe / BKS line
// shows the recorded external driver contact ('Tài xế: …') beside carrier +
// plate, so every authorized role can DISCOVER the pair saved through the
// vehicle editor without opening the edit dialog. Blank pairs render exactly
// as before.
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  ShipmentCusWorkspaceContainerLine,
  ShipmentCusWorkspaceDetail,
  ShipmentCusWorkspaceListItem,
} from '@tingting/shared';
import { CusLotView } from './CusLotView';

function makeLine(overrides: Record<string, unknown> & { id: number; ordinal: number }): ShipmentCusWorkspaceContainerLine {
  return {
    operationalSiteId: null,
    containerNumber: `MSKU${String(100000 + overrides.id).slice(0, 7)}0`,
    declarationNumber: null,
    containerTypeId: null,
    containerTypeLabel: '40DC',
    routeId: null,
    routeName: null,
    dispatchStatus: 'CREATED',
    tripId: 55,
    tripStatus: 'CREATED',
    carrierType: 'EXTERNAL',
    externalCarrierId: null,
    externalCarrierVehicleId: null,
    carrierName: 'ĐĂNG QUÂN',
    plateNumber: null,
    liftSiteId: null,
    liftSite: null,
    dropoffSiteId: null,
    dropoffSite: null,
    customerAppointmentAt: null,
    raw: { containerNumber: null, containerTypeId: null, cargoWeightKg: null, cargoVolumeCbm: null, routeId: null },
    fieldAccess: {},
    permissions: {
      carrierEditable: false, plateEditable: false, containerTypeEditable: false,
      routeEditable: false, liftSiteEditable: false, dropoffSiteEditable: false,
      customerAppointmentEditable: false,
    },
    shipmentVersion: 1,
    relatedTripVersion: null,
    ...overrides,
  } as ShipmentCusWorkspaceContainerLine;
}

function makeItem(): ShipmentCusWorkspaceListItem {
  return {
    id: 77,
    customerName: 'Khách SIL-1508',
    cargoMode: 'FCL',
    isCombined: false,
    declarationNumbers: [],
    billOrBookNumber: 'BILL-1508',
    shippingLineName: null,
    appointmentGroups: [],
    plannedReturnAt: null,
    customerNotes: null,
    operationalNotes: null,
    raw: { tradeDirection: 'IMPORT', isAdHoc: false },
    operational: { scheduleReadiness: 'SCHEDULED', vehicleReadiness: 'READY', missingCarrierContainers: 0, missingPlateContainers: 0 },
    finance: { isLoss: false, hasPendingRecovery: false, customerChargeTotalsAvailable: false, customerInvoiceTotal: null, customerNoInvoiceTotal: null, totalCost: null },
    documentCustody: { status: 'NONE', label: null },
    accountingConfirmation: { status: 'PENDING' },
    activeLock: null,
    action: { kind: 'NONE', enabled: false },
    debitNote: { available: true },
  } as unknown as ShipmentCusWorkspaceListItem;
}

function makeDetail(lines: ShipmentCusWorkspaceContainerLine[]): ShipmentCusWorkspaceDetail {
  return { summary: makeItem(), containers: lines, selectors: { operationalSites: [] } } as unknown as ShipmentCusWorkspaceDetail;
}

function renderView(lines: ShipmentCusWorkspaceContainerLine[], itemOverrides: Record<string, unknown> = {}) {
  const item = { ...makeItem(), ...itemOverrides } as ShipmentCusWorkspaceListItem;
  return render(
    <CusLotView
      item={item}
      detail={{ ...makeDetail(lines), summary: item }}
      loading={false}
      onRetry={() => {}}
      onUpdateExternalPlate={vi.fn()}
    />,
  );
}

describe('CusLotView — SIL-1508 external driver contact readback', () => {
  it('shows the recorded pair beside carrier + plate on the Nhà xe / BKS line', () => {
    renderView([makeLine({
      id: 11,
      ordinal: 1,
      plateNumber: '60H-1508.98',
      externalDriverName: 'Nguyễn Văn Tài',
      externalDriverPhone: '0912345678',
    })]);
    expect(screen.getByText('ĐĂNG QUÂN · 60H-1508.98 · Tài xế: Nguyễn Văn Tài · 0912345678')).toBeTruthy();
  });

  it('a line without a recorded contact renders exactly as before', () => {
    renderView([makeLine({ id: 21, ordinal: 1, plateNumber: '60H-1508.98' })]);
    expect(screen.getByText('ĐĂNG QUÂN · 60H-1508.98')).toBeTruthy();
    expect(screen.queryByText(/Tài xế:/)).toBeNull();
  });

  // Containerless LCL limb (staging repro lot 1995, 02/12): the lot owns no
  // container line, so the pair must read back at lot level from the
  // summary's assignment chips.
  it('a containerless LCL lot prints the Tài xế fact from the summary chip pair', () => {
    renderView([], {
      cargoMode: 'LCL',
      carrierAssignments: [{ carrierName: 'QA BIZ29 Carrier', plateNumber: '15C-992.74', externalDriverName: 'Nguyen Van Tai Xe Ngoai', externalDriverPhone: '0901234567' }],
    });
    expect(screen.getByText('Tài xế')).toBeTruthy();
    expect(screen.getByText('Nguyen Van Tai Xe Ngoai · 0901234567')).toBeTruthy();
  });

  it('a chip without a recorded pair adds no Tài xế fact', () => {
    renderView([], {
      cargoMode: 'LCL',
      carrierAssignments: [{ carrierName: 'QA BIZ29 Carrier', plateNumber: '15C-992.74' }],
    });
    expect(screen.queryByText('Tài xế')).toBeNull();
  });
});
