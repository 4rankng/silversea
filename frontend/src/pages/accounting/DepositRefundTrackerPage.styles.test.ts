import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Card 20260922_53 (TC-CCP-03): the tracker table must scroll horizontally
// (never clip the action column). Dates remain atomic. SIL-1412 (id 1812)
// one-line law (≥768px): the Bill reference is an atomic token that stays
// nowrap-whole (QA-AUDIT-UI-88's complete-wrapping anatomy is the <768px
// card face) and long free text cuts with its full value in the title.
// Rule-local CSS assertions per the no-truncation test idiom.

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const css = read('src/pages/accounting/DepositRefundTrackerPage.css');
const tsx = read('src/pages/accounting/DepositRefundTrackerPage.tsx');
/** Declarations only — the sheet's prose documents which rules were deleted,
 *  and documentation must never satisfy (or trip) a pin about declarations. */
const decls = css.replace(/\/\*[\s\S]*?\*\//g, '');

const ruleFor = (selector: string): string => {
  const match = css.match(new RegExp(String.raw`${selector}\s*\{([^}]*)\}`));
  expect(match, `rule ${selector} present`).toBeTruthy();
  return match![1];
};

/** Every innermost rule of the sheet, media wrappers traversed (a wrapper is
 *  a gate, not a rule — its nested rules report their own selectors). */
const ruleList = (source: string): Array<{ selector: string; body: string }> =>
  [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selector: selector.trim().replace(/\s+/g, ' '),
    body,
  }));

