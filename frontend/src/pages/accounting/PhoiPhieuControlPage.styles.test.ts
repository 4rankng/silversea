import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/pages/accounting/PhoiPhieuControlPage.css'), 'utf8');
const source = readFileSync(resolve(process.cwd(), 'src/pages/accounting/PhoiPhieuControlPage.tsx'), 'utf8');

describe('phôi phiếu board header contract (card 20260922_54)', () => {
  it('thead headers wrap at spaces only — never a mid-word fracture like CONTAINE/R', () => {
    const thead = css.match(/\.ppc-board thead th\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(thead).toContain('word-break: keep-all');
    expect(thead).toContain('overflow-wrap: normal');
    expect(thead).not.toContain('overflow-wrap: anywhere');
    expect(thead).toContain('white-space: normal');
  });

  it('the mini-filter header label follows the thead casing (form controls carry UA text-transform: none)', () => {
    // QA 29/11: 'Khách hàng / Nhà máy / Tuyến' and 'Thông tin xe' rendered
    // sentence case amid the ALL CAPS headers — their label rides a <button>
    // (ColumnMiniFilter trigger), and the UA `text-transform: none` on form
    // controls beats inheritance from the uppercase th. The trigger must
    // declare `text-transform: inherit` so the label follows its host header
    // on every board that reuses the component.
    const filterCss = readFileSync(resolve(process.cwd(), 'src/design-system/ColumnMiniFilter.css'), 'utf8');
    const trigger = filterCss.match(/\.column-mini-filter__trigger\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(trigger).toContain('text-transform: inherit');
  });

  it('the header band carries ONE casing voice — the in-header filter labels join the band uppercase', () => {
    // The band's voice is the SHARED uppercase law (components/Table.css
    // .tt-table thead th). The page-scoped rule joins the ColumnMiniFilter
    // triggers to it — text-transform only: the accessible names stay the
    // DOM text, the shared law is untouched, and the sentence-case page
    // headings ('Kiểm soát phơi phiếu', 'Ngoài chốt') sit outside the
    // selector (headings law 2026-09-29).
    expect(css).toMatch(/\.ppc-board thead \.column-mini-filter__trigger\s*\{[^}]*text-transform:\s*uppercase/);
    // Single voice, enforced: every text-transform this sheet declares on a
    // rule scoped to the .ppc-board header band must be the band's
    // uppercase — a `none` or `inherit` re-opens the mixed-casing band.
    const bandDeclarations = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .map(([, selector, body]) => ({ selector: selector.trim(), body }))
      .filter((rule) => rule.selector.includes('.ppc-board thead'))
      .flatMap((rule) => [...rule.body.matchAll(/text-transform:\s*([a-z]+)/g)].map((match) => `${rule.selector} → ${match[1]}`));
    expect(bandDeclarations.length).toBeGreaterThan(0);
    for (const declaration of bandDeclarations) {
      expect(declaration, `a second casing voice in the header band: ${declaration}`).toMatch(/→ uppercase$/);
    }
  });
});

// Card 20260930_214 — the assigned-truck table grows with the number of
// assignments and sits ABOVE the batch controls, so unbounded it pushed
// "Chọn tất cả" / "Phân công" past the reachable frame. These two pin the
// remedy so a later tidy-up cannot quietly drop it: the class is bound AND
// the component still wraps the table in it.
describe('phân công xe — the controls stay reachable (card 20260930_214)', () => {
  it('the assigned-truck table is height-bounded and scrolls on its own', () => {
    const block = (css.match(/\.ppc-assign-existing\s*\{([^}]*)\}/)?.[1] ?? '')
      // Strip comments first: the block explains WHY it declares no `display`,
      // so the explanation must not be mistaken for the declaration.
      .replace(/\/\*[\s\S]*?\*\//g, '');
    expect(block.trim()).not.toBe('');
    expect(block).toMatch(/max-height:\s*\d/);
    expect(block).toContain('overflow-y: auto');
    // A bound ON the <table> would need display:block, which flattens the
    // rows; this is a wrapper, so `display` is deliberately not declared.
    expect(block).not.toMatch(/display:/);
  });

  it('the component wraps that table, and the wrapper closes before the batch bar', () => {
    const component = readFileSync(
      resolve(process.cwd(), 'src/features/accounting/PhoiPhieuTruckAssignments.tsx'), 'utf8');
    const open = component.indexOf('<div className="ppc-assign-existing">');
    const table = component.indexOf('<table');
    const close = component.indexOf('</div>', component.indexOf('</table>'));
    const batch = component.indexOf('ppc-assign-batch');
    expect(open).toBeGreaterThan(-1);
    expect(table).toBeGreaterThan(open);
    expect(close).toBeGreaterThan(table);
    expect(batch).toBeGreaterThan(close);
  });
});

describe('phôi phiếu board cell discipline (card 20260923_8 group B → SIL-875 ladder)', () => {
  it('atomic value tokens never fracture — tiền đường values pin nowrap (design law §4)', () => {
    expect(css).toMatch(/\.ppc-board \.ppc-value\s*\{[^}]*white-space:\s*nowrap/);
  });

  it('P2-03 (audit 2026-11-27) — the Tiền đường cell and the Thông số Số-cont line stay ONE line (law §4)', () => {
    // The money cell restates nowrap at cell level so any sibling line added
    // to the cell later inherits the atomic-token law, not the emergency
    // break.
    expect(css).toMatch(/\.ppc-board td\.ppc-col--money\s*\{[^}]*white-space:\s*nowrap/);
    // The Số-cont container code ('BEAU4567896', 11ch ≈84px content) is one
    // token: the cell-scoped override (td.ppc-col--thongso .ppc-identity)
    // outranks the board-wide .ppc-identity normal-wrap, so the code never
    // fractures mid-digit — while the <small> sub-lines below it and identity
    // spans in other cells keep wrapping at spaces.
    expect(css).toMatch(/\.ppc-board td\.ppc-col--thongso \.ppc-identity\s*\{[^}]*white-space:\s*nowrap/);
    // The cell floor carries the token with slack: SIL-1173 retest R5 (owner
    // acceptance 'đủ cho ~11 ký tự mono') set 104px − the 12px dense gutter
    // = 92px content ≥ the measured 84px token (SIL-879) + 8px slack — the
    // old 96px floor left zero margin and the owner re-measured a fracture.
    expect(css).toMatch(/\.ppc-board col\.ppc-col--thongso\s*\{[^}]*min-width:\s*var\(--ppc-w-thongso\)/);
    expect(source).toMatch(/thongso:\s*104,/);
  });

  it('SIL-875 — the board runs the chốt ladder: fixed layout, full-canvas width, measured full-set floor', () => {
    const board = css.match(/\.ppc-board\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(board).toContain('table-layout: fixed');
    expect(board).toContain('width: 100%');
    expect(board).toContain('min-width: var(--ppc-min, var(--ppc-fixed-sum))');
    // SIL-1173 retest R5 (owner acceptance, 1440 DEFAULT): the full set stays
    // ≤ the 1129px sidebar-open canvas — no horizontal scroll at default,
    // every header reachable whole (the owner measured 'GHI CH…' at the
    // P2-03 1678px ladder). CR12-03 (SIL-1464): the Ghi chú kế toán column
    // joined at 62px, the four read-only note columns re-based 62→48, and
    // the fifteen-column set sums 1128px — the law holds.
    expect(board).toContain('--ppc-fixed-sum: 1128px');
    // The ladder lives on the colgroup cols — Chromium honors min-width on
    // <col> in table-layout: fixed (SIL-872's probe-verified rung); the
    // th/td classes stay styling hooks (sticky identity, selection edge).
    expect(css).toMatch(/\.ppc-board col\.ppc-col--lich-trinh\s*\{/);
    // Owner sweep 27/11 — the identity token stays one line while it fits and
    // wraps INSIDE its cell only past the floor ('BK-S1021R-1795651457117'
    // measured 185px against the 116px cell and used to bleed onto the
    // neighbor column under the retired nowrap law).
    expect(css).toMatch(/\.ppc-board \.ppc-identity\s*\{[^}]*white-space:\s*normal/);
    expect(css).toMatch(/\.ppc-board \.ppc-identity\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.ppc-board-wrap\s*\{[^}]*overflow-x:\s*auto/);
    expect(source).toContain('className="ppc-board-wrap ledger-desktop" role="region"');
    expect(source).toContain('className="ppc-board-hint ledger-desktop"');
  });

  it('every column carries its % share + px floor; CR12-03 re-bases the ladder onto the no-scroll 1128px sum', () => {
    // [css col selector tail, % share, floor var, px floor, TSX map key]
    const cols: Array<[string, string, string, number, string]> = [
      ['chon', '2.12%', '--ppc-w-chon', 24, 'chon'],
      ['lich-trinh', '10.28%', '--ppc-w-lich-trinh', 116, 'lich-trinh'],
      ['customer-route', '5.93%', '--ppc-w-customer-route', 67, 'customer-route'],
      ['thongso', '9.21%', '--ppc-w-thongso', 104, 'thongso'],
      ['diadiem', '5.67%', '--ppc-w-diadiem', 64, 'diadiem'],
      ['xe', '7.80%', '--ppc-w-xe', 88, 'xe'],
      ['hoadon', '12.76%', '--ppc-w-hoadon', 144, 'hoadon'],
      ['money', '9.21%', '--ppc-w-money', 104, 'money'],
      ['status', '6.47%', '--ppc-w-status', 73, 'status'],
      ['date', '7.97%', '--ppc-w-date', 90, 'date'],
      // CR12-03 (SIL-1464) — the editable note rides the shared ghichu col
      // class but re-declares its own wider floor on a two-class selector.
      ['ghichu\\.ppc-col--ghichu-ketoan', '5.49%', '--ppc-w-ghichu-ketoan', 62, 'ghichu-ketoan'],
      ['ghichu', '4.25%', '--ppc-w-ghichu', 48, 'ghichu'],
    ];
    let declaredSum = 0;
    let floorSum = 0;
    for (const [col, share, floorVar, floorPx, mapKey] of cols) {
      const block = css.match(new RegExp(`\\.ppc-board col\\.ppc-col--${col}(?:\\s*,[^{}]*)?\\s*\\{([^}]*)\\}`))?.[1] ?? '';
      expect(block, `${col} keeps its % share`).toContain(`width: ${share}`);
      expect(block, `${col} keeps its px floor`).toContain(`min-width: var(${floorVar})`);
      expect(css, `${floorVar} var matches the TSX map`).toContain(`${floorVar}: ${floorPx}px`);
      expect(source, `${col} floor in the TSX map`).toMatch(new RegExp(`['"]?${mapKey}['"]?: ${floorPx},`));
      // One law, FIVE rendered reading columns: composed Ghi chú + vận tải +
      // chi phí OPS + lái xe + the editable kế toán (own floor).
      const rendered = mapKey === 'ghichu' ? 4 : 1;
      declaredSum += Number(share.slice(0, -1)) * rendered;
      floorSum += floorPx * rendered;
    }
    // Declared widths (~99.9% of the base — CR12-03 re-based the shares onto
    // the 1128px sum) must stay UNDER 100% — over 100% the fixed layout
    // widens the table past its container and phantom-scrolls at every
    // canvas; the remainder distributes.
    expect(declaredSum).toBeLessThan(100);
    // The full set (fifteen columns — the ô Chọn track, composed Ghi chú and
    // Ghi chú kế toán included) sums 1128px ≤ the 1129px sidebar-open canvas:
    // SIL-1173 retest R5 (owner acceptance) set the no-scroll ruling and
    // CR12-03 (SIL-1464) funds the new editable note column 62px from the
    // four read-only note columns (62→48 each; the anywhere-wrap net keeps
    // the 83px tokens inside their own cells), so the board never scrolls at
    // 1440 default and every header reads whole.
    expect(floorSum).toBe(1128);
    expect(source).toMatch(/const PCC_SPEC_BASE_SUM = /);
  });

  it('SIL-1251 (K6.4): the Số-HĐ column fits a 15-char invoice number whole — never clipped', () => {
    // KB §6.1 — 'ô nhập số hóa đơn hiện trọn vẹn, không bị cắt chữ'
    // outranks the comfort floors (the SIL-988 law). QA measured
    // 'HD-QA4B-TEST-01' at ≈104px rendered (input scrollWidth 110 minus the
    // 6px leading padding) against a 96px client box that clipped to
    // 'HD-QA4B-TEST-'. The 144px track leaves the text 118px —
    // 144 track − 12 cell gutter − 2 border − 12 input padding — so the
    // token shows whole with room to spare; the ladder re-balance keeps the
    // full set at 1122px (paid by the anywhere-wrap donors).
    expect(source).toMatch(/hoadon: 144,/);
    expect(css).toContain('--ppc-w-hoadon: 144px');
    expect(css).toMatch(/\.ppc-board col\.ppc-col--hoadon\s*\{[^}]*min-width:\s*var\(--ppc-w-hoadon\)/);
    expect(144 - 12 - 2 - 12).toBeGreaterThanOrEqual(104);
  });

  it('SIL-1162 — the Ghi chú body cells wrap fully; the wrap-compliant floor (62px since SIL-1440) is pinned', () => {
    const noteCell = css.match(/\.ppc-board td\.ppc-col--ghichu\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(noteCell).toContain('white-space: normal');
    expect(noteCell).toContain('word-break: keep-all');
    expect(noteCell).toContain('overflow-wrap: anywhere');
    expect(noteCell).not.toContain('nowrap');
    // SIL-1173 retest R5 (owner acceptance, 1440 default): the floor sat at
    // the wrap-compliant minimum — the cell keeps the anywhere net, so the
    // measured 83px widest token ('QA-RB-1017-PP 26/11 18:15') breaks INSIDE
    // its own cell: never a clip, never a truncate, never a bleed. The
    // 200px/160px readability grants retired with the no-scroll ruling; the
    // Ẩn/Hiện picker re-widens everything when a station hides note columns
    // (--ppc-share-scale re-normalizes). SIL-1440 took 2px per note column
    // (64→62); CR12-03 (SIL-1464) funds the editable Ghi chú kế toán column
    // from the read-only family: 62→48, the anywhere net unchanged. The
    // ketoán column keeps the family's 62px floor for its input.
    expect(css).toMatch(/--ppc-w-ghichu:\s*48px/);
    expect(css).toMatch(/--ppc-w-ghichu-ketoan:\s*62px/);
    expect(css).toMatch(/\.ppc-board col\.ppc-col--ghichu\s*\{[^}]*min-width:\s*var\(--ppc-w-ghichu\)/);
    expect(css).toMatch(/\.ppc-board col\.ppc-col--ghichu\.ppc-col--ghichu-ketoan\s*\{[^}]*min-width:\s*var\(--ppc-w-ghichu-ketoan\)/);
  });

  it('the rendered-set law: --ppc-min and --ppc-share-scale derive from the RENDERED colgroup (SIL-872 doctrine)', () => {
    expect(source).toMatch(/'--ppc-min': `\$\{tableMinWidth\}px`/);
    expect(source).toMatch(/'--ppc-share-scale': ppcShareScale/);
    expect(source).toMatch(/const ppcShareScale = \(PCC_SPEC_BASE_SUM \/ tableMinWidth\)\.toFixed\(5\);/);
    // The colgroup renders one <col> per rendered key; the three Ghi chú
    // columns collapse onto one col class.
    expect(source).toMatch(/renderedColKeys\.map\(\(key\) => <col key=\{key\} className=\{ppcColClass\(key\)\} \/>\)/);
  });

  it('the dense 6px gutter replaces the shared 12px inside the board', () => {
    expect(css).toMatch(/\.ppc-board thead th,\s*\.ppc-board tbody td\s*\{[^}]*padding-inline:\s*6px;/);
  });

  it('date atomicity rides the col floor — the blanket cell nowrap is retired (SIL-875)', () => {
    expect(css).not.toMatch(/\.ppc-board td\.ppc-col--date\s*\{[^}]*white-space:\s*nowrap/);
    expect(css).toMatch(/\.ppc-board col\.ppc-col--date\s*\{[^}]*min-width:\s*var\(--ppc-w-date\)/);
    // SIL-920 — the global .tt-table base paints `overflow-wrap: anywhere`
    // on every td (it outranks the board's `.ppc-board th, .ppc-board td`
    // normal-wrap rule on specificity), so below the floor the date broke
    // MID-number ('22/12/2' / '026'). The date cell re-declares the
    // word-boundary law at cell-level specificity: a date can never shed a
    // digit — the 90px floor holds it whole on one line instead.
    const dateCell = css.match(/\.ppc-board td\.ppc-col--date\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(dateCell).toContain('overflow-wrap: normal');
    expect(dateCell).toContain('word-break: keep-all');
    expect(dateCell).not.toContain('anywhere');
  });

  // Card 20260929_207 + the selection-state contract: the picked row is drawn in
  // NEUTRAL INK structure — a neutral surface plus the sanctioned 3px inset ink
  // edge. The accent `border-left` this test used to pin is the superseded
  // recipe; the sanctioned edge is a painted 1D rule, not depth, so it does
  // not break the flat-sheet ratchet below.
  it('the selected row is marked in neutral ink, never with an accent (design law §3)', () => {
    const selected = css.match(/tr\[data-selected="true"\]\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(selected).toContain('background: var(--surface)');
    expect(selected).toContain('box-shadow: inset 3px 0 0 var(--ink)');
    expect(css).not.toMatch(/border-left:\s*[2-6]px solid/);
  });

  it('chi hộ affordance inherits the shared default/touch icon-button geometry', () => {
    expect(source).toContain('className="btn btn--secondary btn--icon"');
    expect(source).not.toContain('className="ppc-icon-btn"');
    expect(css).not.toMatch(/ppc-icon-btn/);
  });
});

describe('báo cáo tháng report header (card 20260924_1, image11)', () => {
  it('report headers wrap inside the fixed-layout tt-table and draw sub-column separator lines', () => {
    // tt-table ships white-space: nowrap under table-layout: fixed — a long
    // header paints over its neighbour instead of wrapping (the image11
    // "gộp cột" look). The report tables re-declare wrapping and add the
    // vertical separator the audit asked for; law book §4.
    const reportHead = css.match(/\.ppc-report thead th\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(reportHead).toContain('white-space: normal');
    expect(reportHead).toContain('border-right:');
  });
});

// Card 20260927_152 (operator 2026-09-27: "try to keep filter section max 2
// rows only", "the width of control should relative to value it holds"): the
// page no longer owns the filter strip. `FilterBar` owns the layout and the
// shared sheet owns every control's width, so this sheet may declare NOTHING
// about a filter control — the auto-fit grid, the pair wrappers, the ≤480 phone
// band and the page-owned height overrides are deleted with the markup that
// used them (the bespoke bar was the CHIEF 15:40 incident: "Trạng thái" /
// "Sắp xếp" each ate the whole ~1100px row). The old pins described those
// deleted rules; they are replaced by the contract they were hiding — never
// re-pinned onto a rule that no longer exists.
const FILTER_SURFACE = /\.list-filter-bar|\.filter-bar|\.date-range-fields|\.ds-uui-select|\.filter-dropdown|\[data-input-wrapper\]|\[data-uui-control\]/;
const FILTER_LAYOUT_OR_WIDTH = /(?:^|;)\s*(?:display|flex|flex-wrap|flex-grow|grid|grid-template-columns|grid-column|align-items|justify-content|gap|width|min-width|max-width)\s*:/;

/** Every rule in the sheet whose selector names a filter surface. */
const filterRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(([, selector, declarations]) => ({ selector: selector.trim(), declarations }))
  .filter((rule) => FILTER_SURFACE.test(rule.selector));

describe('phôi phiếu filter strip contract (card 20260927_152)', () => {
  it('the page sheet declares no filter layout and no control width', () => {
    const offenders = filterRules
      .filter((rule) => FILTER_LAYOUT_OR_WIDTH.test(rule.declarations))
      .map((rule) => rule.selector);
    expect(offenders).toEqual([]);
  });

  it('no page-owned filter grid, bar markup or pair wrapper survives', () => {
    expect(css).not.toMatch(/ppc-filter/);
    // The contract is about FILTER surfaces (covered rule-by-rule above).
    // The blunt whole-sheet grid matcher lands on SIL-1030's voucher-form
    // fields grid (.ppc-lots-phieu__fields, the drawer's Ô lập phiếu) — a
    // form area, not the filter strip — so that one known non-filter grid is
    // outside this assertion's scope.
    const cssOutsideDrawerPhieuForm = css.replace(/\.ppc-lots-phieu__fields[^{]*\{[^}]*\}/g, '');
    expect(cssOutsideDrawerPhieuForm).not.toMatch(/grid-template-columns|grid-column\s*:/);
    expect(source).not.toContain('className="filter-bar');
    expect(source).not.toContain('ppc-filters');
    expect(source).not.toContain('shipments-detail-filters');
  });

  it('the bar carries the shared search slot and the two fields of the shared date pair', () => {
    const bar = source.match(/<FilterBar([\s\S]*?)<\/FilterBar>/)?.[1] ?? '';
    expect(bar).toContain("placeholder: 'Bill/Booking, phí, hóa đơn'");
    expect(bar).toContain("ariaLabel: 'Tìm kiếm'");
    expect(bar).toContain('<DateRangeFields');
    // ONE from/to implementation — the page no longer mounts bare date fields.
    expect(source).not.toContain('<BufferedUuiDateInput');
  });

  it('the secondary criteria live inside the dropdown, which comes last', () => {
    const bar = source.match(/<FilterBar([\s\S]*?)<\/FilterBar>/)?.[1] ?? '';
    const dropdown = bar.match(/<FilterDropdown([\s\S]*?)<\/FilterDropdown>/)?.[1] ?? '';
    for (const label of ['Trạng thái', 'Đối chiếu chi hộ', 'Sắp xếp', 'Loại phiếu', 'Số tài khoản quỹ (STK)']) {
      expect(dropdown).toContain(`label="${label}"`);
    }
    expect(dropdown).toContain('onReset={resetSecondary}');
    expect(bar.indexOf('<DateRangeFields')).toBeLessThan(bar.indexOf('<FilterDropdown'));
  });

  it('the Lập phiếu action rides the bar action slot — the page owns no filter row', () => {
    const bar = source.match(/<FilterBar([\s\S]*?)<\/FilterBar>/)?.[1] ?? '';
    const actionsIndex = bar.indexOf('actions={(');
    expect(actionsIndex).toBeGreaterThan(-1);
    expect(actionsIndex).toBeLessThan(bar.indexOf('<DateRangeFields'));
    // The action's own wiring is NOT pinned here: SIL-1085 (K2.71) moved it
    // behind the preview step, and that behaviour is pinned by BEHAVIOUR in
    // PhoiPhieuControlPage.sil1085.test.tsx (the click opens the preview that
    // names every khoản). What this contract owns is the SLOT: the action
    // lives in the bar's action slot and nowhere else.
    expect(bar).toContain('{voucherLabel}');
  });

  // The flat-sheet law is about DEPTH: elevation, gradients and 3D. The
  // selection edge sanctioned by the selection-state contract
  // (`box-shadow: inset 3px 0 0 var(--ink)`) is a painted 1D rule, not a drop
  // shadow, so it is subtracted before the sweep; comments go with it, so a
  // note that merely NAMES the property no longer fails the board.
  it('flat sheet — no drop shadow, gradient, or 3D anywhere (design law §3)', () => {
    const declared = css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(
      declared.replace(/box-shadow:\s*inset 3px 0 0 var\(--ink\)/g, ''),
    ).not.toMatch(/box-shadow|gradient|perspective|rotate3d/);
    // Any shadow this sheet DOES carry is that one sanctioned ink edge — a
    // second declaration in another form fails here even if it is ring-shaped.
    expect(declared.match(/box-shadow/g)?.length ?? 0).toBe(
      declared.match(/box-shadow:\s*inset 3px 0 0 var\(--ink\)/g)?.length ?? 0,
    );
  });
});

// Ticket 18/11 Task 3.2 opened the 'Lô chưa thanh toán' party drill-down
// drawer at 2/3 of the screen; SIL-1463/SIL-1469 (owner retest build
// ed2d0a1f, 1440×900) proved 66vw cannot hold the twelve fixed-layout
// columns — the money tracks measured 46–58px against 60–68px of digits — so
// the panel now claims four fifths of the screen. A later drawer refactor
// must not shrink it back below the data-bearing floor.
describe('lô chưa thanh toán drawer width (SIL-1463/SIL-1469)', () => {
  it('the party lots drawer claims 4/5 of the screen — 80vw, capped at 1240px', () => {
    const block = css.match(/\.drawer\.ppc-lots-drawer:not\(\.drawer--expanded\)\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(block).toContain('width: 80vw');
    expect(block).toContain('max-width: 1240px');
  });

  it('phones keep the shared full-width band', () => {
    expect(css).toMatch(
      /@media \(max-width: 640px\) \{\s*\.drawer\.ppc-lots-drawer:not\(\.drawer--expanded\) \{ width: 100%; max-width: none; \}/,
    );
  });

  it('the party drawer still binds the ppc-lots-drawer class', () => {
    const drawerSource = readFileSync(
      resolve(process.cwd(), 'src/pages/accounting/PhoiPhieuPartyLotsDrawer.tsx'), 'utf8');
    expect(drawerSource).toContain('ppc-lots-drawer');
  });
});

// SIL-874 wrap-wins ladder, re-based by SIL-1463/SIL-1469 (owner retest build
// ed2d0a1f) — the drawer's Untitled UI table runs the chốt ladder under
// table-layout: fixed. History: the 21/11 defect was table-layout auto growing
// nowrap columns past the viewport; the 27/11 re-base pinned % shares + px
// floors — but the 30/11 owner retest STILL fractured every amount and the
// harness proved why: Chrome's fixed layout ignores min-width on th, so only
// the % shares ruled (plate measured 85.31px against its 86px "floor") and the
// 14px-era share math left the money tracks at 46–58px against 60–68px of
// 12px-face digits. The rungs are now pure px widths; Ghi chú takes no width
// and absorbs the remainder; the wrap-wins law (a value wraps INSIDE its cell
// when its track cannot hold it — never a bleed, never a clip, never an
// ellipsis) is unchanged.
describe('lô chưa thanh toán drawer table ladder (SIL-874 → SIL-1463/1469)', () => {
  const ladder = (col: string) =>
    css.match(new RegExp(`\\.ppc-lots-drawer th\\.ppc-lots-col--${col}(?:\\s*,[^{}]*)?\\s*\\{([^}]*)\\}`))?.[1] ?? '';

  it('the drawer table is fixed-layout with a 1092px floor — 1018px of pinned columns + the 74px Ghi chú reading floor', () => {
    const block = css.match(/\.ppc-lots-drawer table:not\(\.record-table\)\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(block).toContain('table-layout: fixed');
    expect(block).toContain('min-width: 1092px');
  });

  it('the vendored 12px gutters trim to the 6px dense-family gutter inside this drawer', () => {
    expect(css).toMatch(
      /\.ppc-lots-drawer table th,\s*\.ppc-lots-drawer table td\s*\{[^}]*padding-inline:\s*6px;/,
    );
  });

  it('SIL-874 retest — headers wrap at spaces (two lines at the ladder) with the anywhere net: never clipped, never a bleed', () => {
    // The vendored/global header law is nowrap + uppercase (thead th base):
    // QA measured 'SỐ BILL / BOOKING' rendering 'BOOKIN' (130 > 118) and
    // 'BIỂN KIỂM SOÁT' rendering 'BIỂN KIỂM' (109 > 77) at the fixed tracks.
    const head = css.match(/\.ppc-lots-drawer table:not\(\.record-table\) thead th\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(head).toContain('white-space: normal');
    expect(head).toContain('overflow-wrap: anywhere');
    expect(head).toContain('word-break: keep-all');
    expect(head).not.toMatch(/nowrap/);
  });

  it('SIL-1463/1469 — every data column pins a px width (fixed layout ignores min-width floors; % shares drifted); Ghi chú takes no width and absorbs the slack', () => {
    // Harness-measured on the compiled 30/11 bundle at 1440×900: the cells
    // render the 12px tabular 'Inter Digits' face — '1.500.000' 60.05px, bold
    // '3.908.000' 64.75px, '07/09/2026' 67.78px, '15C-184.62' 70.73px. Each
    // pinned rung = its measured token + the 12px dense gutter + slack — the
    // date rung carries the LIVE-face variance too (the 84px rung held the
    // harness 67.78px yet fractured '07/09/202' live: ~11% wider face).
    const widths: Array<[string, number]> = [
      ['stt', 42], ['bill', 132], ['container', 104], ['plate', 88],
      ['date', 104], ['nang', 84], ['ha', 84], ['khac', 84],
      ['total', 84], ['paid', 84], ['remain', 84],
    ];
    let pinned = 44; // the vendored select column (w-11)
    for (const [col, w] of widths) {
      const block = ladder(col);
      expect(block, `${col} pins its px width`).toContain(`width: ${w}px`);
      expect(block, `${col} carries no min-width fiction (Chrome ignores it in fixed layout)`).not.toContain('min-width');
      pinned += w;
    }
    // Ghi chú: the reading column takes NO width — the fixed layout hands it
    // the remainder — so its old % rung must be gone entirely.
    expect(ladder('ghichu')).toBe('');
    expect(css).not.toMatch(/th\.ppc-lots-col--ghichu\s*\{/);
    expect(pinned).toBe(1018);
    expect(1092 - pinned).toBe(74);
    // 80vw at 1440 = 1152px − the 32px drawer-body padding = 1120px of table:
    // 102px of Ghi chú slack on top of the 74px arithmetic floor.
    expect(1120 - pinned).toBeGreaterThanOrEqual(102);
  });

  it('SIL-1463 retest — the rows-whole law: the per-trip table is wrapped overflow-visible so the flex column can never squeeze it into a scroll sliver', () => {
    // QA measured 373px of rows squeezed into a 130px window (row 1 ~49%
    // visible, row 2 invisible): the vendored table root is a
    // `div.overflow-x-auto` flex item of the drawer body, and its promoted
    // overflow-y resolves the flex auto minimum to 0. The plain wrapper's
    // auto minimum is its content — every row paints whole, the drawer body
    // keeps the one scroll.
    const wrap = css.match(/\.ppc-lots-drawer \.ppc-lots-table-wrap\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(wrap).toContain('flex-shrink: 0');
    const drawerSource = readFileSync(
      resolve(process.cwd(), 'src/pages/accounting/PhoiPhieuPartyLotsDrawer.tsx'), 'utf8');
    expect(drawerSource).toContain('className="ppc-lots-table-wrap"');
  });

  it('batch ladder adds the Đối tác column on the same px rungs', () => {
    const batchLadder = (col: string) =>
      css.match(new RegExp(`\\.ppc-lots-drawer--batch th\\.ppc-lots-col--${col}(?:\\s*,\\s*\\.ppc-lots-drawer--batch th\\.ppc-lots-col--[a-z]+)?\\s*\\{([^}]*)\\}`))?.[1] ?? '';
    const party = batchLadder('party');
    expect(party).toContain('width: 112px');
    expect(party).not.toContain('min-width');
    // Batch inherits every other px rung from the per-party ladder above; the
    // only batch-specific rungs are the party column and the table floor:
    // 1018 + 112 party + 74 note = 1204px.
    expect(css).toMatch(/\.ppc-lots-drawer--batch table:not\(\.record-table\)\s*\{\s*min-width: 1204px;\s*\}/);
    expect(css.match(/\.ppc-lots-drawer--batch th\.ppc-lots-col--(stt|bill|container|plate|date|nang|ha|khac|total|paid|remain|ghichu)/)).toBeNull();
  });

  it('SIL-874 retest — Ghi chú renders whole: wraps at spaces with the anywhere net, never a clipped tail, no ellipsis', () => {
    // QA measured the 'QA-E2E-1128-28265-M' tail vanishing 22px past the
    // clip (scrollWidth 131 > clientWidth 109). The anywhere net breaks a
    // too-wide token INSIDE its own cell instead — every character visible,
    // values may wrap (acceptance). The retired law (overflow-wrap: normal)
    // relied on hyphen breaks the QA engine does not take.
    const note = css.match(/\.ppc-lots-drawer td\.ppc-lots-note\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(note).toContain('white-space: normal');
    expect(note).toContain('overflow-wrap: anywhere');
    expect(note).toContain('word-break: keep-all');
    expect(note).not.toMatch(/text-overflow|nowrap/);
    const drawerSource = readFileSync(
      resolve(process.cwd(), 'src/pages/accounting/PhoiPhieuPartyLotsDrawer.tsx'), 'utf8');
    expect(drawerSource).toContain('className="ppc-lots-note"');
    expect(drawerSource.match(/ppc-lots-col--/g)?.length).toBeGreaterThanOrEqual(11);
  });

  it('SIL-874 retest — token cells wrap inside their tracks: no inline nowrap survives, no value bleeds onto its neighbour', () => {
    // QA measured 'MBBU2000210' + '15C-184.62' and 'QA-E2E-1128-28265-M…' +
    // '15H-061.14' overlapping — the retired inline white-space: nowrap spans
    // painted container tokens over the plate column. The owner-sweep 27/11
    // identity law replaces them (one line while it fits, wraps inside its
    // cell when it cannot).
    const token = css.match(/\.ppc-lots-drawer td\.ppc-lots-token\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(token).toContain('white-space: normal');
    expect(token).toContain('overflow-wrap: anywhere');
    expect(token).toContain('word-break: keep-all');
    expect(token).not.toMatch(/nowrap/);
    const drawerSource = readFileSync(
      resolve(process.cwd(), 'src/pages/accounting/PhoiPhieuPartyLotsDrawer.tsx'), 'utf8');
    expect(drawerSource.match(/className="ppc-lots-token"/g)?.length).toBeGreaterThanOrEqual(4);
    expect(drawerSource).not.toMatch(/whiteSpace:\s*['"]nowrap['"]/);
    // The Bill/Booking toggle carries the same law — its nowrap assumed the
    // track always holds the widest bill ('BK-S1021R-1795651457117' = 155px
    // measured does not). Comments stripped: the rule's own note explains the
    // retired mechanism and must not read as a declaration.
    const bill = (css.match(/\.ppc-lots-bill-toggle\s*\{([^}]*)\}/)?.[1] ?? '')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    expect(bill).toContain('overflow-wrap: anywhere');
    expect(bill).not.toMatch(/nowrap/);
  });
});

// SIL-874 retest (build 61999831) — at 390/360px the desktop report table is
// hidden (ledger-desktop), so its three .ppc-report__unpaid-trigger buttons
// measured 0×0 and the 'Lô chưa thanh toán' drawer could not be opened at
// all. The mobile carrier/customer card must carry the SAME labeled action
// over the same onOpenParty drill-down — visible, not hidden in the folded
// 'Chi tiết' section.
describe('mobile carrier card drill-down (SIL-874 retest)', () => {
  const reportsSource = readFileSync(
    resolve(process.cwd(), 'src/pages/accounting/PhoiPhieuControlPage.reports.tsx'), 'utf8');

  it('the record card carries the labeled Lô chưa thanh toán trigger wired to onOpenParty', () => {
    const cardTrigger = reportsSource.match(
      /className="ppc-report__unpaid-trigger" onClick=\{\(\) => onOpenParty\(title\)\}[\s\S]{0,80}?Lô chưa thanh toán/,
    );
    expect(cardTrigger).not.toBeNull();
    // Party rows only — the TỔNG CỘNG card is a sum, not a party.
    expect(reportsSource).toContain('recordOf(row, row.party, true)');
    expect(reportsSource).toContain('const recordOf = (row: NonNullable<typeof grand>, title: string, canDrill = false)');
  });

  it('the card trigger is a PRIMARY fact — visible on the card face, never inside the folded Chi tiết block', () => {
    const fact = reportsSource.match(/\.\.\.\(canDrill && onOpenParty \? \[\{([\s\S]*?)\}\] : \[\]\)/)?.[1] ?? '';
    expect(fact).toContain('primary: true');
    expect(fact).toContain("key: 'unpaid'");
  });

  it('the trigger is finger-sized on touch bands', () => {
    // The sheet carries two coarse/≤767px bands (the assign list and this
    // one) — scan every band's rules, not just the first block.
    const touchRules = [...css.matchAll(/@media \(pointer: coarse\), \(max-width: 767px\) \{([\s\S]*?)\n\}/g)]
      .map((match) => match[1])
      .join('\n');
    expect(touchRules).toMatch(/\.ppc-report__unpaid-trigger\s*\{[^}]*min-height:\s*var\(--control-touch-h/);
  });
});
