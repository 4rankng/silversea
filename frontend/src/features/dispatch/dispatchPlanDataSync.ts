/**
 * CTO rule 08/12 — two-way allocation sync between the two dispatch boards
 * ("Kế hoạch Tổng quát" ⇄ "Kế hoạch Chi tiết"). Both boards read the SAME
 * shipment_fulfillments allocation facts (planned carrier / external carrier
 * / plate), but neither uses react-query for its rows — before this module a
 * write on one board reached the other only through the 30s auto-refresh
 * timer or a manual reload.
 *
 * A writer calls `notifyDispatchPlanDataChanged()` after a successful
 * mutation; each board's data hook subscribes and bumps its refresh key
 * (debounced there), so the counts re-derive within one background read —
 * in this tab immediately, in other tabs via BroadcastChannel.
 *
 * Plain EventTarget + BroadcastChannel: no framework cache is involved, so
 * there is no invalidation key to get wrong and no new dependency.
 */
const CHANNEL_NAME = 'silversea.dispatch-plan-data';

const bus = new EventTarget();
let channel: BroadcastChannel | null = null;

function broadcastChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!channel) {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = () => bus.dispatchEvent(new Event('changed'));
  }
  return channel;
}

/** Fire after a successful write that changes the shared allocation facts
 *  (carrier assign/clear, plate assign/clear, plan save carrying carrier or
 *  vehicle, hủy phân xe, master-plan carrier-allocations, LCL truck/group
 *  assign). Never fire on a failed request. */
export function notifyDispatchPlanDataChanged(): void {
  bus.dispatchEvent(new Event('changed'));
  broadcastChannel()?.postMessage(Date.now());
}

/** Subscribe to data-changed notifications from this tab and every other
 *  tab of the same origin. Returns the unsubscribe function. */
export function onDispatchPlanDataChanged(listener: () => void): () => void {
  const handler = () => listener();
  bus.addEventListener('changed', handler);
  // Channel creation also wires inbound messages from other tabs; a listener
  // with no writer in this tab must still receive them.
  broadcastChannel();
  return () => bus.removeEventListener('changed', handler);
}
