import { describe, expect, it } from 'vitest';
import {
  advanceRequestStatusVariant,
  advanceSettlementStatusVariant,
} from './status-variants';
import { AdvanceRequestStatus, AdvanceSettlementStatus } from '@tingting/shared';

// SIL-1394 (UX-20, Folio 6.027) — a finance request awaiting approval
// ('Chờ phê duyệt') printed neutral grey (--ink-2 #4D5852 — QA's measured
// value) on a transparent label. Outstanding/pending financial states share
// the YELLOW warning treatment (the house warning triad — text --warning-text
// #6F3C10, dot --warning #A45D1C; never the raw #d97706, which fails the
// 4.5:1 floor). The completed/settled success treatment stays reserved for
// settled money.
describe('SIL-1394 (UX-20) — pending financial states ride the warning treatment', () => {
  it('a pending advance request maps to the warning variant', () => {
    expect(advanceRequestStatusVariant(AdvanceRequestStatus.PENDING)).toBe('warn');
  });

  it('an outstanding (not yet complete) settlement maps to the warning variant', () => {
    expect(advanceSettlementStatusVariant(AdvanceSettlementStatus.DRAFT)).toBe('warn');
  });

  it('the settled/success treatment stays reserved for recorded states', () => {
    expect(advanceRequestStatusVariant(AdvanceRequestStatus.RECORDED)).toBe('success');
    expect(advanceSettlementStatusVariant(AdvanceSettlementStatus.RECORDED)).toBe('success');
  });

  it('terminal-negative states keep the danger variant', () => {
    expect(advanceRequestStatusVariant(AdvanceRequestStatus.VOIDED)).toBe('danger');
    expect(advanceSettlementStatusVariant(AdvanceSettlementStatus.VOIDED)).toBe('danger');
  });
});
