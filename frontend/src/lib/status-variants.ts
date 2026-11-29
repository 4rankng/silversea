import type { AdvanceRequestStatus, AdvanceSettlementStatus } from '@tingting/shared';

type StatusVariant = 'neutral' | 'info' | 'warn' | 'success' | 'danger';

export function advanceRequestStatusVariant(status: AdvanceRequestStatus): StatusVariant {
  switch (status) {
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
    // SIL-1394 (UX-20): 'Chưa hoàn tất' is an outstanding settlement —
    // yellow warning until the sheet is recorded.
    case 'DRAFT': return 'warn';
    default: return 'neutral';
  }
}
