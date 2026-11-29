import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1391 (id 1778) — placeholder 'Bill/Booking · Khách hàng · Số cont' cắt
// '… Số c…' @1440 (QA đo: text 203px, chỗ hiển thị 154px, thiếu 49px trên
// shell 238px). The bar hugs content (SIL-1309 fit-content) so the family
// flex-basis 240px is terminal — the page adopts a desktop floor per the
// SIL-1383 precedent (widen the control, never shorten the hint — SIL-1253).
// ≤767px keeps the SIL-1376 stacking contract (phone yield 140px @≤480).
const css = readFileSync(resolve(process.cwd(), 'src/pages/OpsOrdersPage.css'), 'utf8');
const page = readFileSync(resolve(process.cwd(), 'src/pages/OpsOrdersPage.tsx'), 'utf8');

describe('SIL-1391 — /ops/orders search placeholder never clips', () => {
  it('desktop ≥768px: the page-scoped search floor pays the full placeholder (203px text + 84px measured overhead = 287px → 300px family cap)', () => {
    const desktop = css.slice(css.indexOf('@media (min-width: 768px)'));
    const pattern = /\.ops-orders \.filter-bar > \.filter-bar__search,\s*\.ops-orders \.filter-bar \.filter-bar__search-cell\s*\{([^}]*)\}/;
    const rule = desktop.match(pattern);
    expect(rule, 'the SIL-1391 desktop search floor is missing from OpsOrdersPage.css').toBeTruthy();
    const floor = Number(rule![1].match(/min-width:\s*(\d+)px/)?.[1] ?? 0);
    expect(floor).toBeGreaterThanOrEqual(287);
    expect(rule![1]).toMatch(/flex-basis:\s*300px/);
  });

  it('the placeholder keeps its full hint text — never shortened to fit', () => {
    expect(page).toContain("placeholder: 'Bill/Booking · Khách hàng · Số cont'");
  });

  it('≤480px keeps the SIL-1376 phone yield (140px) — the floor never rides into the stacking band', () => {
    const phone = css.slice(css.indexOf('@media (max-width: 480px)'));
    expect(phone).toMatch(/flex-basis:\s*140px/);
    expect(phone).toMatch(/min-width:\s*140px/);
  });
});
