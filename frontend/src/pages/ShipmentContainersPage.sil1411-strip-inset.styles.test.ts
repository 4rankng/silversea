import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1411 surface 1 — the /shipments-detail board's left-edge half-pill: the
// shared StatusStrip (absolute left:0 3×20px) sat flush against the ledger's
// clip edge (the 1119–1560px scroll band clips; the card edge subpixel-clips
// the rest) and lost its left half. The fix is the pl-2 table inset — the QA
// 28/11 T8 pattern already proven on /shipments (.cus-dashboard-viewport).
const css = readFileSync(resolve(process.cwd(), 'src/pages/ShipmentContainersPage.css'), 'utf8');

describe('SIL-1411 — /shipments-detail status strip walks off the clip edge', () => {
  it('the ledger carries the pl-2 inset at its clip edge', () => {
    const rule = css.match(/\.shipment-container-ledger\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule, '.shipment-container-ledger rule exists').not.toBe('');
    expect(rule).toMatch(/padding-inline-start:\s*8px/);
  });

  it('the shared StatusStrip anchor is untouched — the inset moves the clip edge, never the strip', () => {
    const strip = readFileSync(resolve(process.cwd(), 'src/components/shared/StatusStrip.tsx'), 'utf8');
    expect(strip).toContain('left: 0');
  });
});
