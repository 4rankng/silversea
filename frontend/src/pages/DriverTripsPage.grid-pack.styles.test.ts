import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1203 re-retest (QA FAIL 29/11, build b0f34922, /my-trips 1440px) — the
// journey board's 2-column card grid STRETCHES row siblings to equal height.
//
// History: SIL-1203/SIL-1204 (wave a8f059c0) pinned align-items: stretch and
// both PASS rounds measured 0 footer offset. P2-13 retest (28/11) flipped to
// align-items: start after a ~350px void complaint, and the FAIL 29/11 came
// back the other way: natural heights left card heights 282 vs 313px and
// footers offset 30–41px on 5/9 Lịch sử rows. The LATEST ruling wins: the
// stretch model returns.
//
// The law, pinned here:
//   1. the list is two columns on desktop and stretches items to their row —
//      no align-items: start on the list (the natural-height model must not
//      return);
//   2. the card is a COLUMN of blocks with NO percentage height (the old
//      fixed-height model overflowed the row and overlapped the next one);
//   3. the footer GROUP (gate hint + CTA) keeps the margin-top: auto pin — it
//      is what puts every 'Xem chi tiết' of a row on ONE line under stretch,
//      with the hint riding ABOVE the button (a tail below the CTA un-pins
//      the button and drifts the row's buttons apart — 62px, fail 29/11);
//   4. the mobile band (<1024px) stays a single column.
const css = readFileSync(resolve(process.cwd(), 'src/pages/DriverTripsPage.css'), 'utf8');

/** Every `@media` block body in the sheet, in source order. */
function mediaBlocks(): string[] {
  const blocks: string[] = [];
  const opener = /@media[^{]*\{/g;
  for (let match = opener.exec(css); match !== null; match = opener.exec(css)) {
    const openerEnd = match.index + match[0].length;
    let depth = 1;
    let index = openerEnd;
    while (index < css.length && depth > 0) {
      if (css[index] === '{') depth += 1;
      else if (css[index] === '}') depth -= 1;
      index += 1;
    }
    blocks.push(css.slice(openerEnd, index - 1));
  }
  return blocks;
}

/** The sheet with its @media blocks stripped — the always-on rules. */
const baseSheet = mediaBlocks().reduce((sheet, block) => sheet.replace(block, ''), css);

/** The body of a rule whose selector sits alone on its line. */
function ruleBody(selector: string, scope: string = baseSheet): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = scope.match(new RegExp(`^\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm'));
  expect(match, `expected a rule for ${selector}`).toBeTruthy();
  return match![1]!;
}

const desktopBand = mediaBlocks().find((block) => block.includes('.driver-journey__list'));
expect(desktopBand, 'expected a ≥1024px band that lays the journey list out').toBeTruthy();

describe('DriverTripsPage — the journey card grid stretches row siblings (SIL-1203 re-retest 29/11)', () => {
  it('lays the board out in two columns and stretches cards to their row', () => {
    const list = ruleBody('.driver-journey__list', desktopBand!);
    expect(list).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    // Row siblings share one height, so the 'Xem chi tiết' footers align —
    // the natural-height law left footers offset 30–41px.
    expect(list).toMatch(/align-items:\s*stretch/);
    expect(list).not.toMatch(/align-items:\s*start/);
  });

  it('carries no align-self override on the group or the card', () => {
    expect(ruleBody('.driver-journey-group', desktopBand!)).not.toMatch(/align-content/);
    expect(css).not.toMatch(/\.driver-journey-card\s*\{[^}]*align-self:\s*stretch/);
    expect(desktopBand!).not.toMatch(/align-self:\s*start/);
  });

  it('gives the card no percentage height — it overflowed the row and overlapped the next one', () => {
    expect(css).not.toMatch(/^\s*\.driver-journey-card\s*\{[^}]*height\s*:/m);
  });

  it('makes the card a column so the footer group stays pinned to the card bottom edge', () => {
    const card = ruleBody('.driver-journey-card');
    expect(card).toMatch(/display:\s*flex/);
    expect(card).toMatch(/flex-direction:\s*column/);
    // The pin lives on the footer group (hint + CTA as one unit): the CTA is
    // the group's bottom edge, so the row's buttons share ONE line even when
    // the accept-gate hint rides along. The button must NOT re-declare its
    // own auto margin — two auto margins split the slack and lift the CTA.
    expect(ruleBody('.driver-journey-card__footer-group')).toMatch(/margin-top:\s*auto/);
    expect(ruleBody('.driver-journey-card__footer')).not.toMatch(/margin-top:\s*auto/);
  });

  it('keeps the mobile band a single column', () => {
    const base = ruleBody('.driver-journey__list');
    expect(base).not.toMatch(/grid-template-columns/);
    expect(base).not.toMatch(/align-items/);
    // The card's own rule stays width-agnostic — no height, no align-self.
    const card = ruleBody('.driver-journey-card');
    expect(card).not.toMatch(/height\s*:/);
    expect(card).not.toMatch(/align-self/);
  });
});
