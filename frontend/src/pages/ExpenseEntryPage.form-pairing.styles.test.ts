/**
 * SIL-1336 (audit 28/11) — /expenses/new form lattice: no lone dropdown may
 * leave half a row empty. The "Danh mục"/"Thông tin chung" grids pair fields
 * two-up from 360px; a group standing alone (Trạng thái thanh toán, Loại chi
 * phí when COMPANY has no vehicle field) spans the full row
 * (`.expense-group--full`), and when the type needs one it pairs two-up with
 * the vehicle field beside it. The runtime half of this contract is pinned by
 * ExpenseEntryPage.test.tsx; this pins the CSS lattice the layout rides.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

describe('SIL-1336 — /expenses/new two-column pairing lattice', () => {
  const css = read('src/pages/ExpenseEntryPage.css');

  it('pairs fields two-up from 360px (the lattice every group lands in)', () => {
    expect(css).toMatch(
      /@media \(min-width: 360px\) \{\s*\.expense-grid \{\s*grid-template-columns: 1fr 1fr;/,
    );
  });

  it('a lone group spans the full row — never half a row plus an empty seat', () => {
    expect(css).toMatch(/\.expense-group--full \{\s*grid-column: 1 \/ -1;/);
  });

  it('the catalog pair (Nhà cung cấp / Hạng mục) only breaks to full-row on phones', () => {
    // Full-span for the catalog groups exists, but only inside a ≤640px phone
    // band — above it the two stay a balanced 2-column pair. Exactly one rule
    // spans them, and it must carry the phone band's max-width.
    const spans = [...css.matchAll(/\.expense-group--catalog \{[^}]*grid-column[^}]*\}/g)];
    expect(spans, 'exactly one catalog full-span rule').toHaveLength(1);
    const before = css.slice(0, spans[0].index);
    const band = before.lastIndexOf('@media');
    expect(band, 'the span lives in a media band').toBeGreaterThan(-1);
    // The closest enclosing band is the ≤640px phone band — not another tier.
    expect(before.slice(band, band + 40)).toContain('max-width: 640px');
  });
});
