import type { AdvanceRequestStatus, AdvanceSettlementStatus } from '@tingting/shared';

type StatusVariant = 'neutral' | 'info' | 'warn' | 'success' | 'danger';

export function advanceRequestStatusVariant(status: AdvanceRequestStatus): StatusVariant {
  switch (status) {
    // SIL-1394 (Folio 6.027) — 'chờ duyệt chi' is a pending money state: the
    // cell wears the yellow warning token (StatusText warning triad), never
    // the grey-green neutral. Green is reserved for settled states.
    case 'PENDING': return 'warn';
    case 'RECORDED': return 'success';
    case 'VOIDED': return 'danger';
    // SIL-1394 (UX-20, Folio §6.3): 'Chờ phê duyệt' is an OUTSTANDING
    // financial state — the yellow warning treatment, never neutral grey.
    case 'PENDING': return 'warn';
    default: return 'neutral';
  }
}

export function advanceSettlementStatusVariant(status: AdvanceSettlementStatus): StatusVariant {
  switch (status) {
    case 'RECORDED': return 'success';
    case 'VOIDED': return 'danger';
    case 'REVERSED': return 'info';
    // SIL-1394 (UX-20, Folio 6.027) — 'Chưa hoàn tất' is an outstanding
    // settlement: the SAME yellow warning treatment as 'Chờ phê duyệt', one
    // pending treatment across requests / phiếu hoàn ứng / settlements.
    case 'DRAFT': return 'warn';
    default: return 'neutral';
  }
}
