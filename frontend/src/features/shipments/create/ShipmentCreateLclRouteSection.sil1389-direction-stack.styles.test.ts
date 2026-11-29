import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1389 (id 1776) — the 'Xuất khẩu' chip painted 36.8×17px over the next
// grid cell's 'Kho lấy hàng *' / 'Kho trả hàng (CFS/Cảng) *' label @1440.
// Cause: the SIL-662/663 one-line `.csc-mode` law (legend display: contents +
// nowrap) sized 'Hình thức kho [Nhập khẩu|Xuất khẩu]' to ~271px inside the
// create form's auto-fit field grid track (~232px) — the content overflowed
// right onto the neighbour label. The kho fieldset keeps the field grid's
// label-above-control shape instead (content 172px ≤ the 220px track floor);
// the mode band's one-line law for 'Loại hàng' is untouched.
const css = readFileSync(join(__dirname, '../../../pages/clerk/ClerkShipmentCreatePage.css'), 'utf8');

describe('SIL-1389 — kho direction fieldset stacks inside the field grid', () => {
  it('undoes the one-line law for the kho fieldset only (legend back to its own line, chips unindented)', () => {
    const scoped = css.match(
      /\[data-field-id='shipment-warehouse-direction'\] \.csc-mode legend\s*\{([^}]*)\}/,
    );
    expect(scoped, 'the SIL-1389 legend override is missing from ClerkShipmentCreatePage.css').toBeTruthy();
    expect(scoped![1]).toMatch(/display:\s*block/);
    expect(css).toMatch(/\[data-field-id='shipment-warehouse-direction'\] \.csc-mode\s*\{[^}]*white-space:\s*normal/);
    expect(css).toMatch(/\[data-field-id='shipment-warehouse-direction'\] \.csc-mode > div\s*\{[^}]*margin-left:\s*0/);
  });

  it("the mode band's one-line law (SIL-662/663) survives for Loại hàng", () => {
    expect(css).toMatch(/@media \(min-width: 1024px\) \{\s*\.csc-mode \{ display: block; white-space: nowrap; \}/);
    expect(css).toMatch(/\.csc-mode legend \{ display: contents; vertical-align: middle; \}/);
  });
});
