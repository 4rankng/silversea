import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1287 (QA R31): every mobile card ended with a full-width empty band
// holding only the detail chevron. The band rule (15/09) hid the cell, but a
// dead specificity left the chevron row visible on staging. The contract now:
// the chevron is a compact detail affordance pinned to the card's top-right
// corner — never its own band, never gone.

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

describe('SIL-1287 — card-mode chevron is a corner affordance, not a band', () => {
  const css = read('src/pages/ExpenseListRecordTable.css').replace(/\s+/g, ' ');

  it('pins the card band row as the corner positioning context', () => {
    expect(css).toMatch(/\.expense-record-table tbody tr:not\(:has\(td\[colspan\]\)\)\s*\{\s*position:\s*relative/);
  });

  it('pins the action cell to the card corner instead of reserving a row', () => {
    expect(css).toMatch(/\.expense-record-table tbody tr td\.expense-record-table__action\s*\{\s*position:\s*absolute/);
    // The old dead rule must not come back as the fix.
    expect(css).not.toMatch(/\.expense-record-table td\.expense-record-table__action\s*\{\s*display:\s*none/);
  });

  it('keeps the corner affordance at a ≥24px tap target', () => {
    expect(css).toMatch(/min-width:\s*(2[4-9]|[3-9]\d)px/);
    expect(css).toMatch(/min-height:\s*(2[4-9]|[3-9]\d)px/);
  });
});

// SIL-1336 (audit 28/11): the pin is a CARD-face affordance and the desktop is
// ALWAYS the tabular face. The shared record-table card band fires on CONTAINER
// width (≤1100px wrap — at 1440 the sidebar leaves this table a ~1095px wrap,
// inside that window), so without the ≥1025px viewport restore the band
// hijacked every desktop ≤1440 (data-label cells + chevron band). The ≤1024px
// gate on the pin keeps card mode and the corner chevron one face.
describe('SIL-1336 — desktop >1024px keeps the table face; the chevron pin is card-band-only', () => {
  const raw = read('src/pages/ExpenseListRecordTable.css');
  const css = raw.replace(/\s+/g, ' ');

  it('scopes the corner pin to the ≤1024px card face (never a desktop table row)', () => {
    // The whole pin — positioning context AND action-cell corner — lives
    // inside the ≤1024px gate.
    const gate = raw.indexOf('@media (max-width: 1024px)');
    expect(gate, 'card-face gate exists').toBeGreaterThan(-1);
    // Both pin declarations exist INSIDE the gate (the earlier date-cell
    // position: relative is unrelated chrome).
    const context = raw.indexOf('position: relative', gate);
    const pin = raw.indexOf('position: absolute', gate);
    expect(context, 'pin context after the gate').toBeGreaterThan(gate);
    expect(pin, 'pin after the gate').toBeGreaterThan(gate);
  });

  it('restores the tabular geometry from a 1025px viewport up (the >1024 invariant)', () => {
    const floor = raw.indexOf('@media (min-width: 1025px)');
    expect(floor, 'desktop floor block exists').toBeGreaterThan(-1);
    const block = css.match(/@media \(min-width: 1025px\) \{(.+?)\} @media|@media \(min-width: 1025px\) \{(.+)\}$/)?.[0] ?? raw.slice(floor);
    expect(block).toMatch(/\.expense-record-table-wrap \.record-table\.expense-record-table \{\s*display: table;/);
    expect(block).toMatch(/display: table-row-group/);
    expect(block).toMatch(/display: table-row/);
    expect(block).toMatch(/display: table-cell/);
    // No data-label eyebrows glued into table cells.
    expect(block).toMatch(/td::before \{\s*content: none/);
  });

  it('returns the action cell to its column cell at the desktop floor — no band row, no corner pin', () => {
    const floor = raw.slice(raw.indexOf('@media (min-width: 1025px)'));
    const action = floor.match(/td\.record-table__action,?[^{]*\{[^}]*\}/)?.[0] ?? '';
    expect(action, 'action-cell restore exists').not.toBe('');
    expect(action).toMatch(/position: static/);
    expect(action).toMatch(/display: table-cell/);
  });
});
