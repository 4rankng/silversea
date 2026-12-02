// SIL-1508 (DIS-09) — the chi tiết lô page's PHÂN XE readback: the recorded
// external driver contact ('Tài xế: tên · sđt') renders on /shipments/:id from
// the detail wire's assignment chips (live trip contact else planned). The
// containerless-LCL repro (staging lot 1995, 02/12) owns no container line, so
// these rows are the page's ONLY place the pair can appear; a lot with no
// recorded contact renders exactly as before, and a repeated contact across
// assignments collapses to one row.
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ShipmentClientModule from '../api/shipmentClient';

const { getBootstrap, getShipmentDetail, listOperationalSites, listSharedWarehouseSites, checkShipmentReferenceDuplicate, userRole } = vi.hoisted(() => ({
  getBootstrap: vi.fn(),
  getShipmentDetail: vi.fn(),
  listOperationalSites: vi.fn(),
  listSharedWarehouseSites: vi.fn(),
  checkShipmentReferenceDuplicate: vi.fn(),
  userRole: { current: 'CUS' as string | undefined },
}));

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ user: userRole.current == null ? null : { role: userRole.current } }),
}));
vi.mock('../api/tripClient', () => ({ tripClient: { getBootstrap } }));
vi.mock('../features/shipments/create/FreightPreviewCard', () => ({ FreightPreviewCard: () => null }));
vi.mock('../api/shipmentDuplicateClient', () => ({ checkShipmentReferenceDuplicate }));
vi.mock('../features/shipments/detail/ShipmentExternalPlateSection', () => ({
  ShipmentExternalPlateSection: () => null,
}));
vi.mock('../api/shipmentClient', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  getShipmentDetail,
  listOperationalSites,
  listSharedWarehouseSites,
}));

import { ToastProvider } from '../components/shared/Toast';
import ShipmentDetailPage from './ShipmentDetailPage';

function lotDetail(carrierAssignments: ShipmentClientModule.ShipmentDetail['carrierAssignments']): ShipmentClientModule.ShipmentDetail {
  const detail = {
    accountingLock: null,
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
      blNumber: 'QA-DEC01-DIS10-SINGLE',
      shippingLineName: null,
      declarationNumber: null,
      tradeDirection: 'IMPORT',
      cargoMode: 'LCL',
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
      packageCount: 3,
      packageType: 'Pallet',
      operationalNotes: '',
    },
    declarations: [],
    containers: [],
    documents: [],
    statusHistory: [],
    carrierAssignments,
  };
  return detail as unknown as ShipmentClientModule.ShipmentDetail;
}

function renderDetail() {
  return render(
    <MemoryRouter initialEntries={['/shipments/1995']}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <Routes>
            <Route path="/shipments/:id" element={<ShipmentDetailPage />} />
          </Routes>
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('ShipmentDetailPage — SIL-1508 external driver contact readback', { timeout: 20000 }, () => {
  beforeEach(() => {
    getBootstrap.mockReset();
    getShipmentDetail.mockReset();
    listOperationalSites.mockReset();
    listSharedWarehouseSites.mockReset();
    checkShipmentReferenceDuplicate.mockReset();
    userRole.current = 'CUS';
    listSharedWarehouseSites.mockResolvedValue([]);
    listOperationalSites.mockResolvedValue([]);
    getBootstrap.mockResolvedValue({
      customers: [{ id: 1, name: 'KH A' }],
      routes: [{ id: 7, name: 'Route A' }],
    });
  });

  it('the recorded pair renders as the PHÂN XE row on a containerless LCL lot', async () => {
    getShipmentDetail.mockResolvedValue(lotDetail([{
      fulfillmentId: 266,
      fulfillmentVersion: 2,
      shipmentContainerId: null,
      containerTypeCode: null,
      containerTypeName: null,
      carrierType: 'EXTERNAL',
      externalCarrierId: 3,
      externalCarrierName: 'HÀ AN',
      externalDriverName: 'Nguyen Van Tai Xe Ngoai',
      externalDriverPhone: '0901234567',
    }]));
    renderDetail();
    expect(await screen.findByText('Tài xế: Nguyen Van Tai Xe Ngoai · 0901234567')).toBeTruthy();
  });

  it('a repeated contact across assignments collapses to one row', async () => {
    getShipmentDetail.mockResolvedValue(lotDetail([
      {
        fulfillmentId: 266, fulfillmentVersion: 2, shipmentContainerId: null, containerTypeCode: null,
        containerTypeName: null, carrierType: 'EXTERNAL', externalCarrierId: 3, externalCarrierName: 'HÀ AN',
        externalDriverName: 'Nguyen Van Tai Xe Ngoai', externalDriverPhone: '0901234567',
      },
      {
        fulfillmentId: 267, fulfillmentVersion: 1, shipmentContainerId: null, containerTypeCode: null,
        containerTypeName: null, carrierType: 'EXTERNAL', externalCarrierId: 3, externalCarrierName: 'HÀ AN',
        externalDriverName: 'Nguyen Van Tai Xe Ngoai', externalDriverPhone: '0901234567',
      },
    ]));
    renderDetail();
    expect(await screen.findAllByText('Tài xế: Nguyen Van Tai Xe Ngoai · 0901234567')).toHaveLength(1);
  });

  it('a lot without a recorded contact renders exactly as before', async () => {
    getShipmentDetail.mockResolvedValue(lotDetail([{
      fulfillmentId: 266,
      fulfillmentVersion: 2,
      shipmentContainerId: null,
      containerTypeCode: null,
      containerTypeName: null,
      carrierType: 'EXTERNAL',
      externalCarrierId: 3,
      externalCarrierName: 'HÀ AN',
    }]));
    renderDetail();
    await screen.findByText('Chi tiết lô hàng');
    expect(screen.queryByText(/Tài xế:/)).toBeNull();
  });
});
