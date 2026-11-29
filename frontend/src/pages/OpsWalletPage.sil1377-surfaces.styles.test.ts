import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1377 (UX-13 retest, d — SS29 QA 29/11) — surface hierarchy on the
// LOADED /ops/wallet: the parent sections rendered transparent against the
// sage canvas while only the table rows were solid white, so section
// boundaries did not read. The balance strip, every ledger panel and the
// table blocks now share ONE surface contract: solid --surface inside the
// shared 1px --line frame with the page's 12px radius.
const css = readFileSync(resolve(process.cwd(), 'src/pages/OpsWalletPage.css'), 'utf8');

function ruleBody(selector: string, source = css): string {
  const pattern = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`);
  const match = source.match(pattern);
  expect(match, `expected a rule for ${selector}`).toBeTruthy();
  return match![1];
}

describe('SIL-1377 (UX-13 retest) — wallet surface hierarchy on the loaded page', () => {
  it('the balance strip is a solid bordered surface, not ruled canvas text', () => {
    const rail = ruleBody('.ops-wallet .summary-rail');
    expect(rail).toMatch(/background:\s*var\(--surface\)/);
    expect(rail).toMatch(/border:\s*1px solid var\(--line\)/);
    expect(rail).toMatch(/border-radius:\s*12px/);
  });

  it('every table block is a solid white panel with the shared border', () => {
    const scroll = ruleBody('.ops-wallet__scroll');
    expect(scroll).toMatch(/background:\s*var\(--surface\)/);
    expect(scroll).not.toMatch(/var\(--bg-1\)/);
    expect(scroll).toMatch(/border:\s*1px solid var\(--line\)/);
  });

  it('fund-book aggregates get the same panel treatment as the closing summary', () => {
    const closing = ruleBody('.ops-fund-book__summary');
    const period = ruleBody('.ops-fund-book__period-summary');
    for (const block of [closing, period]) {
      expect(block).toMatch(/background:\s*var\(--surface\)/);
      expect(block).toMatch(/border:\s*1px solid var\(--line\)/);
    }
  });
});
