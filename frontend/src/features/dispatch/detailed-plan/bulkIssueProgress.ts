/**
 * DSP-04 (SS29) — "Leaving a batch in progress can leave only some orders
 * issued": the bulk-issue loop dies with the page, so a dispatcher who left
 * mid-batch came back to 3 'Đã phát lệnh' + 2 'Đã điều xe' with no memory of
 * what was submitted and no way to finish it. The submitted batch's PROGRESS
 * is recorded here as it happens (localStorage — it survives closing the
 * browser), and the recovery banner reconciles it against the server's
 * per-container states to offer a retry of the remaining eligible rows. The
 * duplicate guard stays the server's: a retried row that already carries a
 * trip is never re-issued.
 */

export interface BulkIssueProgressTarget {
  fulfillmentId: number;
  /** The row's cont/Bill identity — the summary's own token. */
  identity: string;
}

export interface BulkIssueProgress {
  startedAt: string;
  targets: BulkIssueProgressTarget[];
  succeeded: number[];
  failed: Array<{ fulfillmentId: number; message: string }>;
}

const STORAGE_KEY = 'dispatch.bulk-issue-progress.v1';

export function loadBulkIssueProgress(): BulkIssueProgress | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BulkIssueProgress;
    if (!Array.isArray(parsed?.targets)) return null;
    return {
      startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : '',
      targets: parsed.targets,
      succeeded: Array.isArray(parsed.succeeded) ? parsed.succeeded : [],
      failed: Array.isArray(parsed.failed) ? parsed.failed : [],
    };
  } catch {
    return null;
  }
}

export function saveBulkIssueProgress(progress: BulkIssueProgress): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
  } catch {
    // Storage unavailable (private mode/quota) — the batch then degrades to
    // the old behavior (no recovery banner), never a broken issue flow.
  }
}

export function clearBulkIssueProgress(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Same degradation as save.
  }
}

export interface BulkIssueProgressReconciliation {
  /** Rows whose live state carries a trip — the offers that exist. */
  succeeded: BulkIssueProgressTarget[];
  /** Attempted and errored, with the reason kept for the retry panel. */
  failed: Array<BulkIssueProgressTarget & { message: string }>;
  /** Never attempted (or attempted and still trip-less) — the retry set. */
  outstanding: BulkIssueProgressTarget[];
}

/** Reconcile the stored batch against the SERVER's per-container states (the
 *  report's "on return, reconcile the five per-container states with offers"):
 *  a live row with a trip counts as succeeded whatever the store says, a
 *  recorded failure keeps its reason, and what remains trip-less is exactly
 *  the retryable remainder. A target row that no longer exists is dropped —
 *  it can neither be retried nor counted. */
export function reconcileBulkIssueProgress(
  progress: BulkIssueProgress,
  items: ReadonlyArray<{ fulfillmentId: number; dispatch: { tripId?: number | null } }>,
): BulkIssueProgressReconciliation {
  const liveByFulfillment = new Map(items.map((item) => [item.fulfillmentId, item]));
  const failedByFulfillment = new Map(progress.failed.map((entry) => [entry.fulfillmentId, entry]));
  const succeeded: BulkIssueProgressTarget[] = [];
  const failed: Array<BulkIssueProgressTarget & { message: string }> = [];
  const outstanding: BulkIssueProgressTarget[] = [];
  for (const target of progress.targets) {
    const live = liveByFulfillment.get(target.fulfillmentId);
    if (live == null) continue;
    if (live.dispatch.tripId != null) {
      succeeded.push(target);
      continue;
    }
    const failure = failedByFulfillment.get(target.fulfillmentId);
    if (failure) failed.push({ ...target, message: failure.message });
    else outstanding.push(target);
  }
  return { succeeded, failed, outstanding };
}
