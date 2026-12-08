import { describe, expect, it, vi } from 'vitest';
import { notifyDispatchPlanDataChanged, onDispatchPlanDataChanged } from './dispatchPlanDataSync';

// CTO rule 08/12 — the two-way allocation sync rides this tiny bus; pin the
// contract the two plan-board hooks rely on (fire on notify, stop on
// unsubscribe, listener registry stays per-callback).
describe('dispatchPlanDataSync bus', () => {
  it('notifies every active listener when a writer fires', () => {
    const first = vi.fn();
    const second = vi.fn();
    const off1 = onDispatchPlanDataChanged(first);
    const off2 = onDispatchPlanDataChanged(second);
    notifyDispatchPlanDataChanged();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    off1();
    off2();
  });

  it('stops notifying a listener after unsubscribe', () => {
    const listener = vi.fn();
    const off = onDispatchPlanDataChanged(listener);
    off();
    notifyDispatchPlanDataChanged();
    expect(listener).not.toHaveBeenCalled();
  });

  it('keeps remaining listeners working after one unsubscribes', () => {
    const removed = vi.fn();
    const kept = vi.fn();
    const offRemoved = onDispatchPlanDataChanged(removed);
    const offKept = onDispatchPlanDataChanged(kept);
    offRemoved();
    notifyDispatchPlanDataChanged();
    expect(removed).not.toHaveBeenCalled();
    expect(kept).toHaveBeenCalledTimes(1);
    offKept();
  });
});
