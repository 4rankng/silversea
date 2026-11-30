/**
 * Shipment status presentation for the Ops portal. Plain colored text — no
 * badge chrome (standing UI rule).
 */
export const OPS_SHIPMENT_STATUS: Record<string, { label: string; color: string }> = {
  NEW: { label: 'Mới', color: 'var(--info, #2563eb)' },
  PENDING_DATE: { label: 'Chờ ngày giao', color: 'var(--fg-3, #6b7280)' },
  READY_FOR_DISPATCH: { label: 'Sẵn sàng phát lệnh', color: 'var(--info, #2563eb)' },
  DISPATCHED: { label: 'Đã phát lệnh', color: 'var(--warn, #d97706)' },
  // SIL-1377 (UX-13) — ruling chain: the interim "reserved #00361B" reading
  // (comment 12109 + QA R2 29/11) is SUPERSEDED by the newest QA fail
  // (30/11 02:47Z, staging ecb72b26 — IN_TRANSIT measured rgb(0,54,27),
  // demanded teal): Folio 10.207 puts the in-progress states on the teal
  // --info token ("đang mở/đủ điều kiện = teal/xanh dương, không xanh lá") —
  // #00361B is the accent-ink GREEN family the spec forbids for in-progress.
  // READY ("đủ điều kiện") rides the same teal --info; COMPLETED keeps the
  // success green (--ok, terminal state only). Status is TEXT color, never a
  // row fill (10.207); labels distinguish the states (Folio 4.134), never
  // color alone.
  IN_TRANSIT: { label: 'Đang vận chuyển', color: 'var(--info, #2E675E)' },
  COMPLETED: { label: 'Hoàn thành', color: 'var(--ok, #16a34a)' },
  CANCELED: { label: 'Đã hủy', color: 'var(--err, #dc2626)' },
};

export function shipmentStatusText(status: string | null): { label: string; color: string } {
  if (!status) return { label: '—', color: 'inherit' };
  return OPS_SHIPMENT_STATUS[status] ?? { label: status, color: 'inherit' };
}

export function localDateInputValue(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Business identity for Ops screens; internal shipment/trip codes never substitute. */
export function opsBillReference(billRef: string | null): string {
  return billRef?.trim() || 'Chưa có số Bill/Booking';
}
