// SIL-1319 — the accept write enforces the direction contract (the journey
// card's SIL-1346 gate, hardened at the write boundary): a deep-linking
// client cannot ORDER_RECEIVED a directionless order around the disabled CTA.
// Db-free unit tree (2026-10-19 owner ruling): the write is db-bound, so the
// enforcement is pinned on the source; the contract's behavior is unit-tested
// in delivery-stage.test.ts (assertOrderAcceptDirection).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const fulfillment = readFileSync(join(here, '../../services/driver-fulfillment.service.ts'), 'utf8');

test('SIL-1319 — the accept TRANSITION (ORDER_RECEIVED on a CREATED trip) runs assertOrderAcceptDirection before the milestone is recorded', () => {
  assert.match(
    fulfillment,
    /if \(eventType === DriverProgressEventType\.ORDER_RECEIVED && ownedTrip\.tripStatus === TripStatus\.CREATED\) \{\s*assertOrderAcceptDirection\(shipmentLock\?\.tradeDirection \?\? null\);\s*\}/,
  );
  // The direction rides the shipment lock read — one query, no second fetch.
  assert.match(fulfillment, /const \[shipmentLock\] = await tx\.select\(\{ id: s\.shipments\.id, tradeDirection: s\.shipments\.tradeDirection \}\)/);
});
