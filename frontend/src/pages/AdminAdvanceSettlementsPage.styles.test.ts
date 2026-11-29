import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1175 — the "Phiếu hoàn ứng" KPI strip holds TWO cards (Đã ghi nhận ·
// Tồn tạm ứng). The track list was pinned to three columns, so at 1440px the
// row ran 1144px wide with only two cards in it: the third column (x≈1035 →
// 1417) showed bare page background — an empty sage band beside the cards.
// The strip must fill its row with the cards it actually has, and the column
// count must follow the rendered card count so a card added or removed can
// never leave a hole.
const css = readFileSync(resolve(process.cwd(), 'src/pages/AdminAdvanceSettlementsPage.css'), 'utf8');

/** Bodies of every rule whose selector text contains `fragment` (literal). */
function ruleBodiesFor(fragment: string): string[] {
  const escaped = fragment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...css.matchAll(new RegExp(`${escaped}[^{]*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
}

/** Full text of the at-rule block starting at `header`, braces counted. */
function atRuleBlock(header: string): string {
  const start = css.indexOf(header);
  expect(start, `missing at-rule ${header}`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  return '';
}

describe('AdminAdvanceSettlementsPage — the KPI strip fills its row (SIL-1175)', () => {
  it('derives the desktop column count from the cards (auto-fit), not a fixed 3', () => {
    expect(css).toMatch(
      /\.as-page \.as-kpi-row \{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(180px,\s*1fr\)\)/s,
    );
  });

  it('keeps no fixed column count for the strip in any band', () => {
    // A fixed track list is the pitfall: 2 cards in 3 columns left the third
    // cell empty, and the same list would leave a hole the moment the strip
    // grows a card. (The ledger grid below keeps its own fixed tracks — that
    // is a table, not the KPI strip.)
    expect(css).not.toMatch(/\.as-page \.as-kpi-row \{[^}]*grid-template-columns:\s*repeat\(\d/s);
  });

  it('keeps the phone band card-driven — one column per rendered card', () => {
    expect(css).toMatch(
      /\.as-page \.as-kpi-row \{[^}]*grid-auto-flow:\s*column;[^}]*grid-auto-columns:\s*minmax\(0,\s*1fr\)/s,
    );
  });

  it('still lays the strip out as a grid that spans the row', () => {
    expect(css).toMatch(/\.as-page \.as-kpi-row \{[^}]*display:\s*grid;/s);
    expect(css).toMatch(/\.as-page \.as-kpi \{[^}]*min-width:\s*0;/s);
  });
});

// SIL-1411 (surface 1c) — the shared StatusStrip (absolute left:0 3×20px
// half-pill) must paint whole at the row's / card's left edge. The clip that
// shaved it at subpixel widths is banned in BOTH channels: inline on the
// desktop row (pinned on the rendered DOM in AdminAdvanceSettlementsPage
// .test.tsx) and in the mobile card's CSS rule (the card carries the strip
// too, and its rule kept `overflow: hidden`).
describe('AdminAdvanceSettlementsPage — rows and cards never clip the strip (SIL-1411 1c)', () => {
  it('the as-mcard rule keeps the strip anchor and drops the overflow clip', () => {
    const mcardRules = ruleBodiesFor('.as-page .as-mcard');
    expect(mcardRules.some((body) => /position:\s*relative/.test(body))).toBe(true);
    expect(mcardRules.join('\n')).not.toMatch(/overflow:\s*hidden/);
  });

  it('no stylesheet rule clips a strip host (as-grid-row / as-mcard)', () => {
    expect(ruleBodiesFor('.as-page .as-grid-row').join('\n')).not.toMatch(/overflow:\s*hidden/);
    expect(ruleBodiesFor('.as-page .as-mcard').join('\n')).not.toMatch(/overflow:\s*hidden/);
  });
});

// SIL-1411 (surface 3b) — 'clip phải': the grid/card switch used to key on
// the VIEWPORT (`@media (max-width: 1100px)`), so at viewport 1101px+ behind
// the ~248px app sidebar the ledger grid rendered at a panel width far below
// its min fit and the row ate its right tracks. The switch must key on the
// panel's true width (`@container` on `.as-panel`), and the min-fit rationale
// must stay true to the actual track minimums.
describe('AdminAdvanceSettlementsPage — grid/card switch keys on the container (SIL-1411 3b)', () => {
  it('the panel declares inline-size containment and the switch lives in @container (max-width: 1100px)', () => {
    expect(css).toMatch(/\.as-page \.as-panel \{[^}]*container-type:\s*inline-size/);
    const band = atRuleBlock('@container (max-width: 1100px)');
    expect(band).toContain('.as-page .as-ledger-scroll { display: none; }');
    expect(band).toMatch(/\.as-page \.as-cards \{[^}]*display:\s*grid;/);
    expect(band).toMatch(/\.as-page \.as-mcard \{[^}]*margin-bottom:\s*0;/);
  });

  it('the @media (max-width: 1100px) band keeps only the cosmetic panel chrome — never the switch', () => {
    const band = atRuleBlock('@media (max-width: 1100px)');
    expect(band).toMatch(/\.as-page \.as-panel \{[^}]*background:\s*transparent/);
    expect(band).not.toContain('.as-ledger-scroll { display: none; }');
    expect(band).not.toMatch(/\.as-page \.as-cards \{[^}]*display:\s*grid;/);
  });

  it('the row min-fit rationale is on record and matches the live track minimums', () => {
    // 8 minmax minimums + 7×8px gaps + 2×16px row padding must total the
    // documented min fit — the width below which the ledger must already
    // have become records.
    const tracks = ruleBodiesFor('.as-page .as-grid-head').find((body) => body.includes('minmax(')) ?? '';
    const minSum = [...tracks.matchAll(/minmax\((\d+)px/g)].reduce((sum, m) => sum + Number(m[1]), 0);
    expect(minSum).toBe(938);
    const minFit = minSum + 7 * 8 + 2 * 16;
    expect(minFit).toBe(1026);
    expect(css).toContain(`${minSum}px of tracks`);
    expect(css).toContain(`= ${minFit}px`);
  });
});
