import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1411 surface 1 — the /expenses table's left-edge half-pill: the date
// cell's shared StatusStrip (absolute left:0 3×20px) sat flush against the
// record card's edge and lost its left half to the subpixel clip. The fix is
// the pl-2 table inset — the QA 28/11 T8 pattern already proven on
// /shipments and mirrored on /shipments-detail (one fix, one pattern).
const css = readFileSync(resolve(process.cwd(), 'src/pages/ExpenseListRecordTable.css'), 'utf8');

describe('SIL-1411 — /expenses status strip walks off the clip edge', () => {
  it('the record-table wrap carries the pl-2 inset at its clip edge', () => {
    const rule = css.match(/\.expense-record-table-wrap\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule, '.expense-record-table-wrap rule exists').not.toBe('');
    expect(rule).toMatch(/padding-inline-start:\s*8px/);
  });
});
