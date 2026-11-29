import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// AUI-01 (audit 2026-11-27) — /debt: the conditional bucket-share column
// shifted every nth-child track rule, crushing the numeric columns. Tracks
// key on the data label instead (both th and td), the board scrolls inside
// its shared wrap, and numeric/date tokens never wrap mid-number.
// SIL-1412 (id 1812, 2026-11-29): the desktop face adopts the shared dense
// one-line recipe (record-table-wrap--table + record-table--dense) — every
// tbody cell renders ONE line from 768px up, long text truncates with the
// FULL value in the title tooltip, and the m-card stack is the <768px
// phone face only.
const css = readFileSync(resolve(process.cwd(), 'src/pages/DebtListPage.css'), 'utf8');
const tsx = readFileSync(resolve(process.cwd(), 'src/pages/DebtListPage.tsx'), 'utf8');

describe('DebtListPage — dense one-line table (SIL-1412) + attribute-keyed tracks (audit 2026-11-27 AUI-01)', () => {
  it('adopts the shared dense table recipe on the desktop table', () => {
    // SIL-1412 (id 1812) supersession 2026-11-29: the wrap gains the
    // --table opt-in (real table geometry from tablet up — the ≤1100px
    // container card band must not collapse the desktop face) and the
    // table carries record-table--dense beside its page class.
    expect(tsx).toContain('className="record-table-wrap record-table-wrap--table record-table-wrap--scroll"');
    expect(tsx).toContain('className="record-table ops-table record-table--dense debt-list-table"');
  });

  it('never sizes tracks by nth-child', () => {
    expect(css).not.toMatch(/debt-list-table thead th:nth-child/);
  });

  it('keys each value track on its data label, header and body alike', () => {
    const tracks: Array<[string, number]> = [
      ['Loại hình xe', 110],
      // SIL-1412 (id 1812) supersession 2026-11-29: 130 → 200 — the total
      // cell merges 'money · status' on ONE baseline (wrap-at-dot retired)
      // and 130px truncated the status suffix on every realistic row.
      ['Tổng nợ', 200],
      ['Net công nợ', 130],
      ['Tiền quá hạn', 130],
      ['Quá hạn', 90],
      ['Ngày thanh toán gần nhất', 150],
    ];
    for (const [label, px] of tracks) {
      const rule = css.match(new RegExp(String.raw`\.debt-list-table \[data-label='${label}'\]\s*\{([^}]*)\}`));
      expect(rule, `track for ${label}`).toBeTruthy();
      expect(rule![1]).toContain(`width: ${px}px`);
      expect(rule![1]).toContain(`min-width: ${px}px`);
    }
    // The conditional bucket track keys on its class (its label is dynamic).
    const bucket = css.match(/\.debt-list-table \.debt-list-table__bucket\s*\{([^}]*)\}/);
    expect(bucket).toBeTruthy();
    expect(bucket![1]).toContain('width: 110px');
    // Four plain <th> cells carry the literal data-label (SortHeaders pass
    // theirs through the dataLabel prop).
    expect(tsx.match(/<th[^>]*data-label=/g)?.length).toBe(4);
  });

  it('renders every tbody cell on ONE line with truncate+title tails', () => {
    // SIL-1412 (id 1812) supersession 2026-11-29: the 27/10 wrap laws (the
    // total status suffix wraps at the dot; the last-payment placeholder
    // wraps; long names wrap taller over a 14px-padding row) are retired —
    // the shared dense recipe owns rows at ≥768px (6px 10px padding, 36px
    // floor) and the page re-declares no tbody td padding of its own.
    expect(css).toMatch(/\.debt-list-table td\.num \{ white-space: nowrap; \}/);
    expect(css).not.toMatch(/\.debt-list-page \.debt-list-table tbody td/);
    expect(css).not.toMatch(/\.debt-list-table td\.num\.debt-list-table__total-cell/);
    // The merged total cell: money atomic (flex: none), the status suffix
    // ellipsized on the right-anchored flex line, the full 'amount · status'
    // value in the cell title.
    expect(css).toMatch(/\.debt-list-table__total-cell \.debt-list-table__amount\s*\{[^}]*flex:\s*none/);
    expect(css).toMatch(/\.debt-list-table__total-cell \.debt-list-table__debt-status\s*\{[^}]*text-overflow:\s*ellipsis/);
    // Long-text tails truncate to one line…
    for (const cut of [
      /\.debt-list-table td\[data-label='Ngày thanh toán gần nhất'\]\s*\{[^}]*text-overflow:\s*ellipsis/,
      /\.debt-list-table td\[data-label='Loại hình xe'\]\s*\{[^}]*text-overflow:\s*ellipsis/,
      /\.debt-list-table__customer-main > \.debt-list-table__customer-name\s*\{[^}]*text-overflow:\s*ellipsis/,
    ]) {
      expect(css, String(cut)).toMatch(cut);
    }
    // …and carry the FULL value in the element's title (factories
    // .factory-name pattern).
    expect(tsx).toContain('title={d.customerName}');
    expect(tsx).toContain('title={d.lastPaymentDate ? formatISODate(d.lastPaymentDate) : \'Chưa có phiếu thu\'}');
    expect(tsx).toContain('title={`${formatCurrency(d.totalOutstanding)} · ${debtStatusLabel}`}');
    expect(tsx).toContain('title={`${vehicleLabel} — Từ loại xe của chuyến');
  });

  it('gives the board a floor so the wrap owns the overflow', () => {
    // SIL-1412 (id 1812) supersession 2026-11-29: 920px → 1030px — the
    // one-line Tổng nợ track grew to 200px and with the conditional
    // bucket-share track the fixed tracks summed to exactly 920px, which
    // crushed the auto customer column to zero; the floor keeps ≥110px of
    // row identity on every canvas.
    const rule = css.match(/\.record-table\.debt-list-table\s*\{([^}]*)\}/);
    expect(rule).toBeTruthy();
    expect(rule![1]).toMatch(/min-width:\s*1030px/);
    expect(rule![1]).toMatch(/table-layout:\s*fixed/);
    // The double class must outrank styles/responsive.css's ≤1500px
    // `.record-table-wrap > table { min-width: 0 }` reset (0,1,1) — the
    // floor matters exactly on those canvases.
    expect(css).not.toMatch(/^\.debt-list-table\s*\{/m);
  });

  it('shows the card stack ONLY below 768px — 768–820 renders the dense table', () => {
    // SIL-1412 (id 1812) supersession 2026-11-29: the shared utilities.css
    // flip hands the 768–820 band to the card face; the page inverts BOTH
    // branches there (CustomersPage.css pattern — overriding one branch
    // alone leaves a dead zone where neither face renders). The inversion
    // must stay AFTER the ≤820 block: equal-specificity !important ties
    // resolve by source order.
    expect(css).toMatch(
      /@media \(min-width: 768px\) and \(max-width: 820px\)\s*\{[^}]*\.debt-list-page \.desktop-only \{ display: block !important; \}[^}]*\.debt-list-page \.mobile-only \{ display: none !important; \}/,
    );
    expect(css.indexOf('@media (min-width: 768px) and (max-width: 820px)'))
      .toBeGreaterThan(css.indexOf('@media (max-width: 820px)'));
  });
});
