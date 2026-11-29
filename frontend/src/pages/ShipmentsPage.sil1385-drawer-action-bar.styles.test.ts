import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * SIL-1385 (QA 29/11, drawer 'Sửa lô hàng' 1440) — the drawer action bar
 * contract:
 *
 * 1. WIDTH — the worksheet grid is literally one track wide. Every child of
 *    the workspace/form spans the explicit column plus its implicit twin
 *    (`1 / 3`), auto-placed ones included. Chrome's row-major auto-placement
 *    used to park the first free item in the phantom twin and size the twin
 *    to it (bar 845px of a 1192px drawer, a 330px right gap, and the
 *    Lịch & Ghi chú / Tờ khai bands squeezed side-by-side).
 *
 * 2. NO-OVERLAP — at ≥1280 the bar leaves the drawer body's scroll path and
 *    rests at the form's end. The sticky variant floated one stuck band
 *    across whatever the form scrolled beneath it (2px onto the 'Mô tả
 *    hàng hóa' input at QA's cuối-form state; the sweep law — QA measures
 *    every scroll position — demands 0px). ≤1279 keeps the SIL-1150 sticky
 *    footer untouched (ticket scope: tablet/mobile giữ nguyên).
 */
const ONESCREEN = readFileSync(
  join(__dirname, '../pages/clerk/ClerkShipmentCreatePage.onescreen.css'),
  'utf8',
);
const SHIPMENTS = readFileSync(join(__dirname, './ShipmentsPage.css'), 'utf8');

describe('SIL-1385 drawer action bar', () => {
  it('every worksheet child spans the explicit column plus its implicit twin', () => {
    expect(ONESCREEN).toContain('.csc-workspace > *,');
    expect(ONESCREEN).toContain('.csc-form > * { grid-column: 1 / 3; }');
    // The blanket is a (0,1,0)-specificity tie with the [data-freight-preview]
    // pin — source order is the tie-break, so the blanket must come first.
    const blanket = ONESCREEN.indexOf('.csc-workspace > *,');
    const freight = ONESCREEN.indexOf('[data-freight-preview] { grid-area:');
    expect(blanket).toBeGreaterThan(-1);
    expect(freight).toBeGreaterThan(blanket);
  });

  it('desktop band: the bar rests in flow at the form end; ≤1279 keeps the sticky footer', () => {
    expect(SHIPMENTS).toMatch(
      /@media \(min-width: 1280px\) \{\s*\.cus-shipment-drawer \.csc-form-actions \{\s*position: static;/,
    );
    // SIL-1150's sticky footer stays for tablet/phone (ticket: giữ nguyên).
    expect(SHIPMENTS).toMatch(
      /\.cus-shipment-drawer \.csc-form-actions \{\s*position: sticky;\s*bottom: 0;/,
    );
  });
});
