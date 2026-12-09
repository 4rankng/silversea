import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/pages/clerk/ClerkShipmentCreatePage.css'), 'utf8');
const spreadsheetCellCss = readFileSync(
  resolve(process.cwd(), 'src/features/shipments/create/ShipmentContainerCell.css'),
  'utf8',
);
// Every assertion below reads the page stylesheet, never the TSX source: the
// sheet is where the layout contract lives, and a markup pin stays green
// through a rendered regression. The DOM side of these promises is covered by
// ClerkShipmentCreatePage.test.tsx and ShipmentCreateWorkspace.*.test.tsx.
const CONTAINER_COLUMNS = [
  'index',
  'contgroup',
  // SIL-701: the per-cont SỐ TỜ KHAI column lands right after the SỐ
  // CONTAINER group (the drawer's locked sheet order, SIL-508/552 family).
  'declaration',
  'route',
  'pickup-port',
  'dropoff-port',
  'factory',
  'appointment',
  'actions',
] as const;

describe('shipment create responsive layout', () => {
  it('shows mobile record controls directly and keeps inline catalog actions beside selectors', () => {
    const recordRules = css.slice(css.indexOf('/* Stacked records'));
    expect(recordRules).toContain('@container (max-width: 620px)');
    // Case 2026-10-11-R14-01 (FB-006 round 14): stacked records stay forms for
    // text/number cells — but picker cells must keep the picked value + detail
    // affordance at EVERY width (owner re-report after the round-13 carve-out),
    // revealing their editor only while the menu is open.
    expect(recordRules).toMatch(/\.csc-container-cell:not\(\.csc-container-cell--picker\) \.csc-container-cell__display\s*\{[^}]*display:\s*none;/);
    expect(recordRules).toMatch(/\.csc-container-cell:not\(\.csc-container-cell--picker\) \.csc-container-cell__editor > \*\s*\{[^}]*opacity:\s*1;/);
    expect(recordRules).toMatch(/\.csc-container-cell \.csc-route-picker\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) auto;/);
    expect(recordRules).toMatch(/\.csc-container-cell \.csc-route-picker__add\s*\{[^}]*min-height:\s*var\(--control-max-h\);/);
  });

  it('gives every form control a persistent visible boundary and focus state', () => {
    // ONE boundary surface shared by every adapter family: the wrapper's
    // presentation layer, the nested input wrapper and the grouped surfaces.
    expect(css).toMatch(/\.csc-control-boundary \[data-input-wrapper='true'\]/);
    expect(css).toMatch(/\.csc-control-boundary \[role='group'\]/);
    expect(css).toMatch(/\.csc-control-boundary > \[role='presentation'\][\s\S]*?border:\s*1px solid/);
    expect(css).toMatch(/\.csc-control-boundary > \[role='presentation'\][\s\S]*?background:\s*var\(--surface/);
    expect(css).toMatch(/\.csc-control-boundary:focus-within > \[role='presentation'\][\s\S]*?border-color:\s*var\(--accent/);
    expect(css).toMatch(/\.csc-control-boundary:focus-within > \[role='presentation'\][\s\S]*?box-shadow:\s*0 0 0 3px/);
    expect(css).toMatch(/\.csc-control-boundary :where\(input, select, textarea\):focus-visible\s*\{[^}]*outline:\s*none;[^}]*outline-offset:\s*0;/);
    // Single visible boundary per control: a retired blanket rule painted a
    // second border+padding onto the nested transparent inputs (box-in-box);
    // it must stay retired.
    expect(css).not.toMatch(/\.csc-form :where\(input, select, textarea\)/);
    // Field-label parity across families (combobox + text/date join the
    // select's shared compact label role).
    expect(css).toMatch(/\.csc-searchable-field label,\s*\n\s*\.csc-uui-field label\s*\{[^}]*font-size:\s*var\(--text-label-size\);/);
  });

  it('fills the desktop workspace while keeping short-value columns compact', () => {
    // The sheet declares a width for each of the nine columns the desktop
    // workspace lays out (SIL-508: number + type + weight merged into the
    // single SỐ CONTAINER group column; SIL-701: + the SỐ TỜ KHAI column).
    for (const column of CONTAINER_COLUMNS) {
      expect(css).toMatch(new RegExp(`\\.csc-container-col__${column}[\\s,][^{]*\\{[^}]*width:`));
    }
    expect(css).toMatch(/\.csc-container-editor\s*\{[^}]*container-type:\s*inline-size;[^}]*width:\s*100%;[^}]*min-width:\s*0;/);
    expect(css).toMatch(/\.csc-container-table-scroll\s*\{[^}]*width:\s*100%;/);
    // Horizontal-only scroll box: `overflow-x: auto` alone forces
    // `overflow-y: auto` and the horizontal scrollbar's height makes the table
    // overflow vertically — the page painted TWO scrollbars over one table.
    expect(css).toMatch(/\.csc-container-table-scroll\s*\{[^}]*overflow-x:\s*auto;[^}]*overflow-y:\s*hidden;/);
    // Floor = the sum of the fixed tracks + the three reading tracks at
    // their 96px header floors (SIL-533 measured 844 for the 8-column sheet;
    // SIL-701's declaration track adds its 120px; SIL-989's port floors add
    // 3×18px over the old auto squeeze → 1018).
    expect(css).toMatch(/\.csc-container-table\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*1018px;[^}]*table-layout:\s*fixed;/);
    expect(css).toMatch(/\.csc-container-col__route\s*\{[^}]*width:\s*180px;/);
    expect(css).toMatch(/\.csc-container-col__index\s*\{[^}]*width:\s*40px;/);
    // SIL-508: the merged group column hugs the SỐ line's floor — the 11-char
    // container number at the house data font, the same 128px the old number
    // column carried. The LOẠI picker and TRỌNG LƯỢNG lines are narrower and
    // stack inside it; the dead type (124px) and weight (140px) tracks are
    // gone and their width flows to the auto columns.
    expect(Number(/\.csc-container-col__contgroup\s*\{[^}]*width:\s*(\d+)px;/.exec(css)?.[1] ?? 0)).toBeGreaterThanOrEqual(128);
    expect(css).not.toMatch(/\.csc-container-col__(?:type|weight|number)\s*\{/);
    expect(css).toMatch(/\.csc-container-col__actions\s*\{[^}]*width:\s*44px;/);
    // SIL-989: the reading tracks stay auto (wide canvases still grow them)
    // but carry a 96px floor — the FB-063 one-line header law measured
    // 'CẢNG NÂNG' at 84px incl the 12px gutter, and the old pure-auto tracks
    // squeezed to ~78px and clipped it to 'CẢNG NÂN(' at the 768px tablet.
    expect(css).toMatch(/\.csc-container-col__pickup-port,\s*\.csc-container-col__dropoff-port,\s*\.csc-container-col__factory\s*\{[^}]*width:\s*auto;\s*min-width:\s*96px;/);
    // The appointment column is deliberately NOT auto: the SplitDateTimeField
    // it holds carries min-width:max-content segment groups, and an auto track
    // sheared the date half of the control out of the cell (only "HH :" stayed
    // visible). SIL-512 (owner 26/10): the declared width hugs the LIVE pair
    // floor (~150px at the house control font, measured in
    // qa/2026-10-26_sil512-fill/) + 6px slack — 156px — instead of the old
    // 200px reserve whose ~50px dead strip read as an empty column beside the
    // row actions. Must clear the floor, must not reserve dead width.
    const appointmentWidth = Number(/\.csc-container-col__appointment\s*\{[^}]*width:\s*(\d+)px;/.exec(css)?.[1] ?? 0);
    expect(appointmentWidth).toBeGreaterThanOrEqual(152);
    expect(appointmentWidth).toBeLessThanOrEqual(170);
    expect(css).not.toMatch(/\.csc-container-col__appointment[,\s][^{]*\{[^}]*width:\s*auto;/);
    // SIL-701: the SỐ TỜ KHAI track hugs the §10.2.3 UX note ("cột Số tờ
    // khai vừa 11 ký tự") — 120px clears ~11 data characters beside the 6px
    // cell padding and the input's chrome. Must clear the "Số tờ khai"
    // header floor (one line per FB-063), must not reserve dead width.
    const declarationWidth = Number(/\.csc-container-col__declaration\s*\{[^}]*width:\s*(\d+)px;/.exec(css)?.[1] ?? 0);
    expect(declarationWidth).toBeGreaterThanOrEqual(104);
    expect(declarationWidth).toBeLessThanOrEqual(140);
    expect(css).not.toMatch(/\.csc-container-col__declaration[,\s][^{]*\{[^}]*width:\s*auto;/);
    expect(css).not.toMatch(/\.csc-container-table thead th:nth-child\([^)]*\)\s*\{[^}]*width:\s*\d+%;/);
    expect(css).toMatch(/\.csc-container-table td:not\(\.csc-container-row__actions\)\s*>\s*\*\s*\{[^}]*min-width:\s*0;/);
    expect(css).toMatch(/\.csc-container-table select\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*0;[^}]*max-width:\s*100%;/);
  });

  it('keeps the quantity-plus-add control touch-safe and contained on mobile', () => {
    expect(css).toMatch(/\.csc-container-actions\s*\{[^}]*justify-content:\s*flex-end;/);
    expect(css).toMatch(/@media\s*\(max-width:\s*640px\)[\s\S]*?\.csc-container-add-control\s*\{[^}]*grid-template-columns:\s*72px minmax\(0,\s*1fr\);/);
    expect(css).toMatch(/@media\s*\(max-width:\s*640px\)[\s\S]*?\.csc-container-add-control input[^}]*min-height:\s*var\(--control-touch-h\);/);
  });

  it('uses shared headers on desktop and deliberate record layouts below the wide canvas', () => {
    // Desktop keeps a styled shared header row; below the wide canvas the
    // header row and its colgroup step aside for the record layout.
    // FB-063 (card 181026021137, regression 201026101500): every header label
    // stays on ONE line — the sheet's own nowrap law, not a per-label carve.
    // The measured single-line widths ("Loại container" 122px, "Trọng lượng
    // (kg)" 141px incl. padding) sit under their column widths above.
    expect(css).toMatch(/\.csc-container-table thead th\s*\{[^}]*white-space:\s*nowrap;[^}]*overflow-wrap:\s*normal;[^}]*word-break:\s*normal;/);
    expect(css).not.toMatch(/\.csc-container-table thead th\s*\{[^}]*white-space:\s*normal;/);
    // SIL-508: the merged group column hugs the SỐ line floor (128px); the
    // standalone LOẠI/weight header-width pins died with the merge.
    expect(Number(/\.csc-container-col__contgroup\s*\{[^}]*width:\s*(\d+)px;/.exec(css)?.[1] ?? 0)).toBeGreaterThanOrEqual(128);
    expect(css).toMatch(/\.csc-container-table thead th\s*\{[^}]*background:\s*var\(--surface-2\);[^}]*font-weight:\s*700;/);
    expect(css).toMatch(/@container\s*\(max-width:\s*620px\)[\s\S]*?\.csc-container-table thead,\s*\.csc-container-table colgroup\s*\{[^}]*display:\s*none;/);
    expect(css).toMatch(/@container\s*\(max-width:\s*620px\)[\s\S]*?\.csc-container-row\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);
    // Mobile UX consult 16/10 supersedes the 11/10 single-column phone tier:
    // the stacked record stays a grouped 2-column form at EVERY phone width —
    // labelled divider bands open the sub-sections, and only the appointment
    // pair gives its right half back below the segment min-content width
    // (see the cluster-geometry pin below). Phones keep the grouped grid.
    expect(css).toMatch(/@container\s*\(max-width:\s*620px\)[\s\S]*?\.csc-container-row__group\s*\{[^}]*text-transform:\s*uppercase;/);
    expect(css).toMatch(
      /@media\s*\(max-width:\s*640px\)[\s\S]*?\.csc-container-row\s*\{[^}]*padding:\s*8px 8px 10px;/,
    );
  });

  it('keeps the active editor visible while a cell popover owns focus', () => {
    // The reveal trigger is the combobox menu itself ([role='combobox'][aria-expanded]),
    // so a detail-popover button carrying its own aria-expanded never swaps the cell.
    expect(spreadsheetCellCss).toMatch(/\.csc-container-cell:has\(\[role='combobox'\]\[aria-expanded='true'\]\) \.csc-container-cell__display\s*\{[^}]*opacity:\s*0;/);
    expect(spreadsheetCellCss).toMatch(/\.csc-container-cell:has\(\[role='combobox'\]\[aria-expanded='true'\]\) \.csc-container-cell__editor > \*\s*\{[^}]*opacity:\s*1;/);
  });

  it('renders the cargo option set as the app segmented control, not pill-shaped blocks', () => {
    // Card 20260922_31: the grouped option set wears the app's normal
    // connected segmented treatment — one shared border around the group,
    // compact segments, no per-option box.
    expect(css).toMatch(/\.csc-mode > div\s*\{[^}]*display:\s*inline-flex;[^}]*overflow:\s*hidden;[^}]*border:\s*1px solid var\(--line-2\);[^}]*border-radius:\s*8px;/);
    // SIL-616 (id 720, owner 31/10, re-land per the control-density house
    // law): the option carries NO height in the page stylesheet — the
    // segmented shell is the control boundary, its height is owned by the
    // shared control-geometry base law via the boundary hooks on the shell
    // (pinned against the workspace source in the band test). The page rule
    // keeps only the option's paint.
    expect(css).toMatch(/\.csc-mode__option\s*\{[^}]*border:\s*0;[^}]*border-radius:\s*0;/);
    expect(css).not.toMatch(/\.csc-mode__option\s*\{[^}]*min-height:/);
    expect(css).not.toMatch(/\.csc-mode__option, [^{]*\{ min-height:/);
    // The old faux-radio dot and the 8px option boxes are gone for good.
    expect(css).not.toMatch(/\.csc-mode__option::before/);
    expect(css).not.toMatch(/\.csc-mode > div\s*\{[^}]*grid-template-columns:\s*repeat\(2/);
    expect(css).not.toMatch(/\.csc-mode\s+span(?:\s*\{|::before)/);
  });

  it('uses the app ink-fill selected segment for cargo mode', () => {
    expect(css).toMatch(/\.csc-mode__option\s*\{[^}]*background:\s*transparent;[^}]*color:\s*var\(--fg-2\);/);
    expect(css).toMatch(/\.csc-mode input:checked \+ span\s*\{[^}]*background:\s*var\(--ink\);[^}]*color:\s*var\(--surface\);/);
    expect(css).not.toMatch(/\.csc-mode input:checked \+ span\s*\{[^}]*(?:accent-soft|brand-subtle)/);
  });

  it('uses one desktop decision row for cargo type', () => {
    // The three data flags moved into the identity `Tuỳ chọn` band (owner mock
    // 11/10), so the cargo row carries the Loại hàng decision set alone.
    expect(css).toMatch(/\.csc-cargo-choice-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);[^}]*align-items:\s*end;/);
    // ONE data-flag treatment: all three flags share ONE chip class — the
    // owner mock 11/10 supersedes the 20260922_31 plain box (bordered chip,
    // brand-soft fill when checked). Still no per-flag variants.
    expect(css).toMatch(/\.csc-flag-checkbox\s*\{[^}]*min-height:\s*30px;[^}]*border:\s*1px solid var\(--line-2\);[^}]*border-radius:\s*10px;[^}]*background:\s*var\(--surface\);/); // SIL-534: 34→30 desktop; the ≤640 band floors the chip at touch.
    expect(css).toMatch(/\.csc-flag-checkbox:has\(input:checked\)\s*\{[^}]*border-color:\s*var\(--accent-2\);[^}]*background:\s*var\(--accent-soft\);/);
    expect(css).not.toContain('.csc-combined-toggle');
    expect(css).not.toContain('.csc-adhoc-toggle');
    // ONE plain flag treatment: the sheet never styles hint text inside it.
    expect(css).not.toMatch(/\.csc-flag-checkbox small/);
  });

  it('equalises the 2 identity columns (50/50) and reflows cleanly by viewport (SIL-641)', () => {
    expect(css).toMatch(/\.csc-identity-grid\s*\{[^}]*grid-template-columns:\s*repeat\(12,\s*minmax\(0,\s*1fr\)\);/);
    // SIL-788 (10/11, KB Ch3 §3.2.1 — the 24/10 band map re-asserted,
    // supersedes SIL-710's one-day document-group interleave): EVERY identity
    // field spans 6, so the grid stays 50/50 while the bands reorder to
    // Khách hàng 6 · Hình thức XNK 6 / Số Bill 6 · Hãng tàu 6 (hàng lẻ:
    // Số Bill 6 · Tờ khai 6, Hãng tàu dòng dưới).
    expect(css).toMatch(/\.csc-identity-grid__customer\s*\{[^}]*grid-column:\s*span 6;/);
    expect(css).toMatch(/\.csc-identity-grid__trade-direction\s*\{[^}]*grid-column:\s*span 6;/);
    expect(css).toMatch(/\.csc-identity-grid__booking\s*\{[^}]*grid-column:\s*span 6;/);
    expect(css).toMatch(/\.csc-identity-grid__declaration\s*\{[^}]*grid-column:\s*span 6;/);
    // SIL-641 (id 745): customer column does NOT expand to 1 / -1 at <=820px;
    // both columns remain equal 50/50 (repeat(2, minmax(0, 1fr)) with auto spans).
    expect(css).not.toMatch(/@media\s*\(max-width:\s*820px\)[\s\S]*?\.csc-identity-grid__customer[^{]*\{[^}]*grid-column:\s*1 \/ -1;/);
    expect(css).toMatch(/@media\s*\(max-width:\s*820px\)[\s\S]*?\.csc-identity-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);
    expect(css).toMatch(/@media\s*\(max-width:\s*820px\)[\s\S]*?\.csc-identity-grid\s*>\s*\*\s*\{[^}]*grid-column:\s*auto;/);
    expect(css).toMatch(/@media\s*\(max-width:\s*820px\)[\s\S]*?\.csc-identity-grid__flags--solo\s*\{[^}]*grid-column:\s*1 \/ -1;/);
    expect(css).toMatch(/@media\s*\(max-width:\s*640px\)[\s\S]*?\.csc-identity-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  });

  it('lets customer names use the trigger width and wrap inside a wider menu', () => {
    // Token-agnostic on purpose: assert the CONTRACT (a wide-enough menu on a
    // surface), not the literal fallback value. The stylesheet was cleaned to
    // `var(--surface)` — the token always resolves — and pinning `#fff` broke
    // a correct rule (card 20260928_153).
    expect(css).toMatch(/\.csc-customer-popover\s*\{[^}]*min-width:\s*min\(32rem,\s*calc\(100vw - 32px\)\);[^}]*background:\s*var\(--surface/);
    expect(css).toMatch(/\.csc-customer-popover \.csc-customer-option \[slot='label'\]\s*\{[^}]*white-space:\s*normal;/);
  });

  it('separates form sections from the application canvas without decorative elevation', () => {
    expect(css).toMatch(/\.app-main:has\(\.csc-page\)\s*\{[^}]*background:\s*var\(--surface-3\);/);
    expect(css).toMatch(/\.csc-form\s*\{[^}]*gap:\s*8px;/); // SIL-534: 10→8.
    expect(css).toMatch(/\.csc-section\s*\{[^}]*border:\s*0\s*!important;[^}]*background:\s*var\(--surface\)\s*!important;/);
    expect(css).toMatch(/\.csc-section__heading\s*\{[^}]*margin:\s*-12px -14px 0;[^}]*background:\s*var\(--surface-2\);/); // SIL-534: -14→-12 (band hugs the 12px card padding).
    expect(css).toMatch(/@media\s*\(max-width:\s*640px\)[\s\S]*?\.csc-section__heading\s*\{[^}]*margin:\s*-8px -8px 0;/);
    expect(css).not.toMatch(/\.csc-section\s*\{[^}]*box-shadow:/);
  });

  it('renders section titles without sequential number badges', () => {
    // The sheet styles no badge span inside a section heading; the rendered
    // heading names (no leading number) are pinned in
    // ClerkShipmentCreatePage.test.tsx.
    expect(css).not.toContain('.csc-section__heading > span');
  });

  it('uses compact desktop density while retaining mobile touch targets', () => {
    // Compact desktop density is the sheet's shared compact tokens, not a
    // per-control override; the adapters' own compact default is pinned by
    // uui-fields.test.tsx through `data-control-size`.
    expect(css).toMatch(/\.csc-utility-button\s*\{[^}]*min-height:\s*var\(--control-compact-h,\s*34px\);/);
    expect(css).toMatch(/\.csc-mode legend\s*\{[^}]*font-size:\s*var\(--control-compact-font-size\);[^}]*line-height:\s*var\(--control-compact-line-height\);/);
    expect(css).toMatch(/\.csc-mode__option\s*\{[^}]*font-size:\s*var\(--control-compact-font-size\);[^}]*line-height:\s*var\(--control-compact-line-height\);/);
    expect(css).toMatch(/\.csc-flag-checkbox\s*\{[^}]*font-size:\s*var\(--control-compact-font-size\);[^}]*line-height:\s*var\(--control-compact-line-height\);/);
    expect(css).toMatch(/@media\s*\(max-width:\s*640px\)[\s\S]*?\.csc-mode legend,\s*\.csc-mode__option,\s*\.csc-flag-checkbox\s*\{[^}]*font-size:\s*var\(--control-compact-touch-font-size\);[^}]*line-height:\s*var\(--control-compact-touch-line-height\);/);
    expect(css).toMatch(/\.app-main:has\(\.csc-page\) \.app-body\s*\{[^}]*--app-body-pad-x:\s*8px;/);
    expect(css).toMatch(/\.app-main:not\(\.driver-mode\) \.app-body > \.csc-page\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*none;[^}]*margin-inline:\s*0;/);
    // SIL-510 laid the worksheet under the fixed bar; SIL-619 (id 723,
    // owner 31/10) makes the page clear the bar's measured height (+12px
    // gap) at EVERY width — the old ≤1279 gate left the ≥1280 band with a
    // 4px tail and the Ghi chú section trapped under the bar at scroll end.
    expect(css).toMatch(/\.csc-page\s*\{[^}]*width:\s*100%;[^}]*margin:\s*0;[^}]*padding:\s*8px 0;/); // SIL-534: 12→8.
    expect(css).toMatch(/@media \(max-width:\s*640px\)[\s\S]*?\.csc-page\s*\{[^}]*padding:\s*12px 0;/);
    expect(css).toMatch(/\.csc-page\s*\{ padding-bottom: calc\(var\(--csc-action-bar-height, 60px\) \+ 12px\); \}/);
    expect(css).toMatch(/\.csc-workspace\s*\{[^}]*gap:\s*8px;/); // SIL-534: 10→8.
    expect(css).toMatch(/@media\s*\(max-width:\s*640px\)[\s\S]*?\.csc-section\s*\{[^}]*padding:\s*8px\s*!important;[^}]*gap:\s*10px\s*!important;/);
    expect(css).toMatch(/@media\s*\(max-width:\s*640px\)[\s\S]*?\.csc-section__heading\s*\{[^}]*padding:\s*10px 8px;/);
    expect(css).not.toMatch(/\.csc-control-boundary \[data-label='true'\]\s*\{[^}]*font-size:/);
    const boundaryBlock = css.match(/\.csc-control-boundary textarea\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(boundaryBlock).not.toContain('min-height:');
  });

  it('renders the add-container action as a compact grouped button', () => {
    expect(css).toMatch(/\.csc-add-container\s*\{[^}]*display:\s*inline-flex;[^}]*width:\s*fit-content;[^}]*justify-self:\s*end;/);
    expect(css).toMatch(/\.csc-add-container\s+svg\s*\{[^}]*flex:\s*0 0 auto;/);
    expect(css).toMatch(/@media\s*\(max-width:\s*640px\)[\s\S]*?\.csc-add-container\s*\{[^}]*width:\s*100%;[^}]*justify-self:\s*stretch;/);
    expect(css).toMatch(/\.csc-add-container\s*\{[^}]*background:\s*color-mix\(in srgb,\s*var\(--accent-soft\) 52%,\s*var\(--surface\)\);[^}]*color:\s*var\(--accent-2\);/);
  });

  it('moves the quick-create actions INSIDE their inputs as trailing actions (SIL-681)', () => {
    // Owner ruling 04/11 (kèm ảnh): the detached icon chip beside the input
    // read oversize — the action now lives INSIDE the input at its right
    // end, same height as the input. FB-114's click race stays dead: the
    // button is absolutely positioned with the token ladder's --z-dropdown
    // (above the kit's input z-10 and clear × z-20), its 40px hit box sits
    // inside the control's right edge, and the input's padding-right
    // reserves the zone so text never runs under it.
    expect(css).toMatch(/\.csc-field-with-trailing\s*\{[^}]*position:\s*relative;/);
    expect(css).toMatch(/\.csc-trailing-action\s*\{[^}]*position:\s*absolute;[^}]*z-index:\s*var\(--z-dropdown\);[^}]*width:\s*40px;[^}]*height:\s*var\(--control-compact-h\);/);
    // The height follows the input through the touch band (control-geometry
    // sm law): 44px floor at ≤768px or coarse pointers.
    expect(css).toMatch(/@media \(pointer: coarse\), \(max-width: 768px\)\s*\{\s*\.csc-trailing-action\s*\{[^}]*height:\s*var\(--control-touch-h\);/);
    // Text clearance: base trailing zone, wider with the clear × shifted left.
    expect(css).toMatch(/\.csc-field-with-trailing \.uui-combobox__input input\[role='combobox'\],\s*\n\.csc-field-with-trailing \.uui-combobox__input > span\[aria-hidden='true'\]\s*\{\s*padding-right: 44px;/);
    expect(css).toMatch(/\.csc-field-with-trailing \.uui-combobox:has\(button\[aria-label='Xoá'\]\)[\s\S]*?padding-right: 72px;/);
    expect(css).toMatch(/\.csc-field-with-trailing \.uui-combobox button\[aria-label='Xoá'\]\s*\{\s*right: 44px;/);
    // A press must register visually (FB-114: the click felt dead).
    expect(css).toMatch(/\.csc-trailing-action:not\(:disabled\):active\s*\{[^}]*background:\s*var\(--surface-3\);/);
    // The detached pattern (FB-114's flex sibling + 36px chip + placeholder
    // slots) is retired everywhere — clean cutover, no leftover rules.
    expect(css).not.toContain('csc-append-button');
    expect(css).not.toContain('csc-field-with-append');
    expect(css).not.toContain('csc-identity-grid__action-slot');
  });

  it('pairs the two recipient notes on one dense row', () => {
    expect(css).toMatch(/\.csc-notes-grid\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);
    expect(css).toMatch(/@media\s*\(max-width:\s*760px\)\s*\{\s*\.csc-notes-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  });

  it('gives the declaration entry the dense chip input (owner reference)', () => {
    // No single-row field shares a grid row with the 1-to-N declaration entry:
    // the carrier + flag band stays a partial-width pair (owner density pass
    // 11/10: carrier 6 columns, the `Tuỳ chọn` chips the other 6).
    expect(css).toMatch(/\.csc-identity-grid__shipping-line\s*\{[^}]*grid-column:\s*span 6;/);
    expect(css).toMatch(/\.csc-identity-grid__flags\s*\{[^}]*grid-column:\s*span 6;/);
    // SIL-673 (owner ruling 03/11): the SIL-660 lot-level Số tờ khai input
    // moved INTO the identity grid — a SINGLE span-6 text cell directly above
    // Số Bill/Booking, never a full-width re-span. The class name is legal
    // again; it must stay a half-column cell.
    expect(css).toMatch(/\.csc-identity-grid__declaration\s*\{[^}]*grid-column:\s*span 6;/);
    // One bordered field held the chips AND the entry — retired with the
    // strip itself (SIL-521): no declaration-strip CSS may survive.
    expect(css).not.toContain('.csc-declaration-strip');
    expect(css).not.toContain('.csc-declaration-chip');
    // The per-declaration row list is retired — no leftover class names.
    expect(css).not.toContain('.csc-declaration-ledger');
    expect(css).not.toContain('.csc-declaration-row');
    expect(css).not.toContain('.csc-declaration-list');
    expect(css).not.toContain('.csc-declaration-chips');
  });

  it('retires the stacked declaration fields and orphan add lines', () => {
    expect(css).not.toContain('.csc-customer-picker');
    expect(css).not.toContain('.csc-shipping-line-picker');
    expect(css).not.toContain('.csc-declaration-picker');
    expect(css).not.toContain('.csc-deposit-row');
  });

  it('keeps the route add action compact on desktop and full-width on mobile', () => {
    expect(css).toMatch(/\.csc-route-picker\s*\{[^}]*display:\s*grid;[^}]*gap:\s*6px;/); // SIL-534: 8→6.
    expect(css).toMatch(/\.csc-route-picker__add\s*\{[^}]*width:\s*fit-content;/);
    expect(css).toMatch(/@media\s*\(max-width:\s*640px\)[\s\S]*?\.csc-route-picker__add\s*\{[^}]*width:\s*100%;/);
    expect(css).toMatch(/@media\s*\(max-width:\s*640px\)[\s\S]*?\.csc-route-dialog__grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  });

  it('SIL-627: the "Cần bổ sung" summary banner is retired with its CSS', () => {
    // Owner 31/10: validation feedback is per-field; the summary panel (and
    // card 181026180300's compact-neutral restyle) never renders again — no
    // RULE for it stays in the sheet. Only the server submit error keeps a
    // surface.
    expect(css).not.toMatch(/\.csc-validation-summary[\s,{:]/);
    expect(css).not.toMatch(/\.csc-summary[\s,{:]/);
    expect(css).not.toContain('.csc-summary__');
    expect(css).toMatch(/\.csc-submit-error\s*\{[^}]*color:\s*var\(--danger\);/);
  });

  it('uses the full workspace width and keeps actions in the form flow', () => {
    expect(css).toMatch(/\.csc-workspace\s*\{[^}]*display:\s*grid;[^}]*gap:\s*8px;[^}]*min-width:\s*0;/); // SIL-534: 10→8.
    expect(css).not.toContain('grid-template-columns: minmax(0, 1fr) minmax(280px, 320px)');
    expect(css).not.toContain('.csc-readiness');
    // SIL-627: the summary aside is retired with the banner — no `.csc-summary`
    // wrapper stays in the stylesheet.
    expect(css).not.toContain('.csc-summary {');
    expect(css).not.toContain('position: sticky');
  });

  it('keeps the viewport-fixed footer bar and the KB §3.2.7 head cluster (SIL-510 + SIL-917)', () => {
    // Owner 26/10 (SIL-510): the ONE scroll-stable action bar is
    // viewport-fixed at the bottom — ONE row (nowrap), actions
    // right-aligned, pinned to the shell's main column via
    // --app-sidebar-offset, above content but below overlays. SIL-917 (KB
    // §3.2.7, audit 24/11) adds the page-head cluster twin on the topline
    // (flex, right-aligned via margin-left:auto; the topline's flex-wrap
    // drops it under the title + chip row on narrow screens).
    expect(css).toMatch(/\.csc-topline\s*\{[^}]*display:\s*flex;/);
    // SIL-509: the topline never sits flush on the section band below —
    // ≥12px separation in the base layout (the ≥1280 onescreen band pins
    // its own 12px in ClerkShipmentCreatePage.onescreen.css).
    expect(css).toMatch(/\.csc-topline\s*\{[^}]*margin:\s*0 0 12px;/);
    expect(css).toMatch(/\.csc-topline__actions\s*\{[^}]*display:\s*flex;/);
    expect(css).toMatch(/\.csc-topline__actions\s*\{[^}]*margin-left:\s*auto;/);
    expect(css).toMatch(/\.csc-form-actions\s*\{[^}]*position:\s*fixed;[^}]*bottom:\s*0;[^}]*left:\s*var\(--app-sidebar-offset/);
    expect(css).toMatch(/\.csc-form-actions\s*\{[^}]*flex-wrap:\s*nowrap;/);
    expect(css).toMatch(/\.csc-form-actions\s*\{[^}]*justify-content:\s*flex-end;/);
    expect(css).toMatch(/\.csc-form-actions\s*\{[^}]*z-index:\s*var\(--z-sticky\);/);
    expect(css).not.toContain('.csc-action-bar');
    expect(css).not.toContain('.csc-page__title');
    expect(css).not.toContain('.csc-summary__actions');
  });
});

