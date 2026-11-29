/**
 * SIL-1400 (DRI-05) — the driver second-order acceptance status contract.
 *
 * Driver accepting a SECOND order works (QA 29/11: HTTP 201, active orders
 * 1→2). The accept milestone (ORDER_RECEIVED) rides
 * POST /api/driver/me/fulfillments/:fulfillmentId/progress and its
 * trip-scoped twin POST /api/driver/me/trips/:tripId/progress; the route
 * maps a first record to 201 Created and an idempotent replay to 200 — the
 * sil1058 unit pins hold the NO-400/409 law on the service path.
 *
 * QA's alignment ask: the repo's smoke/test expectations must read the
 * ACTUAL contract (201 first record / 200 replay), never assume a blanket
 * 200 for a second acceptance. No in-tree smoke asserted a stale 200 at the
 * time of this pin (every live driver-accept client already accepts
 * [200, 201]); this source pin freezes the route mapping itself so a
 * future smoke or route refactor cannot silently drift the two apart.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';

const routesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../routes');
const driverRoutes = readFileSync(path.join(routesDir, 'driver.ts'), 'utf8');

describe('SIL-1400 — driver accept (progress) route status mapping', () => {
  it('cả hai progress route map first-record → 201 Created, idempotent replay → 200', () => {
    // Fulfillments route: `res.status(outcome.replayed ? 200 : 201).json(outcome.event)`.
    // Trip-scoped twin: `res.status(replayed ? 200 : 201).json(event)`.
    assert.equal(
      (driverRoutes.match(/res\.status\(outcome\.replayed \? 200 : 201\)\.json\(outcome\.event\)/g) ?? []).length,
      1,
      '/fulfillments/:id/progress carries the replay-200/first-201 mapping',
    );
    assert.equal(
      (driverRoutes.match(/res\.status\(replayed \? 200 : 201\)\.json\(event\)/g) ?? []).length,
      1,
      '/trips/:id/progress carries the same mapping',
    );
  });

  it('mapping giữ nguyên nhánh replay (200) — không đổi API status cho lần nhận thứ hai', () => {
    // The second order's FIRST milestone record must stay 201: any future
    // edit that flattens a progress route to a blanket 200 (or 201-only)
    // breaks the documented contract and this pin fails first.
    assert.match(driverRoutes, /res\.status\((outcome\.)?replayed \? 200 : 201\)/);
    assert.doesNotMatch(driverRoutes, /res\.status\(201\)\.json\((outcome\.)?event\)/);
    assert.doesNotMatch(driverRoutes, /res\.status\(200\)\.json\((outcome\.)?event\)/);
  });
});
