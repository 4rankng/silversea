/**
 * SIL-1372 (UX-09, SS29) — the open-trips link on the driver trip detail
 * measured ~128×15px under the 12-trip reminder: the 44px touch hit-area
 * floor (design-guidelines §5 — the floor sizes the hit box, never the text)
 * must ride `.driver-task-link` so the link is thumb-tappable without zoom.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/pages/DriverTripDetailPage.css'), 'utf8');
const rule = css.match(/\.driver-task-link\s*\{[^}]*\}/)?.[0] ?? '';

describe('DriverTripDetailPage — SIL-1372 open-trips hit area (styles)', () => {
  it('the link carries the 44px touch band — min-height on the shared touch token', () => {
    expect(rule, '.driver-task-link rule exists').not.toBe('');
    expect(rule).toMatch(/min-height:\s*var\(--control-touch-h/);
  });

  it('the band is the link own inline box — inline-flex + centered text, no negative margins that could shrink the hit area', () => {
    expect(rule).toMatch(/display:\s*inline-flex/);
    expect(rule).toMatch(/align-items:\s*center/);
    expect(rule).not.toMatch(/margin:\s*-/);
    expect(rule).not.toMatch(/transform:\s*scale\(/);
  });
});
