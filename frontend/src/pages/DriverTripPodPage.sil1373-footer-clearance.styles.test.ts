/**
 * SIL-1373 (UX-10, SS29) — the pod completion footer must ride ABOVE the
 * fixed bottom nav from first paint ("On entry the fixed navigation occupies
 * the button area", report image_26): the footer pins on the shared
 * --bottom-nav-h token (same source of truth as .driver-task-complete-sticky)
 * and the completion button keeps the 44px touch hit-area floor.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/pages/DriverTripPodPage.css'), 'utf8');
const footerRule = css.match(/\.driver-trip-pod-screen \.driver-task-footer\s*\{[^}]*\}/)?.[0] ?? '';
const buttonRule = css.match(/\.driver-trip-pod-screen \.driver-task-complete\s*\{[^}]*\}/)?.[0] ?? '';

describe('DriverTripPodPage — SIL-1373 footer clears the fixed bottom nav (styles)', () => {
  it('the action area pins on the shared nav token — sticky + --bottom-nav-h offset', () => {
    expect(footerRule, '.driver-trip-pod-screen .driver-task-footer rule exists').not.toBe('');
    expect(footerRule).toMatch(/position:\s*sticky/);
    expect(footerRule).toMatch(/bottom:\s*var\(--bottom-nav-h\)/);
  });

  it('the pinned footer masks content scrolling under it', () => {
    expect(footerRule).toMatch(/background:\s*var\(--surface-2\)/);
  });

  it('the completion button keeps the 44px touch floor', () => {
    expect(buttonRule, '.driver-trip-pod-screen .driver-task-complete rule exists').not.toBe('');
    expect(buttonRule).toMatch(/min-height:\s*var\(--control-touch-h/);
  });
});
