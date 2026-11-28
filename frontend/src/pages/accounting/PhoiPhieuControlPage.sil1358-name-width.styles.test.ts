import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1358 — @390/360 the 'KẾ TOÁN PHỤ TRÁCH' cell of the assigned-truck
// table ('Phân công xe cho kế toán phơi phiếu') cut the assigned name
// mid-word: 'Đoàn Phương Ly' measured 127px inside a 102px input
// (scrollWidth 127 > clientWidth 102), 'Phạm Thị Hòa' 108px. Cause: the
// shared .tt-table is table-layout: fixed with no track widths
// (components/Table.css), so the phone canvas splits in three equal shares
// (160px track), and the row combobox is a w-full <input> that sizes to its
// CONTAINER — its intrinsic width is ~0 (flex w-full/min-w-0 chain), so no
// content-sized width can ever protect the name.
//
// The remedy is the SIL-1059 column-floor idiom: at phone the name track
// grows (table-layout: auto) and the widget carries a px floor derived from
// the REAL names — the widest one plus the measured input chrome — so no
// assigned name can truncate mid-word, and anything wider than the canvas
// scrolls on the wrapper's own rail. Desktop keeps the shared fixed equal
// shares and the vendor widget cap exactly as they ship today.

const css = readFileSync(resolve(process.cwd(), 'src/pages/accounting/PhoiPhieuControlPage.css'), 'utf8');
const component = readFileSync(resolve(process.cwd(), 'src/features/accounting/PhoiPhieuTruckAssignments.tsx'), 'utf8');

function ruleBody(selector: string): string {
  const pattern = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`);
  const match = css.match(pattern);
  expect(match, `expected a rule for ${selector}`).toBeTruthy();
  return match![1];
}

/** The band a rule sits in is its scope contract: the fix must be phone-only
 *  so the 1440 layout stays byte-identical. */
function enclosingMaxWidth(selector: string): number {
  const at = css.indexOf(selector);
  expect(at, `expected a rule for ${selector}`).toBeGreaterThan(-1);
  const band = [...css.slice(0, at).matchAll(/@media \(max-width: (\d+)px\)/g)].pop();
  expect(band, `expected ${selector} inside a max-width band`).toBeTruthy();
  return Number(band![1]);
}

/** The widest real accountant name on the board — measured live in the app's
 *  own input font: 172.1px over 20 characters (the repro names measure
 *  126.9px for 'Đoàn Phương Ly' — QA's 127 — and 107.8px for 'Phạm Thị Hòa'
 *  — QA's 108). */
const WIDEST_NAME = 'Nguyễn Thị Minh Ngọc';
/** The input's phone font size (Safari zoom-safe 16px, measured live). */
const INPUT_FONT_PX = 16;
/** The measured advance of that name at that font: 172.1 ÷ 20 ÷ 16. */
const NAME_ADVANCE_EM = 0.538;
/** The widget chrome between its px floor and the input's client width
 *  (insets, gaps, chevron, borders — measured live: a 400px widget leaves
 *  354px of input). */
const SELECT_CHROME_PX = 46;

describe('SIL-1358 — the assigned name prints in full at 390/360', () => {
  it('the phone band sizes the name track by content, never by equal shares', () => {
    const table = ruleBody('.ppc-assign-existing .tt-table');
    expect(table).toMatch(/table-layout:\s*auto/);
    expect(table).not.toMatch(/table-layout:\s*fixed/);
    // Phone-only: the shared fixed equal shares stay for the desktop canvas.
    expect(enclosingMaxWidth('.ppc-assign-existing .tt-table')).toBeLessThanOrEqual(640);
  });

  it('the name widget carries a px floor derived from the widest real name', () => {
    const select = ruleBody('.ppc-assign-existing .ppc-assign-name-select');
    const declared = Number(select.match(/min-width:\s*(\d+)px/)?.[1]);
    expect(declared).toBeGreaterThan(0);
    expect(enclosingMaxWidth('.ppc-assign-existing .ppc-assign-name-select')).toBeLessThanOrEqual(640);
    // The floor must admit the widest real name + the input chrome, or the
    // name truncates mid-word exactly as the repro measured it.
    const needed = WIDEST_NAME.length * INPUT_FONT_PX * NAME_ADVANCE_EM + SELECT_CHROME_PX;
    expect(declared, `the widget must admit '${WIDEST_NAME}'`).toBeGreaterThanOrEqual(Math.ceil(needed));
    // The row select keeps the hook class the floor above binds and stays
    // content-sized (`width="content"`), so desktop geometry is untouched.
    const labelAt = component.indexOf('label={`Kế toán phụ trách ${row.plate}`}');
    expect(labelAt).toBeGreaterThan(-1);
    const rowSelect = component.slice(labelAt, labelAt + 600);
    expect(rowSelect).toContain('width="content"');
    expect(rowSelect).toContain('wrapperClassName="ppc-assign-name-select"');
  });

  it('a name wider than the phone canvas scrolls on the wrapper rail — never a cut', () => {
    const block = (css.match(/\.ppc-assign-existing\s*\{([^}]*)\}/)?.[1] ?? '')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    expect(block).toContain('overflow-x: auto');
    // Card 20260930_214's height bound + vertical rail stay exactly as pinned.
    expect(block).toMatch(/max-height:\s*\d/);
    expect(block).toContain('overflow-y: auto');
    expect(block).not.toMatch(/display:/);
  });
});
