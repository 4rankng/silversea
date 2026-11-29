import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1377 (UX-13, SS29) — the Ops row surface at desktop (QA measured
// 1280px: grey #D5DAD7 rows vs the white-on-sage law; 5-cont wrap → 111px
// rows). Folio 4.131/8.045: sage is the canvas, content surfaces WHITE —
// preserved through normal/hover/focus/selection. Folio 10.207: status is
// TEXT with a calibrated palette; ruling (comment 12109 + QA R2 29/11):
// IN_TRANSIT rides the reserved #00361B token, READY the teal --info,
// COMPLETED the terminal success green. Folio 4.128: rows 40–52px, headers
// 36–40px (the 44px/16px touch rules are abolished — not criteria here).
const css = readFileSync(resolve(process.cwd(), 'src/pages/OpsOrdersPage.css'), 'utf8');
const statusTs = readFileSync(resolve(process.cwd(), 'src/features/ops/opsStatus.ts'), 'utf8');

function ruleBody(selector: string, source = css): string {
  const pattern = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`);
  const match = source.match(pattern);
  expect(match, `expected a rule for ${selector}`).toBeTruthy();
  return match![1];
}

describe('SIL-1377 (UX-13) — white row surface through every state', () => {
  it('rows are white on the sage canvas, including pinned rows', () => {
    const row = ruleBody('.ops-orders__table tbody tr');
    expect(row).toMatch(/background:\s*var\(--surface\)/);
    const pinned = ruleBody('.ops-orders__table tbody tr.is-pinned');
    expect(pinned).toMatch(/background:\s*var\(--surface\)/);
  });

  it('no state may repaint the row: no warn tint, no hover fill', () => {
    // The pinned warn tint (7% / 12%) and the hover wash were row fills.
    expect(css).not.toMatch(/tr\.is-pinned[^{]*\{[^}]*background:[^;}]*var\(--warn/);
    expect(css).not.toMatch(/tbody tr[^{]*:hover[^{]*\{[^}]*background:/);
  });

  it('keeps a visible bottom rule and a distinct keyboard focus outline', () => {
    const block = css.slice(css.indexOf('SIL-1377 (UX-13, Folio 4.131/8.045/10.207)'));
    const cell = ruleBody('.ops-orders .ops-orders__table tbody td', block);
    expect(cell).toMatch(/border-bottom:\s*1px solid var\(--line\)/);
    const focus = ruleBody('.ops-orders__table tbody tr:focus-visible', block);
    expect(focus).toMatch(/outline:\s*2px solid var\(--accent\)/);
  });
});

describe('SIL-1377 (UX-13) — Folio 4.128 row density', () => {
  it('rows land in 40–52px (44px pin + 2×3px padding + 1px rule = 51px) and headers stay 36–40px', () => {
    const block = css.slice(css.indexOf('SIL-1377 (UX-13, Folio 4.131/8.045/10.207)'));
    const cell = ruleBody('.ops-orders .ops-orders__table tbody td', block);
    expect(cell).toMatch(/padding:\s*3px 12px/);
    // The shared .tt-table tbody td (10px 12px, (0,1,2)) outranks a bare
    // page rule — the page-root prefix must stay.
    expect(cell).not.toMatch(/padding:\s*10px/);
    expect(css).toMatch(/\.ops-orders__table th,\s*\.ops-orders__table td\s*\{[^}]*padding:\s*10px 12px/);
    // The container cell prints one compact line (SIL-1376 disclosure) —
    // the 5-cont wrap that made 111px rows cannot come back.
    expect(css).toContain('ops-cont-set');
  });
});

describe('SIL-1377 (UX-13) — calibrated status text palette (ruling comment 12109 / QA R2)', () => {
  it('IN_TRANSIT rides the reserved #00361B token — the --info switch was a misread of the ruling', () => {
    expect(statusTs).toContain("IN_TRANSIT: { label: 'Đang vận chuyển', color: 'var(--accent-ink, #00361B)' }");
    expect(statusTs).not.toContain("IN_TRANSIT: { label: 'Đang vận chuyển', color: 'var(--info");
  });

  it('the terminal state keeps the success green; labels always name the state', () => {
    expect(statusTs).toContain("COMPLETED: { label: 'Hoàn thành', color: 'var(--ok");
    expect(statusTs).toContain("READY_FOR_DISPATCH: { label: 'Sẵn sàng phát lệnh', color: 'var(--info");
  });
});
