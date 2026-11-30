import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1196/SIL-1197 (QA wave a8f059c0) — /ops/fleet-tracking: MAIN.app-body
// is the page's single vertical scroller. The old max-height pane owned the
// scrolling and moved wholesale under the page wheel while the sticky thead
// resolved against it — the header left with the page. The wrapper now clips
// horizontally only (overflow-x: clip is not a scroll container), so the
// thead pins against .app-body flush under the topbar through the shared
// --sticky-thead-top negation, and the plate td keeps table-cell layout so
// its divider spans the full row height.
const css = readFileSync(resolve(process.cwd(), 'src/pages/OpsFleetTrackingPage.css'), 'utf8');

function ruleBody(selector: string, source = css): string {
  const pattern = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`);
  const match = source.match(pattern);
  expect(match, `expected a rule for ${selector}`).toBeTruthy();
  return match![1];
}

describe('OpsFleetTrackingPage — the document is the single vertical scroller (SIL-1197)', () => {
  it('clips horizontally without ever becoming a scroll container', () => {
    const scroll = ruleBody('.ops-fleet__scroll').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(scroll).toMatch(/overflow-x:\s*clip/);
    expect(scroll).toMatch(/overflow-y:\s*visible/);
    expect(scroll).not.toMatch(/overflow:\s*auto/);
    expect(scroll).not.toMatch(/max-height/);
    expect(scroll).toMatch(/container-type:\s*inline-size/);
  });

  it('pins the opaque header band flush under the topbar', () => {
    const band = css.slice(css.indexOf('@container (min-width: 701px)'));
    expect(band).toMatch(/\.ops-fleet \.ops-fleet__table thead th\s*\{\s*position:\s*sticky;\s*top:\s*var\(--sticky-thead-top, -24px\);\s*z-index:\s*3;\s*background:\s*var\(--surface-2\);\s*border-bottom:\s*1px solid var\(--line-strong\);\s*\}/);
    // Corner radii ride the pinned th so the header never pokes past the
    // pane's rounded top corners at rest.
    expect(band).toMatch(/\.ops-fleet \.ops-fleet__table thead th:first-child \{ border-top-left-radius: 12px; \}/);
    expect(band).toMatch(/\.ops-fleet \.ops-fleet__table thead th:last-child \{ border-top-right-radius: 12px; \}/);
  });

  it('never pins a first column against a scrollport the page does not have', () => {
    expect(css).not.toMatch(/position:\s*sticky;\s*\n\s*left:\s*0/);
    expect(css).not.toMatch(/tbody td:first-child\s*\{\s*(?:position:\s*sticky;)?[^}]*border-right/);
  });

  it('never uses a box-shadow seam — the global flat-surface reset nulls them', () => {
    const band = css.slice(css.indexOf('@container (min-width: 701px)'));
    expect(band).not.toMatch(/box-shadow/);
  });
});

describe('OpsFleetTrackingPage — the plate td keeps table-cell layout (SIL-1196)', () => {
  it('never overrides the plate cell display off the table-cell axis', () => {
    const plate = ruleBody('.ops-fleet__plate').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(plate).not.toMatch(/display:\s*(?:inline-flex|flex|block)/);
    expect(plate).toMatch(/white-space:\s*nowrap/);
  });
});

/* SIL-1413 (id 1813) supersession 2026-11-29 — content-aware column budgets
   + 'an cot all-empty' + D4 filter-strip whitespace, desktop tabular band
   (≥1024px viewport ≈ the @container (min-width: 701px) face). The free-text
   cut below is an owner-directive supersession of the card 20260922_37
   no-truncation doctrine FOR THE TÊN TÀI XẾ CELL ONLY. */
describe('OpsFleetTrackingPage — SIL-1413 (id 1813) column budgets', () => {
  it('identifier leaves keep nowrap-whole runs with the named floors (Biển số 110 / Rơ-moóc 115 / Lệnh 145)', () => {
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [col, floor] of [['plate', 110], ['trailer', 115], ['order', 145]] as const) {
      const pair = bare.match(
        new RegExp(`\\.ops-fleet \\.ops-fleet__table th\\.ops-fleet__col--${col},\\s*\\n\\s*\\.ops-fleet \\.ops-fleet__table td\\.ops-fleet__col--${col} \\{([^}]*)\\}`),
      )?.[1] ?? '';
      expect(pair, `${col} th+td budget rule`).not.toBe('');
      expect(pair).toMatch(new RegExp(`min-width:\\s*${floor}px`));
      expect(pair).toMatch(/white-space:\s*nowrap/);
      expect(pair).not.toMatch(/text-overflow:\s*ellipsis/);
    }
    // Widths ride the th (fixed layout sizes columns from the first row) and
    // carry the px budget AS the width — D3 retest 30/11 (#13100): fixed
    // table layout DROPS `max(share, floor)` declarations entirely (browser
    // repro: all three identifier columns collapsed to the same 118px auto
    // share), so the named budget is the width itself; the trailing `auto`
    // column absorbs the remainder and the floors can never re-shrink.
    expect(bare).toMatch(/\.ops-fleet \.ops-fleet__table th\.ops-fleet__col--plate \{\s*width:\s*110px;\s*\}/);
    expect(bare).toMatch(/\.ops-fleet \.ops-fleet__table th\.ops-fleet__col--trailer \{\s*width:\s*115px;\s*\}/);
    expect(bare).toMatch(/\.ops-fleet \.ops-fleet__table th\.ops-fleet__col--order \{\s*width:\s*145px;\s*\}/);
    expect(bare).toMatch(/\.ops-fleet \.ops-fleet__table th\.ops-fleet__col--updated \{\s*width:\s*auto;\s*\}/);
  });

  it('the driver name cuts ONE line at 200px with the full name in the title tooltip (supersession 2026-11-29)', () => {
    const cut = ruleBody('.ops-fleet__cut').replace(/\/\*[\s\S]*?\*\//g, '');
    // D3 retest 30/11 (#13100): the cap is min(200px, 100%) — a bare 200px
    // span inside the 145px Lệnh-đang-gán column painted over the driver
    // name; the read-cap holds in wide cells and the cell bounds it elsewhere.
    expect(cut).toMatch(/max-width:\s*min\(200px, 100%\)/);
    expect(cut).toMatch(/white-space:\s*nowrap/);
    expect(cut).toMatch(/overflow:\s*hidden/);
    expect(cut).toMatch(/text-overflow:\s*ellipsis/);
    const tsx = readFileSync(resolve(process.cwd(), 'src/pages/OpsFleetTrackingPage.tsx'), 'utf8');
    expect(tsx, 'the cut value carries its full text').toContain('title={truck.driverName}');
    // The ≤700px card band releases the cap — mobile cards stay whole.
    const band = css.slice(css.indexOf('@container (max-width: 700px)'));
    expect(band).toMatch(/\.ops-fleet__cut \{\s*max-width:\s*none;/);
  });

  it('all-empty value columns hide themselves in the tabular band only (display rule)', () => {
    const band = css.slice(css.indexOf('@container (min-width: 701px)'));
    expect(band).toMatch(/\.ops-fleet \.ops-fleet__table \.ops-fleet__col--all-empty \{\s*display:\s*none;\s*\}/);
    // The class lands on the hidden pair's th+td from the rendered rows' data.
    const tsx = readFileSync(resolve(process.cwd(), 'src/pages/OpsFleetTrackingPage.tsx'), 'utf8');
    for (const cls of ['trailerCls', 'orderCls', 'driverCls']) {
      expect(tsx, `${cls} drives its column`).toContain(cls);
    }
  });

  it('no px-6 sites: cells run 12px horizontal (px-3 law) and the filter strip keeps an 8px row', () => {
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(bare).toMatch(/\.ops-fleet__table th,\s*\n\s*\.ops-fleet__table td \{[^}]*padding:\s*10px 12px/);
    expect(ruleBody('.ops-fleet__scope')).toMatch(/gap:\s*8px/);
  });
});
