import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1412 (id 1812) — the dense one-line desktop recipe (`.record-table--dense`
// beside `record-table ops-table` on the <table>): from tablet up the six
// ledger routes render ONE 36–40px line per record — 13px body roles, 6px 10px
// cell padding (px-2.5 py-1.5), a 36px table-cell height floor, and the in-row
// control token re-anchored to 28px so compact-control rows land at exactly
// 40px. Header stays 11px; .num keeps the base money law. Card stacks stay
// the phone face (<768px, 11px/12px scale). This file pins the recipe VALUES
// and the six-route adoption so neither can silently drift.

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

const css = read('src/styles/record-table.css');

/** The dense recipe's own @media block (the --table block shares the width). */
const denseBlock =
  [...css.matchAll(/@media \(min-width: 768px\)\s*\{[\s\S]*?\n\}/g)]
    .map((m) => m[0])
    .find((block) => block.includes('.record-table--dense')) ?? '';

describe('record-table dense recipe (.record-table--dense)', () => {
  it('exists and is gated to tablet-and-wider viewports — phones keep the 11px/12px card scale', () => {
    expect(denseBlock, 'the dense recipe block exists inside @media (min-width: 768px)').not.toBe('');
    // Owner ruling 2026-11-29: never 16px input text, never 44px touch
    // targets in this recipe — the control re-anchor goes DOWN, never up.
    expect(denseBlock).not.toMatch(/16px/);
    expect(denseBlock).not.toMatch(/44px/);
  });

  it('re-scopes the body role tokens to 13px and leaves the header at 11px', () => {
    expect(denseBlock).toMatch(/--ops-table-primary-size:\s*13px;/);
    expect(denseBlock).toMatch(/--ops-table-supporting-size:\s*13px;/);
    expect(denseBlock).toMatch(/--ops-table-note-size:\s*13px;/);
    // The header role is untouched — it stays --text-label-size (11px).
    expect(denseBlock).not.toMatch(/--ops-table-header-size/);
  });

  it('takes the 6px 10px cell gutters and the 36px row floor (px-2.5 py-1.5 recipe)', () => {
    expect(denseBlock).toMatch(
      /\.record-table\.record-table--dense thead th\s*\{[^}]*padding:\s*6px 10px;/,
    );
    expect(denseBlock).toMatch(
      /\.record-table\.record-table--dense tbody th,\s*\.record-table\.record-table--dense tbody td\s*\{[^}]*padding:\s*6px 10px;[^}]*height:\s*36px;/,
    );
  });

  it('re-anchors the in-row control height to 28px so control rows land at exactly 40px', () => {
    // 28px control + 2×6px padding = 40px — the owner's ordinary ceiling.
    expect(denseBlock).toMatch(/--control-compact-h:\s*28px;/);
  });

  it('caps the in-row UUI/raw control box at the 28px boundary (retest 30/11: 43.5–44px rows → 40px)', () => {
    // min-height is a floor, not a cap: the UUI action button's own
    // py-1.5 + text line ran its box past the token to ~31.5px and every
    // deposit-tracker control row measured 43.5–44px. The boundary owns
    // the height (control-geometry law) and inline controls center on the
    // middle — never the text baseline's half-pixel slop.
    expect(denseBlock).toMatch(
      /\.record-table\.record-table--dense \[data-uui-control='button'\]\s*\{[^}]*height:\s*var\(--control-compact-h\);[^}]*min-height:\s*var\(--control-compact-h\);[^}]*padding-block:\s*0;[^}]*vertical-align:\s*middle;/,
    );
    expect(denseBlock).toMatch(
      /\.record-table\.record-table--dense \.btn--sm\s*\{[^}]*vertical-align:\s*middle;/,
    );
  });

  it('draws the row divider OUTSIDE the box (SIL-1412 retest: 40px not 41px)', () => {
    // A 1px border-bottom added a 41st pixel to every control row
    // (28 + 12 + 1) and QA measured exactly that overshoot. The rule is
    // an inset shadow — same line, zero layout height. Text rows keep the
    // 36px floor; control rows land exactly 40px.
    const body = denseBlock.match(
      /\.record-table\.record-table--dense tbody th,\s*\.record-table\.record-table--dense tbody td\s*\{([^}]*)\}/,
    )?.[1] ?? '';
    expect(body).toMatch(/border-bottom:\s*0;/);
    expect(body).toMatch(/box-shadow:\s*inset 0 -1px 0 var\(--line\);/);
  });

  it('keeps the action run on ONE row (SIL-1412 retest: deposit 69px → 40px)', () => {
    // Two btn--sm triggers wrapped to two 28px lines in a squeezed action
    // cell (2×28 + 12 + 1 = 69px). nowrap keeps the run inline; an
    // over-wide run rides the shared --scroll boundary instead.
    expect(denseBlock).toMatch(
      /\.record-table\.record-table--dense tbody td\.record-table__action\s*\{[^}]*white-space:\s*nowrap;/,
    );
  });

  it('restores the shared .num money law (right edge, atomic) where the card band would drop it', () => {
    expect(denseBlock).toMatch(
      /\.record-table\.record-table--dense tbody td\.num\s*\{[^}]*text-align:\s*right;[^}]*white-space:\s*nowrap;[^}]*overflow-wrap:\s*normal;/,
    );
    // tabular-nums already rides every td in operational-table-typography.css.
    expect(read('src/styles/operational-table-typography.css')).toMatch(
      /:where\(table tbody td\)\s*\{[^}]*font-variant-numeric:\s*tabular-nums/,
    );
  });
});

describe('SIL-1412 six-route adoption (table mode + dense recipe)', () => {
  it.each([
    ['src/pages/AccountingInvoiceTrackingPage.tsx'],
    ['src/pages/accounting/DepositRefundTrackerPage.tsx'],
    ['src/pages/accounting/CostReconciliationPage.tsx'],
    ['src/features/accounting/AccountingWorkInbox.tsx'],
    ['src/features/accounting/AccountingTransportRegister.tsx'],
    ['src/pages/DebtListPage.tsx'],
    ['src/pages/config/FactoriesConfigPage.tsx'],
  ])('adopts --table + --dense on %s', (file) => {
    const src = read(file);
    // The wrap opts into table geometry from 768px up (cards stay below)…
    expect(src).toMatch(/record-table-wrap[^"']*record-table-wrap--table/);
    // …and the table carries the dense one-line modifier.
    expect(src).toMatch(/record-table ops-table[^"']*record-table--dense/);
  });
});