describe('copy-icon STT placement rework (20260918_3)', () => {
  // SIL-485: the CUS ledger copy site retired with the editable ledger — only
  // the create form's own rules are pinned here now.
  const ruleBlock = (cssText: string, selector: string) => {
    const i = cssText.indexOf(selector);
    return cssText.slice(i, cssText.indexOf('}', i) + 1);
  };

  it('STT copy sits BESIDE the ordinal (SIL-513), never absolutely centered over it', () => {
    const block = ruleBlock(css, '.csc-container-row__copy {');
    // SIL-513 (owner 26/10): the icon is an inline neighbour of the STT
    // number — the old translate(-50%,-50%) center-swap (icon replacing the
    // ordinal on hover) is retired.
    expect(block).not.toMatch(/position:\s*absolute/);
    expect(block).not.toMatch(/transform:\s*translate\(-50%,\s*-50%\)/);
    expect(block).toMatch(/display:\s*inline-flex/);
    expect(block).toMatch(/border-radius:\s*8px/);
    const row = ruleBlock(css, '.csc-container-row__index-row {');
    expect(row).toMatch(/display:\s*inline-flex/);
  });

  // SIL-485: the CUS ledger copy site retired with the editable ledger — the
  // create form's row copy button is the contract's only remaining host.

  it('create container rows carry the compact in-row control height (30px)', () => {
    expect(css).toMatch(/@media \(min-width: 641px\)\s*\{\s*\.csc-container-row \.csc-icon-button \{\s*min-width: 30px;\s*min-height: 30px;/);
  });
});

describe('global hover reset — copy-icon exclusions (20260918_3 cut D)', () => {
  const baseCss = readFileSync(resolve(process.cwd(), 'src/styles/base.css'), 'utf8');

  it('the global hover reset exempts both copy-icon affordances', () => {
    const rule = baseCss.slice(baseCss.indexOf(":where(button, a, [role='button'])"));
    expect(rule).toContain(':not(.csc-container-row__copy)');
    expect(rule).toContain(':not(.shipment-container-ledger__copy)');
  });
});

/* ─── Card 051026230627 — the appointment cluster as a tap surface ─────────
 * The create-form "Ngày giờ đóng trả" cluster rendered as five tiny
 * spinbox-sized segments (hh 20px … yyyy 35px on a 175×30 cluster). The
 * expectation allows the spacious-cluster alternative to a picker redesign:
 * the cluster must carry touch-height segments, a readable font, full row
 * width on phones, and a table column wide enough to hold the larger pair
 * (the 176px floor above was measured for the 12px control font). */
describe('CUS "Ngày giờ đóng trả" cluster geometry (cards 051026230627 → 111026173000)', () => {
  it('gives the appointment segments touch height at the house field font', () => {
    // The base UUI geometry derives inner heights from --uui-control-h and the
    // segments' font from --text-control-compact-size; the fix overrides those
    // variables on the cluster's control boundaries (per-element height rules
    // lose to the base sheet's ID-level min-height resets). The 16px font that
    // landed with the card is reversed by the owner report 11/10 ("bloated,
    // oversize" against the 11-12px house scale): touch height STAYS, the font
    // reads the shared field token — never a hardcoded pixel size.
    expect(css).toMatch(
      /\.csc-container-cell--appointment [\s\S]{0,160}?--uui-control-h:\s*var\(--control-touch-h/,
    );
    expect(css).toMatch(
      /\.csc-container-cell--appointment [\s\S]{0,200}?--text-control-compact-size:\s*var\(--control-field-font-size\)/,
    );
    expect(css).not.toMatch(
      /\.csc-container-cell--appointment [\s\S]{0,200}?--text-control-compact-size:\s*\d+px/,
    );
  });

  it('claims full row width on phones so the cluster is never squeezed', () => {
    // Mobile UX consult 16/10: Ngày giờ đóng trả pairs with Trọng lượng in the
    // grouped 2-column record, but the SplitDateTimeField's segment groups
    // hold a ~150px min-content — the law (cards 051026230627 → 111026173000,
    // "never squeezed") now pins the fallback: below a 380px container the
    // appointment returns to full row width instead of shearing the date half.
    expect(css).toMatch(
      /@container\s*\(max-width:\s*380px\)[\s\S]*?\.csc-container-cell--appointment\s*\{[^}]*grid-column:\s*1 \/ -1;/,
    );
  });

  it('keeps the desktop column hugging the live pair floor (SIL-512 dead-strip fix)', () => {
    // SIL-512 (owner 26/10): the pair measures ~150px at the house control
    // font (qa/2026-10-26_sil512-fill/ live DOM), so the column declares
    // 156px = floor + 6px slack. The previous 200px reserve (itself once
    // "safe" at 171–176px claims) left a ~50px dead strip after the date
    // cluster that read as an empty column beside the row actions; the freed
    // width flows to the auto columns and the sheet fills the card. The
    // ≤380px @container full-row fallback above still guards the shear.
    expect(css).toMatch(/\.csc-container-col__appointment\s*\{\s*width:\s*156px/);
  });
});

/* ─── Copy affordance AX/actionability contract (card 101026163010) ────────
 * `visibility: hidden` takes the per-row copy button OUT of the accessibility
 * tree and out of Playwright/CDT actionability until the pointer happens to
 * hover the row — QA saw the button "sometimes in the AX tree" and clicks
 * that waited for visibility never landed (round 12 PASS / round 13 FAIL was
 * pointer-position luck, not copy logic). The reveal mechanism is therefore
 * `opacity: 0` at rest: still rendered, still in the AX tree, still
 * hit-testable, visually identical because a pointer that can reach the
 * button is already on the row, which reveals it. (SIL-485: the CUS ledger
 * copy site retired with the editable ledger; the create form is the host.) */
describe('copy affordance AX/actionability contract (card 101026163010)', () => {
  const blockOf = (text: string, selector: string) => {
    const i = text.indexOf(selector);
    expect(i, `selector missing: ${selector}`).toBeGreaterThan(-1);
    return text.slice(i, text.indexOf('}', i) + 1);
  };

  it('keeps the copy button in the accessibility tree at rest', () => {
    const createBlock = blockOf(css, '.csc-container-row__copy {');
    expect(createBlock).toMatch(/opacity:\s*0;/);
    expect(createBlock).not.toMatch(/visibility:\s*hidden/);
  });

  it('reveals on row hover and row focus-within', () => {
    expect(css).toMatch(
      /\.csc-container-row:hover \.csc-container-row__copy,[\s\S]*?\.csc-container-row:focus-within \.csc-container-row__copy \{[^}]*opacity:\s*1;/,
    );
  });

  it('reveals on keyboard focus and on coarse/narrow screens', () => {
    expect(css).toMatch(/\.csc-container-row__copy:focus-visible \{[^}]*opacity:\s*1;/);
    expect(css).toMatch(/\.csc-container-row__copy \{\s*opacity:\s*1;/);
  });
});

/* SIL-533 (owner 27/10): the cargo sheet is DATA-DENSE on desktop. The sparse
 * sheet measured 187.5px per container row with 55.8px label-over-field
 * towers in the SỐ CONTAINER group; these pins hold the three cures —
 * compact cell floors, compact in-sheet controls, and label-beside-value
 * group lines — without touching the phone record or the CUS ledger. */
describe('cargo sheet density (SIL-533)', () => {
  const dense = css.slice(css.indexOf('SIL-533 (owner 27/10) — DATA-DENSE'));

  it('desktop cell floors ride the compact control height, scoped to this table', () => {
    expect(dense).toMatch(/@media \(min-width: 641px\)/);
    expect(dense).toMatch(
      /\.csc-container-table \.csc-container-cell__value,\s*\.csc-container-table \.csc-container-cell__editor \{ min-height: var\(--control-compact-h\); \}/,
    );
  });

  it('in-sheet fields ride the compact control token — appointment keeps its own touch law', () => {
    expect(dense).toMatch(
      /\.csc-container-table \.csc-container-cell \[data-uui-control\] \{ --uui-control-h: var\(--control-compact-h\); \}/,
    );
    // Card 051026230627 stands: the appointment cluster is a tap surface and
    // its higher-specificity touch override must survive the compact scope.
    expect(css).toMatch(
      /\.csc-container-cell--appointment [\s\S]{0,160}?--uui-control-h:\s*var\(--control-touch-h/,
    );
  });

  it('contgroup lines lay the micro-label BESIDE the value, one control tall', () => {
    expect(dense).toMatch(
      /\.csc-contgroup > \.csc-container-cell \{ display: grid; grid-template-columns: max-content minmax\(0, 1fr\); align-items: center; column-gap: 6px; \}/,
    );
    expect(dense).toMatch(
      /\.csc-contgroup > \.csc-container-cell > \.csc-container-cell__microlabel \{ padding: 0 0 0 10px; line-height: 1\.2; \}/,
    );
    expect(dense).toMatch(
      /\.csc-contgroup > \.csc-container-cell > \.csc-container-cell__error \{ grid-column: 1 \/ -1; \}/,
    );
  });

  it('the group column clears the widest label (TRỌNG LƯỢNG) beside a usable value', () => {
    expect(Number(/\.csc-container-col__contgroup\s*\{[^}]*width:\s*(\d+)px;/.exec(css)?.[1] ?? 0)).toBeGreaterThanOrEqual(190);
  });
});

/* SIL-534 (owner 27/10): the WHOLE create page is data-dense in both cargo
 * modes at every width — tighter canvas, section bands, field stacks and
 * notes; the ≥1280 onescreen band keeps its own (already tighter) budget.
 * These pins hold the base-band rhythm the 768–1279 single-column layout
 * inherits. */
describe('create-page whole-sheet density (SIL-534)', () => {
  it('canvas and worksheet ride an 8px rhythm', () => {
    expect(css).toMatch(/\.csc-page \{ width: 100%; margin: 0; padding: 8px 0; min-width: 0; \}/);
    expect(css).toMatch(/\.csc-workspace \{ display: grid; gap: 8px; min-width: 0; \}/);
    expect(css).toMatch(/\.csc-form \{ display: grid; gap: 8px; min-width: 0; \}/);
  });

  it('sections and heading bands are tight (12px card, 7px band)', () => {
    expect(css).toMatch(/\.csc-section \{ padding: 12px 14px !important; gap: 10px !important;/);
    expect(css).toMatch(/margin: -12px -14px 0; padding: 7px 14px;/);
  });

  it('field stacks, flags and notes keep the compact rhythm', () => {
    expect(css).toMatch(/\.csc-searchable-field \{ display: grid; gap: 6px;/);
    expect(css).toMatch(/repeat\(12, minmax\(0, 1fr\)\); gap: 6px 10px;/);
    // SIL-604 (id 707) chose flex-end for one control bottom line; SIL-663
    // (id 770, owner) supersedes the vertical axis: the shells are all
    // --uui-control-h (SIL-616), so center keeps the identical baseline row
    // while labels center against the controls instead of bottom-aligning.
    expect(css).toMatch(/\.csc-mode-band__row \{ display: flex; flex-wrap: wrap; align-items: center; gap: 10px 24px;/);
    expect(css).toMatch(/\.csc-notes-grid \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); align-items: start; gap: 8px;/);
    expect(css).toMatch(/\.csc-section textarea \{ width: 100%; min-height: 60px;/);
    expect(css).toMatch(/\.csc-flag-checkbox \{ display: inline-flex; align-items: center; gap: 8px; min-width: 0; min-height: 30px;/);
  });

  it('SIL-642: the band datetime CSS is retired; the error lane and segment height pins stay', () => {
    // SIL-642 (id 746, owner 31/10) removed the FCL band datetime: no
    // `.csc-bulk-appointment` rule may survive in the sheet (the block, the
    // band's no-grow pin, the copy button and the ≤640 column layout).
    expect(css).not.toContain('csc-bulk-appointment');
    // The LCL datetime keeps its host law — SIL-1133 (KB §3.2.4) moved the
    // field into the Lịch & Ghi chú section, so the lane pins now ride the
    // field's own .csc-lcl-delivery wrapper: the validation error never
    // joins the flex baseline — pinned out of flow below the field box,
    // lane reserved on the wrapper, so the segmented control never sinks
    // mid-interaction (deepseek consult 30/10).
    expect(css).toMatch(/\.csc-lcl-delivery \.csc-uui-field \{ position: relative; \}/);
    expect(css).toMatch(/\.csc-lcl-delivery \.csc-uui-field \.split-datetime__error \{ position: absolute; top: 100%; left: 0; margin-top: 2px; \}/);
    expect(css).toMatch(/\.csc-lcl-delivery:has\(\.split-datetime__error\) \{ padding-bottom: 22px; \}/);
  });

  it('the phone band floors controls at the real touch token (SIL-583 r2: §5 44px)', () => {
    // SIL-616 (id 720, re-land): .csc-mode__option is NOT in these lists —
    // its touch growth rides the shell's shared boundary hooks in
    // control-geometry.css (≤768/coarse → --control-touch-h). The page list
    // keeps the controls that have no shared boundary law.
    expect(css).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.csc-flag-checkbox, \.csc-add-container, \.csc-container-add-control input, \.csc-utility-button \{ min-height: var\(--control-touch-h\); \}/);
    // The touch floor also covers the fine-pointer sweep width and coarse
    // pointers at any width — the QA round-4 verdict names the create-form
    // controls (38–39) among the clusters that must really measure ≥44.
    expect(css).toMatch(/@media \(max-width: 768px\), \(pointer: coarse\) \{\s*(?:\/\*[\s\S]*?\*\/\s*)?\.csc-flag-checkbox, \.csc-add-container, \.csc-container-add-control input, \.csc-utility-button \{ min-height: var\(--control-touch-h\); \}/);
  });

  it('SIL-552: the group lines rest invisible in the line and float fixed only while open', () => {
    // At rest the editor card rides inside the line under the value-first
    // law: no chrome, no paint, no pointer. The editors stay mounted so the
    // constraint walk and the Tab order keep meeting LOẠI first.
    const restRule = css.slice(css.indexOf('.csc-fline__card {'));
    expect(restRule).toContain('position: absolute');
    expect(restRule).toContain('opacity: 0');
    expect(restRule).toContain('pointer-events: none');
    // SIL-692 (FB-129): the rest card owns no phantom geometry either —
    // a 0×0 collapsed box (still focusable children, sr-only pattern) so a
    // new row's invisible Lưu button can never hold a bounding box down
    // inside the Ghi chú heading (elementFromPoint used to answer the
    // heading there and clicks retried for 30s).
    expect(restRule).toContain('width: 0');
    expect(restRule).toContain('height: 0');
    expect(restRule).toContain('overflow: hidden');
    expect(restRule).toContain('visibility: hidden');
    // Open: the drawer editor's chrome on fixed coordinates — the floating
    // editor never lives inside the table's layout or its scroll box clip,
    // and the open card restores the real 300px chrome dimensions the rest
    // state collapses.
    const openIdx = css.indexOf('.csc-fline__card.is-open');
    const openRule = css.slice(openIdx, css.indexOf('}', openIdx));
    expect(openRule).toContain('position: fixed');
    expect(openRule).toContain('width: 300px');
    expect(openRule).toContain('visibility: visible');
    expect(openRule).toContain('z-index');
    expect(openRule).toContain('border: 1px solid var(--brand)');
    // The arrow only exists on the open card (it points at the line).
    const arrowRule = css.slice(css.indexOf('.csc-fline__arrow {'));
    expect(arrowRule).toContain('display: none');
    expect(css).toContain('.csc-fline__card.is-open .csc-fline__arrow { display: block; }');
  });
});
// SIL-612 (owner doctrine 30/10): the cargo data table renders EDGE-TO-EDGE.
// The breakout mirror and the card padding it escapes are ONE number pair —
// pin them together here so changing one without the other fails where the
// relationship is written down (the CSS comment carries the same contract).
describe('SIL-604 mode band density (QA retest 30/10)', () => {
  it('the ≤640 stacked band compresses at the card padding; the legend → segmented → bulk stack stays', () => {
    const mobile = css.slice(css.indexOf('@media (max-width: 640px)'));
    expect(mobile).toMatch(/#shipment-section-mode \{ padding: 4px 8px !important; \}/);
  });
});

describe('cargo table edge-to-edge breakout (SIL-612, owner 30/10; target = editor card per SIL-1530)', () => {
  it('breaks the card out by exactly the card padding it escapes', () => {
    // 14px card padding out ⇒ -14px mirror, +28px width. SIL-1530 moved the
    // frame to .csc-container-editor (the toolbar rides inside it), so the
    // breakout follows the frame.
    expect(css).toMatch(/\.csc-section \{ padding: 12px 14px !important;/);
    expect(css).toMatch(
      /@container \(min-width: 621px\) \{\s*(?:\/\*[\s\S]*?\*\/\s*)?\.csc-container-editor \{ margin-inline: -14px; width: calc\(100% \+ 28px\); \}\s*\}/,
    );
  });

  it('gates the breakout to the desktop record only', () => {
    // Exactly one breakout rule, inside the (min-width: 621px) container gate
    // and BEFORE the ≤620px phone-record band — the stacked phone records
    // keep their card boundary (second opinion deepseek 30/10).
    expect(css.match(/margin-inline: -14px/g)).toHaveLength(1);
    const gate = css.indexOf('@container (min-width: 621px)');
    const breakout = css.indexOf('margin-inline: -14px');
    const phoneBand = css.indexOf('@container (max-width: 620px)');
    expect(gate).toBeGreaterThanOrEqual(0);
    expect(breakout).toBeGreaterThan(gate);
    expect(phoneBand).toBeGreaterThan(breakout);
  });
});

// SIL-1530 (QA 09/12 — "no white space, no horizontal line"): the editor IS
// the cargo sheet's card. The SL + Thêm container toolbar rides inside it as
// the first row, flush against the header — no stray band, no divider line
// under the toolbar; the card frame (editor) is the only border.
describe('container sheet card (SIL-1530)', () => {
  it('the editor carries the frame; the scroll lane is frameless inside it', () => {
    expect(css).toMatch(
      /\.csc-container-editor \{ display: grid; container-type: inline-size; width: 100%; min-width: 0; gap: 0; background: var\(--surface\); border: 1px solid var\(--line-2\); border-radius: 10px; \}/,
    );
    expect(css).toMatch(
      /\.csc-container-table-scroll \{ width: 100%; min-width: 0; overflow-x: auto; overflow-y: hidden; padding-bottom: 14px; border: 0; border-radius: 0; background: transparent;/,
    );
  });

  it('the toolbar row is flush with the header (own padding, no divider, no gap)', () => {
    expect(css).toMatch(
      /\.csc-container-actions \{ display: flex; width: 100%; align-items: center; justify-content: flex-end; padding: 5px 14px; border-bottom: 0; \}/,
    );
  });

  it('the breakout gate resolves against the section container (the editor is styled by it)', () => {
    expect(css).toMatch(/#shipment-section-cargo \{ container-type: inline-size; \}/);
  });
});
