// SIL-1508 (DIS-09) — post-issuance external driver contact. The CUS vehicle
// editor's 'Tên/SĐT tài xế (nhà xe ngoài)' pair must land in the SAME two
// stores the dispatch plan PATCH writes (shipment_fulfillments.planned* + the
// live trip's trip_carrier_info) under that path's touch-gating law, must stay
// recordable after dispatch (never an operational mutation the trip guard
// refuses), and every CUS read surface must carry the pair back (live trip
// contact else planned) so save + reopen keeps it beside the plate. Wiring is
// pinned at the unit boundary (no db) — same convention as
// cus-container-line-tokhai-edit-sync.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const writes = readFileSync(join(here, '../../services/cus-shipment-workspace-writes.service.ts'), 'utf8');
const reads = readFileSync(join(here, '../../services/cus-shipment-workspace-reads.service.ts'), 'utf8');
const builders = readFileSync(join(here, '../../services/cus-workspace-builders.service.ts'), 'utf8');
const sharedSchema = readFileSync(join(here, '../../../../shared/src/schemas/cus-shipment-workspace.ts'), 'utf8');

const lineUpdateFlow = writes.slice(
  writes.indexOf('export async function updateCusShipmentContainerLine'),
  writes.indexOf('export async function addCusShipmentContainer'),
);

test('DIS-09 write: contact persists to planned* with the plan PATCH touch-gating law (omit = unchanged, \'\'/null = clear)', () => {
  const flow = lineUpdateFlow;
  assert.match(flow, /plannedExternalDriverName: args\.input\.externalDriverName === '' \? null : args\.input\.externalDriverName/);
  assert.match(flow, /plannedExternalDriverPhone: args\.input\.externalDriverPhone === '' \? null : args\.input\.externalDriverPhone/);
});

test('DIS-09 write: a live trip keeps its sidecar contact in step (upsertTripCarrierInfo), carrierType never relabeled', () => {
  const flow = lineUpdateFlow;
  assert.match(flow, /upsertTripCarrierInfo\(tx, trip\.id/);
  assert.match(flow, /\?\s*\{\s*carrierType: tripCarrier\.carrierType\s*\}\s*:\s*\{\}/);
});

test('DIS-09 write: contact is NOT an operational mutation — the trip guard must never refuse a contact-only record', () => {
  const flow = lineUpdateFlow;
  const guard = flow.slice(flow.indexOf('const requestedOperationalMutation'), flow.indexOf('if (trip && requestedOperationalMutation)'));
  assert.ok(guard.length > 0, 'the value-aware trip guard must exist');
  assert.doesNotMatch(guard, /externalDriverName|externalDriverPhone/);
});

test('DIS-09 write: SIL-1236 still holds — an acknowledged driver keeps their identity (tài xế giữ nguyên)', () => {
  const flow = lineUpdateFlow;
  assert.match(flow, /driverChangesAfterAcknowledgement\(/);
  assert.match(flow, /Lái xe đã nhận việc — chỉ được đổi xe, giữ lái xe\./);
});

test('DIS-09 readback: the assignment projection carries both contact stores', () => {
  assert.match(reads, /plannedExternalDriverName: s\.shipmentFulfillments\.plannedExternalDriverName/);
  assert.match(reads, /plannedExternalDriverPhone: s\.shipmentFulfillments\.plannedExternalDriverPhone/);
  assert.match(reads, /tripExternalDriverName: s\.tripCarrierInfo\.externalDriverName/);
  assert.match(reads, /tripExternalDriverPhone: s\.tripCarrierInfo\.externalDriverPhone/);
});

test('DIS-09 readback: identity resolves live-trip contact else planned (the plate\'s read-through law)', () => {
  assert.match(builders, /trimOrNull\(assignment\?\.tripExternalDriverName\)[\s\S]{0,80}\?\? trimOrNull\(assignment\?\.plannedExternalDriverName\)/);
  assert.match(builders, /trimOrNull\(assignment\?\.tripExternalDriverPhone\)[\s\S]{0,80}\?\? trimOrNull\(assignment\?\.plannedExternalDriverPhone\)/);
});

test('DIS-09 readback: the container line and both flat-row producers emit the pair', () => {
  assert.match(builders, /externalDriverName,\n    externalDriverPhone,/);
  assert.match(reads, /externalDriverName: identity\.externalDriverName/);
  assert.match(reads, /externalDriverName: line\.externalDriverName/);
});

test('DIS-09 readback: the detail summary chip items carry the pair (containerless LCL readback)', () => {
  // The summary's carrierAssignments are a containerless LCL lot's ONLY
  // carrier structure on the detail wire — the pair must ride them through
  // the same identity law, and the dedup key must keep distinct contacts.
  const chipBlock = builders.slice(
    builders.indexOf('const carrierAssignments = assignments.reduce'),
    builders.indexOf('const accountantAction'),
  );
  assert.ok(chipBlock.length > 0, 'the summary chip projection must exist');
  assert.match(chipBlock, /currentAssignmentIdentity\(assignment\)/);
  assert.match(chipBlock, /externalDriverName,\s*externalDriverPhone\s*\}\s*=\s*currentAssignmentIdentity/);
  assert.match(chipBlock, /item\.externalDriverName === externalDriverName && item\.externalDriverPhone === externalDriverPhone/);
  assert.match(chipBlock, /externalDriverName,\s*externalDriverPhone\s*\}\)/);
});

test('DIS-09 wire: the strict line-update schema accepts the pair (bounded, nullish) and the read schemas carry it', () => {
  assert.match(sharedSchema, /externalDriverName: z\.string\(\)\.trim\(\)\.max\(100,/);
  assert.match(sharedSchema, /externalDriverPhone: z\.string\(\)\.trim\(\)\.max\(20,/);
  const readField = /externalDriverName: z\.string\(\)\.nullable\(\)\.optional\(\),\n  externalDriverPhone: z\.string\(\)\.nullable\(\)\.optional\(\),/g;
  const matches = sharedSchema.match(readField) ?? [];
  assert.ok(matches.length >= 2, 'both the container line and the flat row carry the readback pair');
  // SIL-1508 r2 — the summary's carrierAssignments item shape carries the
  // pair too (containerless LCL lots read back through the chips).
  const summaryChipBlock = sharedSchema.slice(
    sharedSchema.indexOf('carrierAssignments: z.array(z.object({'),
    sharedSchema.indexOf('}).strict())', sharedSchema.indexOf('carrierAssignments: z.array(z.object({')),
  );
  assert.match(summaryChipBlock, /externalDriverName: z\.string\(\)\.nullable\(\)\.optional\(\)/);
  assert.match(summaryChipBlock, /externalDriverPhone: z\.string\(\)\.nullable\(\)\.optional\(\)/);
});
