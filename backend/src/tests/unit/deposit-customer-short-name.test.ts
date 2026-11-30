// SIL-1456 — KHÁCH HÀNG short-name resolution pins. Unit source pins only,
// no app boot, no DB — 2026-10-19 owner ruling (source-scan contract style,
// same as phoi-phieu-source-rule.test.ts). The tracker list must resolve the
// display short name through BOTH hops: the linked lot's customer (canonical)
// and a catalog customer matched on the stored legal name (hand-created rows
// snapshot the full legal name — QA's 'Long Minh' rows rendered the legal
// name while only the lot hop existed). Source-level asserts (not fnBody):
// listDepositTrackers carries a multi-line inline return type, which the
// phoi idiom's naive `\n}` body regex would cut at the type's closing brace.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const source = readFileSync(
  path.resolve(process.cwd(), 'src/services/deposit-refund-tracker.service.ts'),
  'utf8',
);

test('resolveCustomerShortName prefers the lot hop, falls back to the name hop, else null', () => {
  assert.match(source, /return shipmentCustomerShortName\?\.trim\(\) \|\| nameCustomerShortName\?\.trim\(\) \|\| null;/);
});

test('listDepositTrackers joins the catalog customer by the stored name (the second hop)', () => {
  assert.match(
    source,
    /\.leftJoin\(depositCustomerByName, eq\(depositCustomerByName\.name, s\.depositRefundTrackers\.customerName\)\)/,
  );
  assert.match(source, /resolveCustomerShortName\(row\.shipmentCustomerShortName, row\.nameCustomerShortName\)/);
  // the lot hop stays the canonical source in the projection
  assert.match(source, /shipmentCustomerShortName: s\.customers\.shortName,/);
});
