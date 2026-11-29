/**
 * SIL-1280 (id 1576) — the Ghép bộ Debit board's NHÀ MÁY / TUYẾN ĐƯỜNG
 * columns resolve the lot's factory/route the way the lot profile does.
 * QA (29/11, build 7f3c8512): both columns empty on 47/47 rows although the
 * lot profile carries the values (e.g. ASKEY-XƯỞNG 1 / KCN QUẾ VÕ on
 * QA38-RACE-03) — the board SQL only read the SHIPMENT row while the profile
 * falls back to the CONTAINER's frozen snapshot, site and route. The chain
 * keeps its shipment-level tiers first (display precedence unchanged) and
 * appends the container-level tiers, then the shipment's ad-hoc route text,
 * so a blank cell beside a populated profile cannot come back. Static source
 * pins (BE unit tests are db-free per the 2026-10-19 owner ruling).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', '..', 'services', 'debit-merge.service.ts'), 'utf8');

function chainSlice(label: string): string {
  const start = source.indexOf(`${label}: sql<string | null>\`coalesce(`);
  assert.ok(start >= 0, `${label} chain present`);
  const end = source.indexOf(')`', start);
  assert.ok(end > start, `${label} chain closes`);
  return source.slice(start, end);
}

test('SIL-1280: factoryName carries the container-level tiers after the shipment tiers', () => {
  const chain = chainSlice('factoryName');
  const tiers = [
    ['shipment snapshot tier', 'shipments.factoryNameSnapshot'],
    ['shipment site tier', 'operationalSites.shortName'],
    ['legacy free-text tier', 'shipments.factoryName}'],
    ['container snapshot tier', 'sc.factory_name_snapshot'],
    ['container site tier', 'sc.operational_site_id'],
  ].map(([name, marker]) => {
    const at = chain.indexOf(marker);
    assert.ok(at >= 0, `${name} present in the chain`);
    return { name, at };
  });
  for (let i = 1; i < tiers.length; i += 1) {
    assert.ok(tiers[i].at > tiers[i - 1].at, `${tiers[i].name} must sit after ${tiers[i - 1].name}`);
  }
});

test('SIL-1280: routeName carries the container route catalog + shipment ad-hoc tiers', () => {
  const chain = chainSlice('routeName');
  const shipmentRoute = chain.indexOf('routes.shortName');
  const containerRaw = chain.indexOf('sc.raw_route_name');
  const containerRoute = chain.indexOf('sc.route_id');
  const shipmentRaw = chain.indexOf('shipments.rawRouteName');
  assert.ok(shipmentRoute >= 0, 'shipment route catalog tier present');
  assert.ok(containerRaw > shipmentRoute, 'container ad-hoc text follows the shipment route');
  assert.ok(containerRoute > containerRaw, 'container route catalog tier follows the container ad-hoc text');
  assert.ok(shipmentRaw > containerRoute, 'shipment ad-hoc text is the last resort');
});

test('SIL-1280: the container tiers pick deterministically (first container by id)', () => {
  for (const label of ['factoryName', 'routeName']) {
    const chain = chainSlice(label);
    const subselects = chain.match(/from \$\{s\.shipmentContainers\} sc[\s\S]*?limit 1/g) ?? [];
    assert.ok(subselects.length >= 2, `${label} keeps its container subselects`);
    for (const sub of subselects.filter((s) => s.includes('join') || s.includes('factory_name_snapshot'))) {
      assert.match(sub, /order by sc\.id/, `${label} container subselect orders by container id`);
    }
  }
});
