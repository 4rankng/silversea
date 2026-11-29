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
 * 2. NO-OVERLAP (SIL-1408 B4 supersedes the ≥1280-static lever) — the bar
 *    leaves the drawer body's scroll path ENTIRELY: it docks in the drawer
 *    footer band (shrink-0 under the flex-1 overflow-y-auto body), full
 *    width, at every viewport. The floating variants (sticky band bleeding
 *    across the inset, static at the form end) are gone with the class —
 *    the sweep law (QA measures every scroll position) is structural now.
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

  it('the bar docks in the drawer footer band — never floating over the body', () => {
    // SIL-1408 (B4): the docked bar is a static, full-width, bordered band
    // inside .drawer__foot — the flex-column footer under the scroll area.
    expect(SHIPMENTS).toMatch(
      /\.cus-shipment-drawer \.drawer__foot \.csc-form-actions \{\s*position:\s*static;/,
    );
    expect(SHIPMENTS).toMatch(
      /\.cus-shipment-drawer \.drawer__foot \.csc-form-actions \{[^}]*width:\s*100%;/,
    );
    // The floating variants are gone: no sticky pin, no bleed margins, no
    // viewport pinning of the bar inside the lot drawer.
    expect(SHIPMENTS).not.toMatch(/\.cus-shipment-drawer \.csc-form-actions \{/);
  });
});
