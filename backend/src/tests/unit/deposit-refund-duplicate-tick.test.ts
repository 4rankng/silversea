import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { ApiError } from '../../errors';
import {
  assertNotDuplicateRefundTick,
  DUPLICATE_REFUND_TICK_WINDOW_MS,
} from '../../services/deposit-refund-tracker.service';

// The concurrent-tick law: two refund submissions carrying DIFFERENT
// Idempotency-Keys but the SAME amount are one refund action double-fired.
// The deposit row lock serializes them; the second must die with 409 instead
// of posting a duplicate tranche into the fund book.
describe('assertNotDuplicateRefundTick — same-amount rapid resubmission guard', () => {
  const now = new Date('2026-11-30T10:00:00Z');

  test('refuses a same-amount tranche inside the window with 409', () => {
    assert.throws(
      () => assertNotDuplicateRefundTick({
        lastTranche: 10_001, lastPostedAt: new Date(now.getTime() - 1_000), tranche: 10_001, now,
      }),
      (error: unknown) => error instanceof ApiError && error.statusCode === 409,
    );
  });

  test('allows the next same-amount tranche after the window', () => {
    assert.doesNotThrow(() => assertNotDuplicateRefundTick({
      lastTranche: 10_001,
      lastPostedAt: new Date(now.getTime() - DUPLICATE_REFUND_TICK_WINDOW_MS - 1),
      tranche: 10_001,
      now,
    }));
  });

  test('allows a different amount immediately — a real next installment', () => {
    assert.doesNotThrow(() => assertNotDuplicateRefundTick({
      lastTranche: 10_001, lastPostedAt: new Date(now.getTime() - 500), tranche: 14_128, now,
    }));
  });

  test('a first tick (nothing posted yet) never trips the guard', () => {
    assert.doesNotThrow(() => assertNotDuplicateRefundTick({
      lastTranche: null, lastPostedAt: null, tranche: 10_001, now,
    }));
  });
});
