import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * SIL-1254 (id 1531) — the settlement band (lớp tổng) money cells must be
 * right-aligned. The band base rule (`.debit-settlement-band th, td` —
 * specificity 0-1-1) out-ranked `.debit-settlement-band__money` (0-1-0), so
 * `text-align: left` won and the money cells + the "Tổng phải thu khách"
 * header sat at their column's left edge — past the fold at 1440 once the
 * band stretched with the board's min-content ("TỔNG PHẢI THU KHÁCH" cut at
 * the screen edge). The money rule must out-specify the base rule.
 */
const css = readFileSync(resolve(process.cwd(), 'src/pages/ShipmentDebitPage.css'), 'utf8');

describe('SIL-1254 — settlement band money alignment', () => {
  it('the money rule out-specifies the band th/td base rule (right-align actually wins)', () => {
    expect(css).toMatch(
      /\.debit-settlement-band th\.debit-settlement-band__money,\s*\.debit-settlement-band td\.debit-settlement-band__money \{[^}]*text-align: right;/,
    );
  });
});

// QA 28/11 T13 — the band clipped 'TỔNG PHẢI…' headers and the right money
// columns at its edge with no scrollbar and no affordance. The band adopts the
// shared scroll-hint lane (styles/scroll-hint.css, the
// AccountingDebitClosePage anatomy): the section is the presentation-only
// host, the lane div is the ONE scroll container (overflow + the 240px cap
// moved off the host), so the cut columns scroll into reach and the fade +
// 'Kéo ngang' chip announce the cut edge only while the lane overflows.
describe('QA 28/11 T13 — settlement band scroll-hint lane', () => {
  const band = readFileSync(resolve(process.cwd(), 'src/features/shipments/debit/DebitLotSettlementSummary.tsx'), 'utf8');

  it('the band section is the scroll-hint host and the lane div is its lane', () => {
    expect(band).toMatch(/className="debit-settlement-band scroll-hint"/);
    expect(band).toMatch(/className="debit-settlement-band__lane scroll-hint__lane"/);
  });

  it('the host carries no overflow; the lane owns the scroll box and the 240px cap', () => {
    const hostBlock = css.match(/\.debit-settlement-band\s*\{[^}]*\}/)?.[0] ?? '';
    expect(hostBlock).not.toMatch(/overflow/);
    expect(hostBlock).toMatch(/min-width:\s*0/);
    const laneBlock = css.match(/\.debit-settlement-band__lane\s*\{[^}]*\}/)?.[0] ?? '';
    expect(laneBlock).toMatch(/overflow:\s*auto/);
    expect(laneBlock).toMatch(/max-height:\s*240px/);
  });
});

// SIL-1383 / SIL-1411 6b — the search placeholder 'Số Bill, container, khách
// hàng' is NEVER truncated (SIL-1253/SIL-1391 doctrine: the control is wide
// enough to show it whole). Measured at the control's font (11px caption,
// fontTools on the app's own BeVietnamPro-Regular + Inter Digits comma face):
// 158px of text + 18px input chrome (2×8px padding + 2px border — the
// SIL-1383 arithmetic, a 160px floor gave a 142px display box 16px short)
// = 176px. The 260px desktop floor pays it whole; SIL-1411 6b raised the
// ≤1023px band floor from 0 (the intrinsic ~144px input box cut the string)
// to the just-enough 180px — inside the shared family cap (300px,
// FilterBar.css), the shared FilterBar law untouched. ≤768px keeps the
// SIL-1256 width law (width: 100% + min-width: 0), where the label's flex
// fill already pays the text.
describe('SIL-1383/SIL-1411 6b — /shipments-debit search placeholder fits', () => {
  const page = readFileSync(resolve(process.cwd(), 'src/pages/ShipmentDebitPage.tsx'), 'utf8');
  const familyCss = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.css'), 'utf8');
  // 'Số Bill, container, khách hàng' at the control's 11px font + chrome.
  const NEED = 158 + 18;

  it('the search label adopts the family search modifier', () => {
    expect(page).toMatch(/<label className="debit-merge-filter debit-merge-filter--search">\s*<span>Tìm kiếm<\/span>/);
  });

  it('the modifier floor pays the full placeholder on desktop', () => {
    const floor = Number(familyCss.match(/\.debit-merge-filter--search input\[type='search'\] \{\s*min-width:\s*(\d+)px/)?.[1] ?? 0);
    expect(floor).toBeGreaterThanOrEqual(NEED);
  });

  it('the ≤1023px band carries the just-enough floor (SIL-1411 6b: never min-width 0)', () => {
    const band = familyCss.match(/@media \(max-width: 1023px\) \{\s*\.debit-merge-filter--search input\[type='search'\] \{\s*min-width:\s*(\d+)px/);
    expect(band, 'the ≤1023px search floor rule must exist').toBeTruthy();
    expect(Number(band![1])).toBeGreaterThanOrEqual(NEED);
  });

  it('the phone band keeps the SIL-1256 width law (min-width 0 + width 100%)', () => {
    expect(familyCss).toMatch(/\.debit-merge-filter select,\s*\n\s*\.debit-merge-filter input\[type='search'\] \{[^}]*min-width: 0;[^}]*width: 100%;/);
  });
});

// SIL-1412 (id 1812) — the band wears the shared SummaryRail KPI strip and a
// disclosure control for the per-lot rows: the strip is shared (no per-page
// KPI CSS here) and the fold is a native disclosure (aria-expanded +
// aria-controls, default open).
describe('SIL-1412 — shared KPI strip + collapsible per-lot rows', () => {
  const band = readFileSync(resolve(process.cwd(), 'src/features/shipments/debit/DebitLotSettlementSummary.tsx'), 'utf8');

  it('carries the totals in the shared SummaryRail kpi variant, never page-local KPI CSS', () => {
    expect(band).toContain('<SummaryRail variant="kpi"');
    expect(css).not.toMatch(/\.kpi\b/);
  });

  it('discloses the per-lot rows through a native button (aria-expanded + aria-controls, default open)', () => {
    expect(band).toMatch(/const \[rowsOpen, setRowsOpen\] = useState\(true\)/);
    expect(band).toMatch(/aria-expanded=\{rowsOpen\}/);
    expect(band).toMatch(/aria-controls=\{laneId\}/);
    expect(band).toMatch(/<button\s+type="button"\s+className="debit-settlement-band__toggle"/);
  });
});
