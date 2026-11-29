// SIL-1397 (DSP-06) — 'Đổi nhà xe/BKS' per-lot mode: `applyToGroup: false`
// rewrites ONLY the named lot's BKS thực (its own 'phân bổ xe' stamp follows)
// even inside a cost group — 2 lô đổi được riêng, không ép 1 biển số chung.
// Omitted/true keeps the FB-093 group-wide rewrite ('Đổi BKS nhóm' /
// 'Phân bổ xe' callers). Source pins only (BE unit-only law, no db —
// 2026-10-19 owner ruling).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (p: string): string => readFileSync(path.resolve(process.cwd(), p), 'utf8');

test('the wire carries the per-lot scope flag (schema pin)', () => {
  const schema = read('../shared/src/schemas/lcl-grouping.ts');
  assert.match(schema, /export const updateLclTruckSchema = z\.object\(\{[\s\S]*?applyToGroup: z\.boolean\(\)\.optional\(\)/,
    'updateLclTruckSchema accepts applyToGroup (default = group-wide)');
});

test('applyToGroup:false targets the named lot alone (service pin)', () => {
  const service = read('src/services/lcl-grouping.service.ts');
  assert.match(
    service,
    /const groupTargets = input\.actualTruckNo != null && row\.costGroupId != null && input\.applyToGroup !== false/,
    'the group-wide rewrite is gated on applyToGroup !== false',
  );
  assert.match(service, /: \[row\];/, 'the per-lot fallback touches the named lot only');
});

test('the group-wide callers keep their rewrite (no schema default flip)', () => {
  const schema = read('../shared/src/schemas/lcl-grouping.ts');
  assert.doesNotMatch(schema, /applyToGroup: z\.boolean\(\)\.optional\(\)\.default\(/,
    'applyToGroup has no default — omitted stays group-wide');
});
