// SIL-946 (KB Ch.10 §10.4.2) — the journey card's line under the factory
// name is the TUYẾN (the route the owner configured), never the factory site
// address.
//
// The route catalog carries two labels: routes.name ("KCN Quế Võ, Nam Sơn,
// Bắc Ninh" — the address-shaped long name) and routes.short_name ("KCN
// QUẾ VÕ, BẮC NINH" — the operational label). The trip payload already
// returns the short name (driver.service.ts ROUTE_OPERATIONAL_NAME), so the
// board MUST resolve the same label: the card and the trip detail must match
// 100%, and a card that showed the long name read as the address (QA
// 24/11, driver btdung / my-trips, build df7b2a73).
//
// Db-free unit tree (2026-10-19 owner ruling): the board query is db-bound,
// so the label law is pinned on the source.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const board = readFileSync(join(here, '../../services/driver-journey-board.service.ts'), 'utf8');
const detail = readFileSync(join(here, '../../services/driver.service.ts'), 'utf8');

test('SIL-946 — the card route label is the route SHORT name, not the address-shaped long name', () => {
  assert.match(board, /routeName: operationalName\(s\.routes\.shortName, s\.routes\.name\),/);
  // The long name must not reach the card on its own.
  assert.doesNotMatch(board, /routeName: s\.routes\.name,/);
});

test('SIL-946 — card and trip detail resolve the route label from the same helper', () => {
  assert.match(detail, /const ROUTE_OPERATIONAL_NAME = operationalName\(s\.routes\.shortName, s\.routes\.name\);/);
});

// SIL-1319 (QA card R4B-688-T4, 28/11): the card dropped the factory headline
// while the detail screen named the site — the card mapping lacked the trip
// detail's site-snapshot fallbacks. Card and detail must resolve factory and
// pickup names through the SAME chain (delivery-stage.ts readers own the
// snapshot reads).
//
// Retest (29/11): the chain also mirrors the canonical effectiveFactoryName
// tail — the lot-level live site (shipments.operational_site_id → catalog)
// and the trip's dispatch-frozen label (trips.factory_site_name, MDN-13).
// Staging probe of R4B-688-T4 proved the earlier claim unverifiable: the
// bill carries NO factory in any source (effectiveFactoryName null on the
// CUS/detail authority too), so the name limb is data-dependent — the chains
// must show the name whenever ANY canonical source holds one.
test('SIL-1319 — the card factory/pickup chains carry the trip detail\'s site-snapshot fallbacks', () => {
  assert.match(board, /factoryName: row\.factoryName \?\? \(row\.factoryNameSnapshot\?\.trim\(\) \|\| null\) \?\? deliverySiteName \?\? row\.containerFactoryName \?\? row\.tripFactorySiteName \?\? row\.lotFactoryName,/);
  assert.match(board, /factoryShortName: .* \?\? deliverySiteName \?\? row\.tripFactorySiteName \?\? row\.lotFactoryShortName,/);
  assert.match(board, /loadingPortName: row\.pickupLocation \?\? pickupWarehouseName \?\? row\.containerPickupPortName,/);
  assert.match(detail, /factoryName: shipmentRow\.factoryName \?\? shipmentFactorySnapshot \?\? deliverySiteName \?\? shipmentRow\.containerFactoryName \?\? ownedTrip\.factorySiteName \?\? shipmentRow\.lotFactoryName,/);
  assert.match(detail, /pickupLocation: shipmentRow\.pickupLocation \?\? pickupWarehouseName \?\? shipmentRow\.containerPickupPortName,/);
});

test('SIL-1319 — both surfaces read the lot live site and the trip-frozen label (effectiveFactoryName parity)', () => {
  assert.match(board, /tripFactorySiteName: s\.trips\.factorySiteName,/);
  assert.match(board, /lotFactoryName: lotFactory\.name,/);
  assert.match(board, /lotFactoryShortName: operationalName\(lotFactory\.shortName, lotFactory\.name\),/);
  assert.match(board, /\.leftJoin\(lotFactory, eq\(lotFactory\.id, s\.shipments\.operationalSiteId\)\)/);
  assert.match(detail, /lotFactoryName: lotFactory\.name,/);
  assert.match(detail, /\.leftJoin\(lotFactory, eq\(lotFactory\.id, s\.shipments\.operationalSiteId\)\)/);
  // The detail's 'Tên nhà máy' row renders factoryFullName — it must carry
  // the same tails, and the trip-frozen label must reach it through the
  // owned-trip loader.
  assert.match(detail, /factoryFullName: .* \?\? ownedTrip\.factorySiteName \?\? shipmentRow\.lotFactoryName/);
  const tripPod = readFileSync(join(here, '../../services/trip-pod.service.ts'), 'utf8');
  assert.match(tripPod, /factorySiteName: s\.trips\.factorySiteName,/);
});