describe('deposit tracker table — the shared record-table base (recipe #1)', () => {
  // Card 20260922_53 pinned the page's PRIVATE scroll/label workarounds
  // (`.table-wrap` overflow override, 1220px min-width, `.bill`/`.date-cell`
  // nowrap, the 250px action column, the `deposit-status` pill). The redesign
  // retires every one of them: the table is the ONE shared base
  // (`record-table ops-table` in `.record-table-wrap`), with the explicit shared
  // wide-text scroll adoption for customer/note/reference columns. It owns cell
  // padding, numeric alignment, token wrapping and the ≤1100px labelled
  // record-card band. The pins below therefore describe the mechanism that
  // replaced the workarounds — never re-pinned onto a rule that no longer
  // exists.
  it('imports and renders the shared base instead of a page-private skin', () => {
    expect(tsx).toContain("import '../../styles/record-table.css';");
    expect(tsx).toContain("import '../../styles/operational-table-typography.css';");
    // SIL-1412 (id 1812) supersession 2026-11-29: the wrap adds the explicit
    // table-mode opt-in (real table geometry returns from 768px up) and the
    // table carries the shared dense-recipe marker (13px body, 6px 10px
    // padding, 36px floor at ≥768px) — the <768px card face is unchanged.
    expect(tsx).toContain('className="record-table-wrap record-table-wrap--scroll record-table-wrap--table"');
    expect(tsx).toContain('className="record-table ops-table record-table--dense"');
  });

  it('the page sheet keeps no table skin at all', () => {
    // The whole private skin: min-width, the `.table-wrap` overflow override,
    // the cell padding/alignment, the cell shapes and the action-column width.
    expect(decls).not.toMatch(/deposit-tracker-table/);
    expect(decls).not.toMatch(/\.table-wrap/);
    expect(decls).not.toMatch(/min-width:\s*1220px/);
    expect(decls).not.toMatch(/250px/);
    // SIL-1412 (id 1812) supersession 2026-11-29 re-superseded by SIL-1456
    // (QA 30/11, 2nd FAIL): the word-wrap whitelist is back — the shared base
    // owns wrapping; the sheet sets white-space only where the law demands
    // it — atomic tokens stay nowrap-whole (the ≥768px compound also
    // outranks the card band's white-space relaxation in narrow containers),
    // the recovery annotation wraps at word boundaries on the <768px card
    // face, and the Bill reference runs ONE line at ≥768px. The one-line cut
    // law (and its whitelist entry) is retired: BODY free text wraps.
    const whiteSpaceRules = ruleList(decls)
      .filter((rule) => /white-space\s*:/.test(rule.body))
      .map((rule) => rule.selector);
    expect(whiteSpaceRules, 'only the documented one-line/token rules may set white-space').toEqual([
      '.deposit-col--token',
      '.deposit-col--recovery',
      ".deposit-tracker-page .record-table td.deposit-col--token, .deposit-tracker-page .record-table td[data-label='Trạng thái']",
      '.deposit-tracker-page .record-table .record-table__reference',
    ]);
    // The retired cut law must stay retired — no ellipsis cap may return.
    expect(decls).not.toMatch(/deposit-col--cut/);
    expect(decls).not.toMatch(/text-overflow/);
  });

  it('every cell carries the data-label the card band prints, money aligned', () => {
    // 11 labelled facts (SIL-764 added Phân loại) + the action cell's named label.
    expect(tsx.match(/data-label=/g)?.length).toBe(12);
    expect(tsx).toContain('<td data-label="Phân loại">');
    expect(tsx).toContain('<td data-label="Số tiền cược" className="num deposit-col--token">');
    expect(tsx).toContain('<td data-label="Ngày nộp CV" className="deposit-col--token">');
    expect(tsx).toContain('<td data-label="Ngày dự kiến hoàn cược" className="deposit-col--token">');
  });

  it('the action cell rides the shared action slot on ONE compact row', () => {
    // AUI-03 (audit 2026-11-27) + SIL-1172 (QA wave a8f059c0): the action
    // column is a real named column — the header PRINTS "Thao tác" and every
    // cell carries the data-label.
    // SIL-1412 (id 1812) supersession 2026-11-29: the SIL-1172 stacked
    // full-width-button run and the 164px last-col floor are retired — the
    // two btn--sm triggers ("Ngày CV / số tiền" popover + "Đã hoàn cược")
    // ride the shared inline run on ONE compact row (the dense recipe
    // re-anchors btn--sm to 28px so the row lands at 40px). The money
    // quick-edit popover trigger/behaviour is untouched.
    // CR12-01 (SIL-1462): the column carries the .deposit-col--action hook —
    // the ≥768px right-pin law binds BOTH the th and the td through the
    // class (no :last-child selector may exist — the styles-test ban below
    // and the fit law both need a class hook, not a position).
    expect(tsx).toContain('<td data-label="Thao tác" className="record-table__action deposit-col--action">');
    expect(tsx).toContain('<th className="deposit-col--action">Thao tác</th>');
    // CR12-01 (SIL-1462): the date trigger is ICON-ONLY — a raw .btn--secondary
    // .btn--sm (the money quick-edit idiom) because RAC Button drops the
    // title DOM prop; name + tooltip stay exactly 'Ngày CV / số tiền'.
    // SIL-1456 retest (QA 30/11, 2nd FAIL): the refund trigger joins it —
    // the text run ("Đã hoàn cược" ~110px) measured the dock at 172px, so a
    // raw .btn--primary .btn--sm Check icon takes the slot with title +
    // aria-label kept EXACTLY 'Đã hoàn cược' (name-based pins and screen
    // readers read the same button).
    expect(tsx).toMatch(/<button\s+type="button"\s+className="btn btn--secondary btn--sm"\s+title="Ngày CV \/ số tiền"\s+aria-label="Ngày CV \/ số tiền"/);
    expect(tsx).toMatch(/<button\s+type="button"\s+className="btn btn--primary btn--sm"\s+title="Đã hoàn cược"\s+aria-label="Đã hoàn cược"\s+disabled=\{Number\(row\.depositAmount\)/);
    expect(decls).not.toMatch(/min-width:\s*164px/);
    expect(decls).not.toMatch(/(?:th|td):last-child/);
    expect(decls).not.toMatch(/@container \(min-width: 1101px\)/);
    // The ≥768px face restores the shared 6px breathing room between the two
    // buttons where the card band zeroes it.
    expect(css).toMatch(
      /@media \(min-width: 768px\)[\s\S]*?td\.record-table__action > \.btn \+ \.btn\s*\{\s*margin-inline-start:\s*6px/,
    );
    const shared = readFileSync(resolve(process.cwd(), 'src/styles/record-table.css'), 'utf8');
    expect(shared).toMatch(/@container \(max-width:\s*1100px\)[\s\S]*?\.record-table tbody td\.record-table__action\s*\{[^}]*display:\s*flex;[^}]*gap:\s*8px;[^}]*padding:\s*8px 12px;/);
    expect(shared).toMatch(/\.record-table tbody td\.record-table__action:empty\s*\{\s*display:\s*none;\s*\}/);
  });

  it('the shared wide-text floor leaves the two-button action run on screen (SIL-816 UI-03)', () => {
    // Measured at the 1440 workboard (2026-11-13 drive): the action run
    // ("Ngày CV / số tiền" 150px + "Đã hoàn cược" 109px) hung past the
    // viewport edge while KHÁCH HÀNG + GHI CHÚ each carried the shared 18ch
    // human-text floor. The page sheet owns no table skin, so the fit budget
    // lives in the shared floor — a re-widening silently re-breaks the run.
    const shared = readFileSync(resolve(process.cwd(), 'src/styles/record-table.css'), 'utf8');
    expect(shared).toMatch(/\.record-table tbody td\.record-table__text\s*\{\s*min-width:\s*12ch;/);
  });

  it('SIL-1412 — the dense recipe owns the ≥768px gutters; the card face keeps its 6px squeeze', () => {
    // SIL-1412 (id 1812) supersession 2026-11-29: the SIL-832 8px/6px
    // squeeze was a width trade for the pre-dense board. At ≥768px the dense
    // recipe owns cell padding (6px 10px) and the page's equal-specificity
    // gutter rules are scoped away so they can never tie it; the th 8px rule
    // is retired outright (the thead is card-hidden below 768px). The <768px
    // card face keeps its 6px gutter rhythm unchanged.
    const shared = readFileSync(resolve(process.cwd(), 'src/styles/record-table.css'), 'utf8');
    expect(shared).toMatch(/\.record-table\.record-table--dense thead th\s*\{\s*padding:\s*6px 10px/);
    expect(shared).toMatch(/\.record-table\.record-table--dense tbody th,\s*\.record-table\.record-table--dense tbody td\s*\{\s*padding:\s*6px 10px/);
    // The page's ONLY gutter is the <768px card-face squeeze…
    expect(css).toMatch(
      /@media \(max-width: 767px\)\s*\{[^}]*\.deposit-tracker-page \.record-table tbody td\s*\{\s*padding-inline:\s*6px/,
    );
    expect(ruleList(decls).filter((rule) => /padding-inline/.test(rule.body)).map((rule) => rule.selector)).toEqual([
      '.deposit-tracker-page .record-table tbody td',
    ]);
    // …and no th squeeze survives anywhere.
    expect(decls).not.toMatch(/thead th[^{]*\{[^}]*padding/);
    expect(decls).not.toMatch(/padding-inline:\s*8px/);
  });

  it('loading and empty are the shared primitives, never bespoke rows', () => {
    expect(tsx).toContain('<SkeletonTable');
    expect(tsx).toContain('<EmptyState');
    expect(tsx).toContain('context="wallet"');
    expect(tsx).not.toMatch(/Đang tải theo dõi hoàn cược/);
    expect(decls).not.toMatch(/loading|empty/i);
  });

  it('status renders through the shared StatusText — no page-local pill class', () => {
    expect(tsx).toContain("<StatusText variant={row.status === 'DA_HOAN_CUOC' ? 'success' : 'warning'}>");
    expect(decls).not.toMatch(/deposit-status/);
    expect(css.includes('999px')).toBe(false);
    // §1 bans a rounded background fill in a data cell; the shared primitive
    // keeps text + one dot, so the page owns no radius for a status at all.
    expect(decls).not.toMatch(/border-radius[^;]*status/);
  });

  it('SIL-1412 — the Trạng thái pill runs ONE line; the 78px two-line floor is retired', () => {
    // SIL-1412 (id 1812) supersession 2026-11-29: the SIL-1172 word-wrap
    // relaxation (white-space: normal !important) and the SIL-1298 78px
    // floor that held the label at TWO lines are superseded — the pill is
    // whitespace-nowrap (audit fix) and the short STATUS_LABELS read on one
    // line at every canvas, so neither the relaxation nor the floor is
    // needed. The ≥768px cell law pins the one line explicitly.
    expect(decls).not.toMatch(/min-width:\s*78px/);
    expect(decls).not.toMatch(/white-space:\s*normal\s*!important/);
    expect(decls).not.toMatch(/Trạng thái'\]\s*>/);
    expect(css).toMatch(
      /@media \(min-width: 768px\)[\s\S]*?td\[data-label='Trạng thái'\]\s*\{[^}]*white-space:\s*nowrap/,
    );
    expect(tsx).toContain("CHUA_HOAN_CUOC: 'Chưa hoàn'");
  });

  it('CR12-01 (SIL-1462) — Thao tác pins right on BOTH th and td through the class, ≥768px only', () => {
    // The 1366×768 / 1440×900 acceptance: the two action triggers survive by
    // DOCKING, not by truncation. The DebitMergeGrid [data-sticky] idiom
    // mirrored for a right dock: opaque background, explicit z, and the
    // device-pixel seam plug (outer 1px + inset 1px in the separator color).
    const stickyTd = ruleFor('\\.deposit-tracker-page \\.record-table td\\.deposit-col--action');
    expect(stickyTd).toMatch(/position:\s*sticky/);
    expect(stickyTd).toMatch(/right:\s*0/);
    expect(stickyTd).toMatch(/z-index:\s*1/);
    expect(stickyTd).toMatch(/background:\s*var\(--surface\)/);
    expect(stickyTd).toMatch(/box-shadow:\s*1px 0 0 0 var\(--border-1\), inset 1px 0 0 var\(--border-1\)/);
    const stickyTh = ruleFor('\\.deposit-tracker-page \\.record-table th\\.deposit-col--action');
    expect(stickyTh).toMatch(/position:\s*sticky/);
    expect(stickyTh).toMatch(/right:\s*0/);
    // At the thead law (shared thead th z-index 3); top is never re-declared
    // — the shared sticky-top value must survive.
    expect(stickyTh).toMatch(/z-index:\s*3/);
    expect(stickyTh).toMatch(/background:\s*var\(--surface-2\)/);
    expect(stickyTh).not.toMatch(/top:/);
    // The whole law lives inside the ≥768px gate — the <768px card face
    // (and record-table.css's :empty action rule there) stays untouched.
    expect(css).toMatch(/@media \(min-width: 768px\)[\s\S]*?td\.deposit-col--action\s*\{[^}]*position:\s*sticky/);
    expect(css).toMatch(/@media \(min-width: 768px\)[\s\S]*?th\.deposit-col--action\s*\{[^}]*position:\s*sticky/);
    // No positional selector may carry the pin — the class is the hook.
    expect(decls).not.toMatch(/(?:th|td):last-child/);
  });

  it('SIL-1456 retest — BODY free text wraps; the cut law stays retired; the dock stays icon-only', () => {
    // The 2nd REAL FAIL (build ed2d0a1f, owner 1440×900): the table measured
    // 1368px inside the 1144px wrapper. Measured anatomy: the 22ch ellipsis
    // cap computes 180px/cell in the Inter Digits grid (not the budgeted
    // ~150px) on Khách hàng + Hãng tàu + Ghi chú, and the Thao tác dock ran
    // 172px because the refund trigger kept its ~110px text run. Fix: BODY
    // free text WRAPS (ticket law: wrap wins on BODY lines; PM rule §4.4.3
    // the cell height grows) and the dock goes icon-only with preserved
    // names. No column is hidden, no data text is cut.
    expect(decls).not.toMatch(/deposit-col--cut/);
    expect(tsx).not.toContain('deposit-col--cut');
    // The word-boundary wrap law for the two label columns (SIL-819) stays:
    // min-content is the longest word, never a shattered mid-word break.
    expect(css).toMatch(/\.deposit-tracker-page \.record-table td\[data-label='Phân loại'\],\s*\.deposit-tracker-page \.record-table td\[data-label='Hãng tàu'\]\s*\{\s*overflow-wrap:\s*normal;\s*word-break:\s*keep-all;/);
    // Khách hàng keeps the FULL legal name in the td title (short name rides
    // the cell text from the backend 2-hop join); Ghi chú renders bare —
    // both wrap at word boundaries under the shared floors.
    expect(tsx).toContain('<td data-label="Khách hàng" className="record-table__text" title={row.customerName}>');
    expect(tsx).toContain('<td data-label="Ghi chú" className="record-table__text">');
    expect(tsx).toContain('<td data-label="Hãng tàu">');
    // The recovery annotation keeps its hover title and WRAPS — never cut.
    expect(tsx).toContain('title={depositRecoveryLabel(row)}');
    const recovery = ruleFor('\\.deposit-col--recovery');
    expect(recovery).toMatch(/white-space:\s*normal/);
    expect(recovery).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(tsx).not.toContain('deposit-col--recovery deposit-col--cut');
    expect(css).not.toMatch(/\.deposit-col--recovery\.deposit-col--cut/);
    expect(css).not.toMatch(/\.deposit-col--recovery::before/);
    // The Bill is an atomic business reference: nowrap-whole, never cut.
    const bill = ruleFor('\\.deposit-tracker-page \\.record-table \\.record-table__reference');
    expect(bill).toMatch(/white-space:\s*nowrap/);
    expect(bill).toMatch(/max-inline-size:\s*none/);
    expect(bill).not.toMatch(/text-overflow/);
  });

  it('overdue alert line renders danger ink and the dismiss control clears the §5 hit-area law', () => {
    expect(ruleFor('\\.deposit-tracker-warnings__item--danger')).toMatch(/color:\s*var\(--danger-text/);
    expect(ruleFor('\\.deposit-tracker-warnings__dismiss')).toMatch(/min-width:\s*24px/);
    expect(ruleFor('\\.deposit-tracker-warnings__dismiss')).toMatch(/min-height:\s*24px/);
    expect(css).toMatch(/pointer:\s*coarse/);
  });

  it('the verbatim alert line renders plain text — no decorative icons (§1)', () => {
    // ticket 18/11 Task 3.4 supersedes the §1 alert lead literal
    // ("Kiểm tra check cược số lượng" → "Cảnh báo quá hạn nộp công văn hoàn
    // cược"); the §1 law itself stands — plain text + <strong>, no icon.
    expect(tsx).toMatch(/Cảnh báo quá hạn nộp công văn hoàn cược: <strong>/);
    expect(tsx).not.toMatch(/deposit-tracker-warnings__item"><CalendarClock/);
  });

  it('the summary strip is the shared SummaryRail, not a hand-rolled KPI tile', () => {
    expect(tsx).toContain('<SummaryRail');
    expect(tsx).toContain('ariaLabel="Tổng tiền cược"');
    expect(tsx).toContain("label: 'Tổng tiền cược (theo bộ lọc)'");
    expect(decls).not.toMatch(/deposit-tracker-totals/);
  });
});

// Card 20260927_152 (operator 2026-09-27: "try to keep filter section max 2
// rows only", "the width of control should relative to value it holds"): the
// page no longer owns the filter strip. `FilterBar` owns the layout and the
// shared sheet owns every control's width, so this sheet may declare NOTHING
// about a filter control. The row-packing pins that described the deleted
// `.deposit-tracker-filters` rules (content-sizing, the 168/149px date floors,
// the 240–280px select slot, the ≤900 full-width band) are replaced by the
// contract they were hiding — never re-pinned onto a rule that no longer
// exists.
const FILTER_SURFACE = /\.list-filter-bar|\.filter-bar|\.date-range-fields|\.ds-uui-select|\.filter-dropdown|\[data-input-wrapper\]|\[data-uui-control\]/;
const FILTER_LAYOUT_OR_WIDTH = /(?:^|;)\s*(?:display|flex|flex-wrap|flex-grow|grid|grid-template-columns|grid-column|align-items|justify-content|gap|width|min-width|max-width)\s*:/;

/** Every rule in the sheet whose selector names a filter surface. */
const filterRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(([, selector, declarations]) => ({ selector: selector.trim(), declarations }))
  .filter((rule) => FILTER_SURFACE.test(rule.selector));

describe('deposit tracker filter strip (card 20260927_152)', () => {
  it('the page sheet declares no filter layout and no control width', () => {
    const offenders = filterRules
      .filter((rule) => FILTER_LAYOUT_OR_WIDTH.test(rule.declarations))
      .map((rule) => rule.selector);
    expect(offenders).toEqual([]);
  });

  it('no page-owned filter markup or grid survives', () => {
    expect(css).not.toMatch(/deposit-tracker-filters/);
    expect(css).not.toMatch(/grid-template-columns|grid-column\s*:/);
    expect(tsx).not.toContain('className="filter-bar');
    expect(tsx).not.toContain('deposit-tracker-filters__pair');
  });

  it('renders the shared strip — date pair, the status criterion, the two actions', () => {
    expect(tsx).toContain('<FilterBar');
    expect(tsx).toContain('<DateRangeFields');
    expect(tsx).toContain('<FilterDropdown');
    // Behaviour preserved: the page's own two actions stay reachable and the
    // status criterion keeps its accessible name.
    expect(tsx).toContain('>Lọc</Btn>');
    expect(tsx).toContain('>Thêm cược</Btn>');
    expect(tsx).toContain('ariaLabel="Trạng thái hoàn cược"');
  });

  it('the filter surface stays flat — no shadow, gradient or 3D (§3)', () => {
    // CR12-01 (SIL-1462) exception: the sheet's ONLY box-shadow is the sticky
    // action dock's 1px seam plug (the DebitMergeGrid [data-sticky] idiom) —
    // no depth cue may touch the filter strip or any other surface.
    expect(css).not.toMatch(/gradient|perspective|rotate3d/);
    expect(decls.match(/box-shadow/g)?.length).toBe(2);
    expect(decls).toMatch(/td\.deposit-col--action\s*\{[^}]*box-shadow/);
    expect(decls).toMatch(/th\.deposit-col--action\s*\{[^}]*box-shadow/);
  });
});
