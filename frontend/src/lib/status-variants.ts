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
    default: return 'neutral';
  }
}

export function advanceSettlementStatusVariant(status: AdvanceSettlementStatus): StatusVariant {
  switch (status) {
    case 'RECORDED': return 'success';
    case 'VOIDED': return 'danger';
    case 'REVERSED': return 'info';
    default: return 'neutral';
  }
}
