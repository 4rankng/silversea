/**
 * ENV-02 — the staging login 504 investigation pinned the login path's
 * upstream-slow legs. The bcrypt compare is CPU and stays sequential; the
 * three scope reads are independent and must stay PARALLEL (the same shape
 * attachCustomerIdsToUsers uses) so a cold-cache login pays max() of the
 * three, never their sum. The client side carries its own retry/timeout
 * policy (frontend/src/lib/api/login-resilience.ts).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

describe('ENV-02 — authenticate keeps its scope reads parallel', () => {
  test('source-scan — the three loaders ride one Promise.all', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, '../../services/user.service.ts'), 'utf8');
    const body = source.slice(source.indexOf('export async function authenticate'));
    assert.ok(
      body.includes('const [customerIds, businessUnitIds, shipmentIds] = await Promise.all(['),
      'the login scope reads must stay parallel — sequential awaits were an upstream-slow leg',
    );
    assert.ok(
      body.includes('loadCustomerIds(db, user.id, user.customerId)') && body.includes('loadShipmentIds(db, user.id)'),
      'all three loaders keep their per-user reads',
    );
  });
});
