// SIL-1249 (1366×768, 5 container) — the missing-field hint beside the
// "Bắt buộc" chip is a ONE-LINE strip riding the topline row: the wrapped
// 4–6 line list used to push the container table down so container row 1 ran
// under the sticky action bar (TRỌNG LƯỢNG cắt, THỂ TÍCH bị che). Contract
// pins: single line with a VISIBLE ellipsis at the flexed edge (QA13-12
// audit 30/11: the old h-scroll strip read as clipped characters — the cut
// cue must be the ellipsis, never an invisible scroll edge), the title
// attribute carries the full list verbatim, and the strip flexes inline so
// the topline stays ONE row at any container count (a complete container
// row always sits above the action bar).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/pages/clerk/ClerkShipmentCreatePage.css'), 'utf8');
const toplineSource = readFileSync(resolve(process.cwd(), 'src/features/shipments/create/ShipmentCreateTopline.tsx'), 'utf8');

function missingBlock(): string {
  const match = css.match(/\.csc-topline__missing\s*\{[^}]*\}/);
  expect(match).toBeTruthy();
  return match![0];
}

describe('SIL-1249 — missing-field hint strip (one line, ellipsis + title)', () => {
  it('renders as a single line that cuts with a visible ellipsis — never a bare scroll strip', () => {
    const block = missingBlock();
    expect(block).toMatch(/white-space:\s*nowrap/);
    expect(block).toMatch(/overflow:\s*hidden/);
    expect(block).toMatch(/text-overflow:\s*ellipsis/);
    // The h-scroll strip (QA13-12 defect: tail behind an invisible edge) is
    // gone — no scrollbar plumbing left on the strip.
    expect(block).not.toMatch(/overflow-x/);
    expect(css).not.toMatch(/csc-topline__missing[^}]*scrollbar/);
  });

  it('flexes inline so the topline keeps one row at any container count', () => {
    const block = missingBlock();
    expect(block).toMatch(/flex:\s*1 1 /);
    expect(block).toMatch(/min-width:\s*0/);
  });

  it('the title attribute carries the full missing-field list verbatim', () => {
    expect(toplineSource).toMatch(/title=\{`Còn thiếu: \$\{missingLabels\.join\(', '\)\}`\}/);
  });

  it('the required chip carries the same full list as its tooltip (QA: readable without h-scroll)', () => {
    // The strip stays one line (contract above); the "Bắt buộc n/m" chip
    // mirrors the enumeration so the full list is readable on hover even
    // where the strip's own flexed width cuts it.
    expect(toplineSource).toMatch(/className="csc-topline__progress"\s+title=\{missingLabels\.length > 0 \? `Còn thiếu: \$\{missingLabels\.join\(', '\)\}` : undefined\}/);
  });
});
