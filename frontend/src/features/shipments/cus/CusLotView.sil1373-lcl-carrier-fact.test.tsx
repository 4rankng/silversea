/**
 * SIL-1373 (CUS-12, SS29) — 'Hãng tàu' is an FCL-only field (Folio ch.3/10):
 * the CUS lot drawer (Tổng quan lô hàng — QA repro surface /shipments/:id)
 * shows the carrier fact ONLY on FCL; an LCL lot keeps its bill + declaration
 * facts and never prints the stored carrier. Display gating only — the data
 * stays untouched (edit/save paths keep the omit-key law, 601df84d).
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type {
  ShipmentCusWorkspaceDetail,
  ShipmentCusWorkspaceListItem,
} from '@tingting/shared';
import { CusLotView } from './CusLotView';

function makeItem(
  overrides: Partial<ShipmentCusWorkspaceListItem> & { cargoMode: 'FCL' | 'LCL'; shippingLineName: string | null },
): ShipmentCusWorkspaceListItem {
  return {
    id: 77,
    customerName: 'Khách SIL-1373',
    isCombined: false,
    declarationNumbers: ['TK-1373'],
    billOrBookNumber: 'BILL-1373',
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
    ...overrides,
  } as unknown as ShipmentCusWorkspaceListItem;
}

function renderLot(cargoMode: 'FCL' | 'LCL', shippingLineName: string | null) {
  const item = makeItem({ cargoMode, shippingLineName });
  const detail = {
    summary: item,
    containers: [],
    selectors: { operationalSites: [] },
  } as unknown as ShipmentCusWorkspaceDetail;
  return render(
    <CusLotView
      item={item}
      detail={detail}
      loading={false}
      error={undefined}
      onRetry={() => {}}
      canEditDeclaration={false}
      declarationLockReason={null}
      declarationActions={undefined}
    />,
  );
}

describe('SIL-1373 CUS-12 — Hãng tàu fact renders on FCL only', () => {
  it('LCL: no carrier fact at all — the stored carrier never leaks into the view', () => {
    renderLot('LCL', 'Evergreen');
    expect(screen.queryByText('Hãng tàu')).toBeNull();
    expect(screen.queryByText('Evergreen')).toBeNull();
    // CUS-12 keep-list: LCL giữ Số Bill + Số tờ khai.
    expect(screen.getByText('Số bill/booking')).toBeTruthy();
    expect(screen.getByText(/^Số tờ khai/)).toBeTruthy();
  });

  it('FCL: the carrier fact renders with the stored name', () => {
    renderLot('FCL', 'Evergreen');
    expect(screen.getByText('Hãng tàu')).toBeTruthy();
    expect(screen.getByText('Evergreen')).toBeTruthy();
  });
});
