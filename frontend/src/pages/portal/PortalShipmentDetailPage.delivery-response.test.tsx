import { fireEvent, render, screen, within } from '@testing-library/react';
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

const ackableEvent = {
  id: 5, shipmentId: 77, version: 1, eventType: 'MILESTONE',
  title: 'Đã giao hàng', message: 'Lô hàng đã được giao.',
  occurredAt: '2026-12-01T17:23:30.000Z',
  acknowledged: false, acknowledgedAt: null,
};

describe('PortalShipmentDetailPage event acknowledgement', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    eventsMock.listPortalShipmentEvents.mockReset();
    eventsMock.acknowledgePortalEvent.mockReset();
  });

  it('shows the confirmed state from server truth after the ack — refetched, so it survives reload', async () => {
    apiMock.get.mockResolvedValue({ ...shipmentPayload, deliveryResponse: null });
    eventsMock.listPortalShipmentEvents
      .mockResolvedValueOnce({ items: [ackableEvent] })
      .mockResolvedValueOnce({ items: [{ ...ackableEvent, acknowledged: true, acknowledgedAt: '2026-12-01T17:30:00.000Z' }] });
    eventsMock.acknowledgePortalEvent.mockResolvedValue({});
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận đã nhận thông tin' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận đã nhận' }));
    expect(await screen.findByText('Khách hàng đã xác nhận')).toBeTruthy();
    expect(eventsMock.acknowledgePortalEvent).toHaveBeenCalledTimes(1);
    expect(eventsMock.listPortalShipmentEvents).toHaveBeenCalledTimes(2);
  });

  it('keeps the info-ack distinct from goods-receipt confirmation', async () => {
    apiMock.get.mockResolvedValue({ ...shipmentPayload, deliveryResponse: null });
    eventsMock.listPortalShipmentEvents.mockResolvedValue({ items: [ackableEvent] });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận đã nhận thông tin' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/không phải xác nhận đã nhận hàng/)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Xác nhận đã nhận hàng' })).toBeNull();
  });

  it('a failed ack reports inside the modal with a retry action', async () => {
    apiMock.get.mockResolvedValue({ ...shipmentPayload, deliveryResponse: null });
    eventsMock.listPortalShipmentEvents.mockResolvedValue({ items: [ackableEvent] });
    eventsMock.acknowledgePortalEvent.mockRejectedValue(new Error('Sự kiện đã có phiên bản mới. Vui lòng tải lại.'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận đã nhận thông tin' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận đã nhận' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('alert').textContent).toContain('Sự kiện đã có phiên bản mới');
    expect(within(dialog).getByRole('button', { name: 'Thử lại' })).toBeTruthy();
  });
});
