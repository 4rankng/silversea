import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiModule from '../../lib/api';

const { apiMock, eventsMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn() },
  eventsMock: { listPortalShipmentEvents: vi.fn(), acknowledgePortalEvent: vi.fn() },
}));

vi.mock('../../lib/api', async (importOriginal) => {
  const original = await importOriginal<typeof ApiModule>();
  return { ...original, api: apiMock };
});

vi.mock('../../api/customerServiceFinanceClient', () => ({
  customerServiceFinanceClient: eventsMock,
}));

vi.mock('./CustomerPortalScope', () => ({
  useCustomerPortalScope: () => ({ selectedCustomerId: null, ready: true }),
  withCustomerScope: (path: string) => path,
}));

import PortalShipmentDetailPage from './PortalShipmentDetailPage';

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/portal/shipments/77']}>
      <Routes>
        <Route path="/portal/shipments/:id" element={<PortalShipmentDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

const shipmentPayload = {
  shipment: {
    id: 77, status: 'COMPLETED', bookingRef: 'BK-88', blNumber: 'BL-99',
    pickupLocation: null, deliveryLocation: null,
    cargoMode: 'FCL', tradeDirection: 'EXPORT',
    pickupWarehouseSiteName: null, effectiveFactoryName: null, factoryName: null,
  },
  containers: [],
  documents: [], declarations: [], statusHistory: [],
};

/**
 * SIL-1490 UX-04 — the customer's delivery response (decision, dispute
 * reason, review state) stays visible on the detail after reload; disputed
 * and confirmed read differently.
 */
describe('PortalShipmentDetailPage delivery response', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    eventsMock.listPortalShipmentEvents.mockReset();
    eventsMock.listPortalShipmentEvents.mockResolvedValue({ items: [] });
  });

  it('keeps the dispute reason + review status visible after reload', async () => {
    apiMock.get.mockResolvedValue({
      ...shipmentPayload,
      deliveryResponse: {
        eventId: 5, decision: 'DISPUTED', reason: 'Thiếu một kiện hàng',
        respondedAt: '2026-11-29T10:07:00.000Z', reviewStatus: 'PENDING_REVIEW',
      },
    });
    renderPage();
    expect(await screen.findByText('Phản hồi giao hàng')).toBeTruthy();
    expect(screen.getByText('Đã báo sai lệch giao hàng')).toBeTruthy();
    expect(screen.getByText('Thiếu một kiện hàng')).toBeTruthy();
    expect(screen.getByText('Chờ Quản lý xem xét')).toBeTruthy();
  });

  it('shows the confirmed wording when the customer confirmed receipt', async () => {
    apiMock.get.mockResolvedValue({
      ...shipmentPayload,
      deliveryResponse: {
        eventId: 5, decision: 'CONFIRMED', reason: null,
        respondedAt: '2026-11-29T10:07:00.000Z', reviewStatus: 'NOT_REQUIRED',
      },
    });
    renderPage();
    expect(await screen.findByText('Đã xác nhận nhận hàng')).toBeTruthy();
  });

  it('renders no response block when nothing was submitted', async () => {
    apiMock.get.mockResolvedValue({ ...shipmentPayload, deliveryResponse: null });
    renderPage();
    await screen.findByText('Thông tin chung');
    expect(screen.queryByText('Phản hồi giao hàng')).toBeNull();
  });
});
