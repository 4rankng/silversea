// QA 29 Nov 006 REP-02 — exporting the monthly tractor KPI with a single
// tractor selected produced the WHOLE fleet workbook (51 rows, 353-trip
// total): the route parsed truckId and then dropped it on the floor, and
// the service never accepted it. Both seams are pinned here so a refactor
// cannot re-widen the export behind the filter bar.
//
// Source pins (node:test, no DB import — the wiring is the contract).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const routes = readFileSync(
  resolve(process.cwd(), 'src/routes/fleet-productivity.routes.ts'),
  'utf8',
);
const service = readFileSync(
  resolve(process.cwd(), 'src/services/internal-fleet-productivity.service.ts'),
  'utf8',
);

describe('monthly fleet export carries the truckId filter end to end', () => {
  it('the /monthly/export route forwards parsed.data.truckId to the service', () => {
    const handler = routes.match(
      /exportMonthlyFleetProductivityXlsx\(\s*[\s\S]*?\)\s*;/,
    )?.[0] ?? '';
    assert.match(handler, /parsed\.data\.truckId/, 'route must pass truckId');
  });

  it('exportMonthlyFleetProductivityXlsx accepts truckId and passes it to the filtered report', () => {
    const fn = service.match(
      /export async function exportMonthlyFleetProductivityXlsx\([\s\S]*?\n\}/,
    )?.[0] ?? '';
    assert.match(fn, /truckId\?: number/, 'service signature takes truckId');
    assert.match(
      fn,
      /getMonthlyFleetProductivity\(year, month, truckId\)/,
      'service must reuse the same filtered report the screen shows',
    );
  });
});
