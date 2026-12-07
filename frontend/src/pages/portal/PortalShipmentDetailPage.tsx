import { useState, useEffect, useMemo } from 'react';
import { useParams, Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2 } from 'lucide-react';
import { api } from '../../lib/api';
import { resolveLiftDropPoints } from '../../features/shipments/liftDropPoints';
import { Modal } from '../../components/UI';
import { customerServiceFinanceClient, type CustomerVisibleEvent } from '../../api/customerServiceFinanceClient';
import {
  SHIPMENT_STATUS_LABELS,
  SHIPMENT_DOCUMENT_TYPE_LABELS,
  ShipmentDocumentType,
  ShipmentStatus,
} from '@tingting/shared';
import { EmptyState } from '../../design-system';
import { SortHeader } from '../../components/shared/SortHeader';
import { nextTableSort, sortClientSide, type TableSortState } from '../../lib/table-sort';
import { routes } from '../../lib/routes';
import { useCustomerPortalScope, withCustomerScope } from './CustomerPortalScope';
import '../../styles/record-table.css';
import '../../styles/operational-table-typography.css';
import './PortalPages.css';
import { formatDateTimeVN, formatWeight } from '../../lib/format';

interface PortalShipmentDetail {
  shipment: {
    id: number;
    status: ShipmentStatus;
    bookingRef: string | null;
    blNumber: string | null;
    pickupLocation: string | null;
    deliveryLocation: string | null;
    // FB-107: lift/drop resolution facts for the Nâng / Hạ rows (display
    // names only — the shared client rule swaps the LCL sides by direction).
    cargoMode: 'FCL' | 'LCL' | null;
    tradeDirection: 'IMPORT' | 'EXPORT' | null;
    pickupWarehouseSiteName: string | null;
    /** SIL-765 — additional "Kho lấy hàng" points (2..N); siteName wins over
     *  the typed name for display. */
    additionalPickupWarehouses?: Array<{ siteId: number | null; siteName: string | null; name: string | null }>;
    effectiveFactoryName: string | null;
    factoryName: string | null;
  };
  containers: Array<{
    id: number;
    containerNumber: string | null;
    sealNumber: string | null;
    cargoWeightKg: string | number | null;
    customerAppointmentAt: string | null;
    /** FCL Cảng nâng / Cảng hạ display names (FB-107). */
    pickupPortName: string | null;
    dropoffPortName: string | null;
  }>;
  documents: Array<{
    id: number;
    type: ShipmentDocumentType;
    expiresAt: string | null;
    createdAt: string;
  }>;
  declarations: Array<{
    id: number;
    declarationNumber: string | null;
    issuedAt: string | null;
    scope: string;
    createdAt: string;
  }>;
  statusHistory: Array<{
    id: number;
    fromStatus: ShipmentStatus | null;
    toStatus: ShipmentStatus;
    changedAt: string;
  }>;
  /** Customer's delivery response — decision, dispute reason, review state. */
  deliveryResponse: {
    eventId: number;
    decision: 'CONFIRMED' | 'DISPUTED';
    reason: string | null;
    respondedAt: string;
    reviewStatus: 'NOT_REQUIRED' | 'PENDING_REVIEW';
  } | null;
}

