// DSP-04 (SS29) — the interrupted-batch progress store: the batch's targets
// persist as the loop fires outcomes, so a page that dies mid-batch can be
// reconciled against the server's per-container states and the remainder
// retried without ever double-issuing.
import { beforeEach, describe, expect, it } from 'vitest';

import {
  clearBulkIssueProgress,
  loadBulkIssueProgress,
  reconcileBulkIssueProgress,
  saveBulkIssueProgress,
  type BulkIssueProgress,
} from './bulkIssueProgress';

const target = (fulfillmentId: number) => ({ fulfillmentId, identity: `TGHU${fulfillmentId} · BL-${fulfillmentId}` });

function progress(overrides: Partial<BulkIssueProgress> = {}): BulkIssueProgress {
  return {
    startedAt: '2026-11-29T04:00:00.000Z',
    targets: [target(1), target(2), target(3), target(4), target(5)],
    succeeded: [],
    failed: [],
    ...overrides,
  };
}

const liveRow = (fulfillmentId: number, tripId: number | null) => ({
  fulfillmentId,
  dispatch: { tripId },
});

beforeEach(() => {
  window.localStorage.clear();
});

describe('bulk issue progress — persistence', () => {
  it('round-trips through storage and clears', () => {
    saveBulkIssueProgress(progress({ succeeded: [1, 2] }));
    expect(loadBulkIssueProgress()?.succeeded).toEqual([1, 2]);
    clearBulkIssueProgress();
    expect(loadBulkIssueProgress()).toBeNull();
  });

  it('survives a fresh read exactly like a reloaded page', () => {
    saveBulkIssueProgress(progress({ succeeded: [1, 2, 3] }));
    // A fresh read is the reload path — no in-memory state carries over.
    expect(loadBulkIssueProgress()?.targets).toHaveLength(5);
  });
});

describe('bulk issue progress — reconciliation against server states', () => {
  it('classifies issued rows as succeeded and the trip-less remainder as outstanding', () => {
    const reconciliation = reconcileBulkIssueProgress(
      progress({ succeeded: [1, 2, 3] }),
      [liveRow(1, 901), liveRow(2, 902), liveRow(3, 903), liveRow(4, null), liveRow(5, null)],
    );
    expect(reconciliation.succeeded.map((entry) => entry.fulfillmentId)).toEqual([1, 2, 3]);
    expect(reconciliation.failed).toHaveLength(0);
    expect(reconciliation.outstanding.map((entry) => entry.fulfillmentId)).toEqual([4, 5]);
  });

  it('the server state WINS: a row issued elsewhere counts as succeeded even if the store missed it', () => {
    const reconciliation = reconcileBulkIssueProgress(
      progress(),
      [liveRow(1, 901), liveRow(2, null), liveRow(3, null), liveRow(4, null), liveRow(5, null)],
    );
    expect(reconciliation.succeeded.map((entry) => entry.fulfillmentId)).toEqual([1]);
    expect(reconciliation.outstanding).toHaveLength(4);
  });

  it('recorded failures keep their reason and leave the retry set', () => {
    const reconciliation = reconcileBulkIssueProgress(
      progress({ succeeded: [1], failed: [{ fulfillmentId: 2, message: 'Xe chưa gán tài xế.' }] }),
      [liveRow(1, 901), liveRow(2, null), liveRow(3, null), liveRow(4, null), liveRow(5, null)],
    );
    expect(reconciliation.failed).toEqual([{ ...target(2), message: 'Xe chưa gán tài xế.' }]);
    expect(reconciliation.outstanding.map((entry) => entry.fulfillmentId)).toEqual([3, 4, 5]);
  });

  it('a target row that no longer exists is dropped — neither retried nor counted', () => {
    const reconciliation = reconcileBulkIssueProgress(
      progress({ succeeded: [1, 2, 3] }),
      [liveRow(1, 901), liveRow(2, 902), liveRow(3, 903), liveRow(4, null)],
    );
    expect(reconciliation.outstanding.map((entry) => entry.fulfillmentId)).toEqual([4]);
    expect(reconciliation.succeeded).toHaveLength(3);
  });
});
