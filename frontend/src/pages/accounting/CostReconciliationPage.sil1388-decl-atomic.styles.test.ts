import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1388 (id 1773, QA T2-R15): the Số tờ khai number broke mid-number
// ('5151515' / '151' in an 85px cell) because the shared td law
// (overflow-wrap: anywhere) shreds single tokens. The number is atomic —
// the column EXPANDS to the run (auto-layout table), never the reverse.
// QA 29/11 measures COMPUTED STYLE on the cell as ground truth, so the
// atomic pair must WIN the cascade: `.record-table tbody td` (0,1,2)
// outranks a single class (0,1,0) and would keep the computed value at
// anywhere. These pins hold all three halves: the winning selector, the
// CSS pair under it, and the cells actually wearing it.

describe('SIL-1388 — the Số tờ khai number is an atomic token', () => {
  it('pins the nowrap + overflow-wrap:normal atomic pair on a selector that BEATS the shared td anywhere law', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/pages/accounting/CostReconciliationPage.css'), 'utf8').replace(/\s+/g, ' ');
    expect(css).toMatch(/\.cost-reconciliation-page\s+\.cost-reconciliation-page__decl\s*\{\s*white-space:\s*nowrap;\s*overflow-wrap:\s*normal;/);
  });

  it('the Số tờ khai cell wears the atomic class (the rule without the class never fires)', () => {
    const tsx = readFileSync(resolve(process.cwd(), 'src/pages/accounting/CostReconciliationPage.tsx'), 'utf8');
    expect(tsx).toMatch(/<td data-label="Số tờ khai" className="cost-reconciliation-page__decl">/);
  });

  it('the Số tờ khai header holds ONE line — its width is the column floor (QA note 29/11: "SỐ TỜ" / "KHAI" wrapped at 87px)', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/pages/accounting/CostReconciliationPage.css'), 'utf8').replace(/\s+/g, ' ');
    expect(css).toMatch(/\.cost-reconciliation-page\s+\.cost-reconciliation-page__decl-head\s*\{\s*white-space:\s*nowrap;/);
    const tsx = readFileSync(resolve(process.cwd(), 'src/pages/accounting/CostReconciliationPage.tsx'), 'utf8');
    expect(tsx).toMatch(/<th className="cost-reconciliation-page__decl-head">Số tờ khai<\/th>/);
  });
});