export default function PortalShipmentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { selectedCustomerId, ready: customerScopeReady } = useCustomerPortalScope();
  // Queue/page/row echoed back to the list so its return link restores the
  // exact queue, page, and (one-shot) the originating record's focus.
  const [searchParams] = useSearchParams();
  const returnListHref = useMemo(() => {
    const origin = new URLSearchParams();
    for (const key of ['tab', 'page', 'row']) {
      const value = searchParams.get(key);
      if (value) origin.set(key, value);
    }
    const query = origin.toString();
    return withCustomerScope(
      routes.portalShipments + (query ? `?${query}` : ''),
      selectedCustomerId,
    );
  }, [searchParams, selectedCustomerId]);
  const [data, setData] = useState<PortalShipmentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [retryKey, setRetryKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [eventError, setEventError] = useState<string | null>(null);
  const [events, setEvents] = useState<CustomerVisibleEvent[]>([]);
  const [acknowledgedIds, setAcknowledgedIds] = useState<Set<number>>(new Set());
  const [selectedEvent, setSelectedEvent] = useState<CustomerVisibleEvent | null>(null);
  const [acknowledging, setAcknowledging] = useState(false);
  const [ackError, setAckError] = useState<string | null>(null);
  const [containerSort, setContainerSort] = useState<TableSortState | null>(null);

  useEffect(() => {
    if (!customerScopeReady) return;
    let active = true;
    setLoading(true);
    setError(null);
    setEventError(null);
    setEvents([]);
    setAcknowledgedIds(new Set());
    api.get<PortalShipmentDetail>(withCustomerScope(`/portal/shipments/${id}`, selectedCustomerId))
      .then((response) => {
        if (active) setData(response);
      })
      .catch(() => {
        if (active) setError('Không thể tải chi tiết lô hàng');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    customerServiceFinanceClient.listPortalShipmentEvents(Number(id), selectedCustomerId)
      .then((eventResponse) => {
        if (!active) return;
        const nextEvents = eventResponse?.items ?? [];
        setEvents(nextEvents);
        setAcknowledgedIds(new Set(nextEvents.filter((event) => event.acknowledged).map((event) => event.id)));
      })
      .catch(() => {
        if (active) setEventError('Tạm thời chưa tải được các cập nhật từ Customer Service.');
      });
    return () => { active = false; };
  }, [customerScopeReady, id, selectedCustomerId, retryKey]);

  // Containers are a small unpaginated sub-list inside one shipment, so the
  // full set is already client-side; sorting happens locally (empty cells
  // last, id tiebreaker). The documents/declarations/status-history sections
  // are headerless lists, so no sort surface exists for them. Computed before
  // the loading/error early returns — hooks must run on every render.
  const containers = useMemo(
    () => sortClientSide(data?.containers ?? [], containerSort, {
      containerNumber: (c) => c.containerNumber,
      sealNumber: (c) => c.sealNumber,
      appointmentAt: (c) => c.customerAppointmentAt,
      cargoWeightKg: (c) => (c.cargoWeightKg == null ? null : Number(c.cargoWeightKg)),
    }, (a, b) => a.id - b.id),
    [data?.containers, containerSort],
  );
  const applyContainerSort = (key: string) => setContainerSort((current) => nextTableSort(current, key));

  if (loading) return <div className="portal-page"><Link to={returnListHref} className="portal-back"><ArrowLeft size={16} /> Danh sách lô hàng</Link><div className="portal-state" role="status">Đang tải chi tiết lô hàng…</div></div>;
  if (error || !data) return (
    <div className="portal-page">
      <Link to={returnListHref} className="portal-back"><ArrowLeft size={16} /> Quay lại danh sách</Link>
      <div role="alert"><EmptyState context="error" title={error ?? 'Không có dữ liệu'} action={<button type="button" className="portal-button" onClick={() => setRetryKey((current) => current + 1)}>Thử lại</button>} /></div>
    </div>
  );

  const { shipment, documents, declarations, statusHistory, deliveryResponse } = data;
  // FB-107 (card 171026115820) — Nâng = điểm lấy/nâng hàng, Hạ = điểm
  // hạ/trả hàng thật của lô, cùng một luật `resolveLiftDropPoints` với trang
  // chi tiết nội bộ: FCL = tên cảng nâng/hạ của container (không đảo theo
  // chiều), LCL đổi vai theo Nhập/Xuất. 2 cột pickup_location/delivery_location
  // chỉ còn là dự phòng text tự do cho bên chưa từng chọn điểm danh mục.
  const liftDropPoints = resolveLiftDropPoints({
    cargoMode: shipment.cargoMode,
    tradeDirection: shipment.tradeDirection,
    warehouseName: shipment.pickupWarehouseSiteName,
    // SIL-765 — every additional "Kho lấy hàng" of the lot joins the kho side.
    extraWarehouseNames: (shipment.additionalPickupWarehouses ?? []).map((row) => row.siteName ?? row.name),
    factoryName: shipment.effectiveFactoryName ?? shipment.factoryName,
    containerLiftNames: data.containers.map((container) => container.pickupPortName),
    containerDropNames: data.containers.map((container) => container.dropoffPortName),
    liftFallback: shipment.pickupLocation,
    dropFallback: shipment.deliveryLocation,
  });
  const fmt = (d: string | null) => d ? new Date(d).toLocaleDateString('vi-VN') : '—';
  const bookingNumber = shipment.bookingRef?.trim() || null;
  const billNumber = shipment.blNumber?.trim() || null;
  const customerShipmentReference = billNumber
    || bookingNumber
    || declarations.find((declaration) => declaration.declarationNumber?.trim())?.declarationNumber?.trim()
    || 'Chưa có số Bill/Book';
  const acknowledge = async () => {
    if (!selectedEvent) return;
    setAcknowledging(true);
    setAckError(null);
    try {
      await customerServiceFinanceClient.acknowledgePortalEvent(shipment.id, selectedEvent, selectedCustomerId);
      // Server truth, not a local flag: refetch so the confirmed state the
      // customer sees is the persisted one — it survives reload by
      // construction. (The ack request itself rides `keepalive`, so a quick
      // reload right after the click cannot abort it mid-flight.)
      const nextEvents = await customerServiceFinanceClient.listPortalShipmentEvents(Number(id), selectedCustomerId).then((response) => response?.items ?? []);
      setEvents(nextEvents);
      setAcknowledgedIds(new Set(nextEvents.filter((event) => event.acknowledged).map((event) => event.id)));
      setSelectedEvent(null);
    } catch (err) {
      // Failure feedback lives INSIDE the modal, next to the action, with the
      // confirm button doubling as the retry — the old section-top notice sat
      // behind the open dialog where the clicker never saw it.
      setAckError(err instanceof Error && err.message ? err.message : 'Không thể xác nhận cập nhật. Vui lòng thử lại.');
    } finally { setAcknowledging(false); }
  };

  return (
    <div className="portal-page">
      <Link to={returnListHref} className="portal-back"><ArrowLeft size={16} /> Danh sách lô hàng</Link>
      <header className="portal-page__header portal-page__header--detail">
        <div className="portal-page__title">
          <span className="portal-page__eyebrow">Chi tiết lô hàng</span>
          <h1>{customerShipmentReference}</h1>
          <p>Trạng thái hiện tại: <span className="portal-status">{SHIPMENT_STATUS_LABELS[shipment.status as keyof typeof SHIPMENT_STATUS_LABELS]}</span></p>
        </div>
      </header>

      <div className="portal-panel">
        <section className="portal-section">
          <h2>Thông tin chung</h2>
          <dl className="portal-detail-grid">
            <div><dt>Mã đặt chỗ</dt><dd>{bookingNumber ?? '—'}</dd></div>
            <div><dt>Số B/L</dt><dd>{billNumber ?? '—'}</dd></div>
            <div className="portal-detail-grid__wide"><dt>Nâng</dt><dd>{liftDropPoints.lift ?? '—'}</dd></div>
            <div className="portal-detail-grid__wide"><dt>Hạ</dt><dd>{liftDropPoints.drop ?? '—'}</dd></div>
          </dl>
        </section>

      {deliveryResponse && (
        <section className="portal-section">
          <h2>Phản hồi giao hàng</h2>
          <dl className="portal-detail-grid">
            <div><dt>Phản hồi</dt><dd>{deliveryResponse.decision === 'DISPUTED' ? 'Đã báo sai lệch giao hàng' : 'Đã xác nhận nhận hàng'}</dd></div>
            <div><dt>Thời điểm phản hồi</dt><dd>{formatDateTimeVN(deliveryResponse.respondedAt)}</dd></div>
            {deliveryResponse.decision === 'DISPUTED' && <>
              <div className="portal-detail-grid__wide"><dt>Lý do sai lệch</dt><dd>{deliveryResponse.reason || '—'}</dd></div>
              <div><dt>Trạng thái xử lý</dt><dd>Chờ Quản lý xem xét</dd></div>
            </>}
          </dl>
        </section>
      )}

      <section className="portal-section portal-coordination">
        <h2>Cập nhật từ bộ phận Customer Service</h2>
        <p className="portal-section__description">Các mốc và kế hoạch đã được gửi chính thức cho lô hàng này.</p>
        {eventError && <p className="portal-notice portal-notice--error" role="alert">{eventError}</p>}
        {!eventError && (events.length === 0 ? <p className="portal-list__meta">Chưa có cập nhật nào.</p> : <ol className="portal-timeline">{events.map((event) => {
          const acknowledged = acknowledgedIds.has(event.id);
          return <li key={event.id}><div className="portal-timeline__meta"><span>Đã gửi khách hàng</span><time dateTime={event.occurredAt}>{formatDateTimeVN(event.occurredAt)}</time></div><strong>{event.title}</strong><p>{event.message}</p><small>Phiên bản {event.version}</small>{acknowledged ? <span className="portal-status portal-status--success"><CheckCircle2 size={15}/> Khách hàng đã xác nhận</span> : <button className="portal-button portal-button--primary" onClick={() => { setAckError(null); setSelectedEvent(event); }}>Xác nhận đã nhận thông tin</button>}</li>;
        })}</ol>)}
      </section>

      {containers?.length > 0 && (
        <section className="portal-section">
          <h2>Containers ({containers.length})</h2>
          <div className="record-table-wrap"><table className="record-table ops-table portal-table">
            <thead><tr><SortHeader label="Số container" sortKey="containerNumber" sort={containerSort} onSortChange={applyContainerSort} /><SortHeader label="Seal" sortKey="sealNumber" sort={containerSort} onSortChange={applyContainerSort} /><SortHeader label="Lịch giao" sortKey="appointmentAt" sort={containerSort} onSortChange={applyContainerSort} /><SortHeader label="Trọng lượng" sortKey="cargoWeightKg" sort={containerSort} onSortChange={applyContainerSort} /></tr></thead>
            <tbody>
              {containers.map((c) => (
                <tr key={c.id}><td data-label="Số container">{c.containerNumber ?? '—'}</td><td data-label="Seal">{c.sealNumber ?? '—'}</td><td data-label="Lịch giao">{fmt(c.customerAppointmentAt)}</td><td data-label="Trọng lượng">{formatWeight(c.cargoWeightKg, shipment.cargoMode === 'LCL' ? 'LCL' : 'FCL')}</td></tr>
              ))}
            </tbody>
          </table></div>
        </section>
      )}

      {documents?.length > 0 && (
        <section className="portal-section">
          <h2>Chứng từ ({documents.length})</h2>
          <div className="portal-list">
            {documents.map((doc) => (
              <div key={doc.id} className="portal-list__row">
                <div className="portal-list__primary">
                  <strong>
                  {SHIPMENT_DOCUMENT_TYPE_LABELS[doc.type as keyof typeof SHIPMENT_DOCUMENT_TYPE_LABELS] ?? doc.type}
                  </strong>
                  <div className="portal-list__meta">
                  Tải lên: {formatDateTimeVN(doc.createdAt)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {declarations?.length > 0 && (
        <section className="portal-section">
          <h2>Tờ khai ({declarations.length})</h2>
          <div className="portal-list">
            {declarations.map((declaration) => (
              <div key={declaration.id} className="portal-list__row">
                <div className="portal-list__primary">
                  <strong>{declaration.declarationNumber?.trim() || 'Chưa có số tờ khai'}</strong>
                  <div className="portal-list__meta">{declaration.scope === 'SHARED' ? 'Dùng chung' : 'Riêng lẻ'}</div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {statusHistory?.length > 0 && (
        <section className="portal-section">
          <h2>Lịch sử trạng thái</h2>
          {statusHistory.map((h) => (
            <div key={h.id} className="portal-list__meta portal-history-row">
              <span className="portal-history-label">{SHIPMENT_STATUS_LABELS[h.toStatus as keyof typeof SHIPMENT_STATUS_LABELS] ?? h.toStatus}</span>
              <span>{formatDateTimeVN(h.changedAt)}</span>
            </div>
          ))}
        </section>
      )}
      </div>
      <Modal isOpen={selectedEvent != null} title="Xác nhận đã nhận thông tin" onClose={() => { if (!acknowledging) { setSelectedEvent(null); setAckError(null); } }} footer={<><button className="btn btn--ghost" onClick={() => { setSelectedEvent(null); setAckError(null); }} disabled={acknowledging}>{ackError ? 'Đóng' : 'Hủy'}</button><button className="btn btn--primary" onClick={() => void acknowledge()} disabled={acknowledging}>{acknowledging ? 'Đang xác nhận…' : ackError ? 'Thử lại' : 'Xác nhận đã nhận'}</button></>}>
        <p>Bạn xác nhận đã nhận cập nhật <strong>{selectedEvent?.title}</strong> (phiên bản {selectedEvent?.version}). Thao tác này chỉ xác nhận đã nhận thông tin, không phải xác nhận đã nhận hàng hay chấp nhận chi phí.</p>
        {ackError && <p role="alert" className="portal-notice portal-notice--error">{ackError}</p>}
      </Modal>
    </div>
  );
}
