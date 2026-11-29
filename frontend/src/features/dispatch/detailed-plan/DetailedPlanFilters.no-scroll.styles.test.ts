/**
 * Owner ruling 29/11 — the /dispatch-detail toolbar NEVER scrolls sideways.
 * SIL-1292's one-line law and its sanctioned fallback ("cho cuộn ngang": a
 * ≥1280 nowrap lane scrolling under the shared fade + 'Kéo ngang' chip) are
 * both REVERSED. The strip wraps like every surface under the shared two-row
 * band law and folds its criteria one rung deeper (`desktopMaxRows={2}`),
 * and the shared overflow overlay is unadopted on this page — on the toolbar
 * AND on the grid rail below it (the rail keeps its own bounded-pane
 * overflow; only the chip overlay dies).
 *
 * Pins:
 *   1. the toolbar markup carries no overlay host/lane pair and passes the
 *      two-row budget;
 *   2. the page sheet holds no lane / no-wrap / overflow scroller for the bar;
 *   3. the grid markup drops the overlay classes while the rail keeps
 *      `overflow: auto`.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

const filtersTsx = read('src/features/dispatch/detailed-plan/DetailedPlanFilters.tsx');
const gridTsx = read('src/features/dispatch/detailed-plan/DetailedPlanGrid.tsx');
const css = read('src/features/dispatch/detailed-plan/DetailedPlanGrid.css');

describe('SIL-1292 reversed — the /dispatch-detail toolbar wraps, never scrolls', () => {
  it('renders the bar with no overlay adoption and the two-row budget', () => {
    expect(filtersTsx).not.toContain('scroll-hint');
    expect(filtersTsx).toContain('<div className="detailed-plan-filters-bar">');
    expect(filtersTsx).toContain('desktopMaxRows={2}');
    expect(filtersTsx).not.toContain('desktopMaxRows={1}');
  });

  it('holds no nowrap lane or overflow scroller for the bar in the sheet', () => {
    expect(css).not.toContain('detailed-plan-filters-bar__lane');
    const band = css.match(/@media \(min-width: 1280px\)\s*\{([\s\S]*?)\n\}/);
    if (band) expect(band[1]).not.toContain('detailed-plan-filters-bar');
    expect(css).not.toMatch(/\.detailed-plan-filters-bar[^{]*\{[^}]*flex-wrap:\s*nowrap/);
    expect(css).not.toMatch(/\.detailed-plan-filters-bar[^{]*\{[^}]*overflow-x:\s*auto/);
  });

  it('keeps the grid rail overflow but drops the overlay classes and inset', () => {
    expect(gridTsx).not.toContain('scroll-hint');
    expect(gridTsx).toContain('<div className="detailed-plan-grid__hint-host">');
    expect(gridTsx).toMatch(/detailed-plan-grid__wrapper\$\{isCardMode/);
    expect(css).toMatch(/\.detailed-plan-grid__wrapper\s*\{[^}]*overflow:\s*auto/);
    expect(css).not.toContain('--scroll-hint-inset');
  });
});
