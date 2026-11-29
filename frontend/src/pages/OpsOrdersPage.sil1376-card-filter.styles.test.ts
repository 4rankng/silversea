import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1376 (UX-12, SS29) — the Ops "Kế hoạch làm hàng" filter panel and lot
// card, measured by QA at 545/390 CSS px: the panel hugged ~390px and stacked
// search + date into a 163px tower on a 529px content area; the card ran
// 330px @545 / 366px @390 with every fact on its own full-width band and a
// 36px-wide pin. Spec: search + date share ONE baseline inside a ≤88px panel
// using the available width; the collapsed card is ≤200px @545 / ≤230px @390;
// status sits beside the bill, the container disclosure and the action share
// a row. (Input type scale stays the 12px filter law and the pin keeps its
// report 36px width — ruling owner 29/11 cancelled BOTH spec items: the 16px
// input and the ≥44px interactive target. The pin's 44px HEIGHT stays as the
// 51px row-density driver accepted by UX-13 / SIL-1377.)
const css = readFileSync(resolve(process.cwd(), 'src/pages/OpsOrdersPage.css'), 'utf8');

function ruleBody(selector: string, source = css): string {
  const pattern = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`);
  const match = source.match(pattern);
  expect(match, `expected a rule for ${selector}`).toBeTruthy();
  return match![1];
}

describe('SIL-1376 (UX-12) — Ops filter panel: one baseline, available width', () => {
  it('desktop keeps the SIL-1309 content hug', () => {
    const panel = ruleBody('.ops-orders .filter-bar--card');
    expect(panel).toMatch(/width:\s*fit-content/);
    expect(panel).toMatch(/max-width:\s*100%/);
  });

  it('uses the available width at phone/tablet band so search + date never stack', () => {
    const narrow = css.slice(css.indexOf('@media (max-width: 640px)'));
    const panel = ruleBody('.ops-orders .filter-bar--card', narrow);
    expect(panel).toMatch(/width:\s*100%/);
  });

  it('yields the search floor at 390px so both complete inputs fit one line', () => {
    const phone = css.slice(css.indexOf('@media (max-width: 480px)'));
    const search = ruleBody('.ops-orders .filter-bar > .filter-bar__search,\n  .ops-orders .filter-bar .filter-bar__search-cell', phone);
    expect(search).toMatch(/flex-basis:\s*140px/);
    expect(search).toMatch(/min-width:\s*140px/);
  });
});

describe('SIL-1376 (UX-12) — the compact lot card anatomy', () => {
  it('stacks bill+status header, customer+route fact row, disclosure+action row', () => {
    const band = css.slice(css.indexOf('@container (max-width: 900px)'));
    const row = ruleBody('.ops-orders__table .ops-orders__row', band);
    expect(row).toMatch(/grid-template-areas:\s*'bill\s+status'\s*'customer\s+route'\s*'cont\s+actions';/s);
    expect(row).toMatch(/grid-template-columns:\s*minmax\(0, 1\.15fr\) minmax\(0, 1fr\)/);
  });

  it('places the status beside the bill and clears the pin gutter', () => {
    const band = css.slice(css.indexOf('@container (max-width: 900px)'));
    const status = ruleBody('.ops-orders__table .ops-orders__row > .col-status', band);
    expect(status).toMatch(/grid-area:\s*status/);
    expect(status).toMatch(/padding-right:\s*48px/);
  });

  it('puts the container disclosure on the action row and the pin at the report 36×44 size', () => {
    const band = css.slice(css.indexOf('@container (max-width: 900px)'));
    expect(ruleBody('.ops-orders__table .ops-orders__row > .col-cont', band)).toMatch(/grid-area:\s*cont/);
    const pin = ruleBody('.ops-pin');
    // Ruling 29/11: the ≥44px target item is gone — width back to 36px.
    expect(pin).toMatch(/width:\s*36px/);
    expect(pin).not.toMatch(/width:\s*44px/);
    // Height 44px is NOT the cancelled target item — it is the row-height
    // driver (UX-13 / SIL-1377 accepts 51px rows on this build).
    expect(pin).toMatch(/height:\s*44px/);
  });
});
