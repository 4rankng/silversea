import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1388 (id 1773, QA T2-R15): the Số tờ khai number broke mid-number
// ('5151515' / '151' in an 85px cell) because the shared td law
// (overflow-wrap: anywhere) shreds single tokens. The number is atomic —
// the column EXPANDS to the run (auto-layout table), never the reverse.
// This pin holds both halves: the CSS pair AND the cell actually wearing it.

describe('SIL-1388 — the Số tờ khai number is an atomic token', () => {
  it('pins the nowrap + overflow-wrap:normal atomic pair on the Số tờ khai cell', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/pages/accounting/CostReconciliationPage.css'), 'utf8').replace(/\s+/g, ' ');
    expect(css).toMatch(/\.cost-reconciliation-page__decl\s*\{\s*white-space:\s*nowrap;\s*overflow-wrap:\s*normal;/);
  });

  it('the Số tờ khai cell wears the atomic class (the rule without the class never fires)', () => {
    const tsx = readFileSync(resolve(process.cwd(), 'src/pages/accounting/CostReconciliationPage.tsx'), 'utf8');
    expect(tsx).toMatch(/<td data-label="Số tờ khai" className="cost-reconciliation-page__decl">/);
  });
});
