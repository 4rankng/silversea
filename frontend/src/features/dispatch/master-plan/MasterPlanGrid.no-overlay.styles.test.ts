import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Owner ruling 29/11 (SIL-1300 reversed) — the master-plan rail carries NO
// 'Kéo ngang' chip/fade overlay: the host (.scroll-hint.master-plan-grid__hint)
// and lane classes are gone from the markup, the adoption block (inset var,
// chip anchor at top 96px, static ≤1417.98px fallback) is gone from the
// sheet, and the wrapper keeps its own rail (overflow-x: auto + native
// scrollbar). Only the overlay died — never re-add it.

const tsx = readFileSync(resolve(process.cwd(), 'src/features/dispatch/master-plan/MasterPlanGrid.tsx'), 'utf8');
const css = readFileSync(resolve(process.cwd(), 'src/features/dispatch/master-plan/MasterPlanGrid.css'), 'utf8');

describe('MasterPlanGrid — rail carries no scroll-hint overlay (SIL-1300 reversed)', () => {
  it('markup has no overlay host/lane classes anywhere', () => {
    expect(tsx).not.toContain('scroll-hint');
    expect(tsx).toContain('`master-plan-grid__wrapper${isCardMode');
  });

  it('sheet has no hint rules, inset var, or static fallback band', () => {
    expect(css).not.toContain('master-plan-grid__hint');
    expect(css).not.toContain('--scroll-hint-inset');
    expect(css).not.toMatch(/\.scroll-hint[^{]*\{/);
  });

  it('the wrapper keeps its own horizontal rail', () => {
    const wrapper = css.match(/\.master-plan-grid__wrapper\s*\{[^}]*\}/)?.[0] ?? '';
    expect(wrapper).toMatch(/overflow-x:\s*auto/);
  });
});
