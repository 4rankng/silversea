/**
 * SIL-1497 (UX-11) — Quỹ tạm ứng loading surface: the loading/error rows of
 * every wallet panel ride the OPAQUE bounded `.ops-query-feedback` surface
 * (never transparent text on the canvas), the section/row fills are defined,
 * and a panel that cannot load says so loudly with a retry. Pins the LAW in
 * source per house convention (OpsOrdersPage.sil1377-row-surface.styles).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/features/ops/ops-query-feedback.css'), 'utf8');
const walletCss = readFileSync(resolve(process.cwd(), 'src/pages/OpsWalletPage.css'), 'utf8');
const fundBook = readFileSync(resolve(process.cwd(), 'src/features/expense-accounting/FundBookSection.tsx'), 'utf8');
const reconciliation = readFileSync(resolve(process.cwd(), 'src/features/expense-accounting/ExpenseReconciliationHistory.tsx'), 'utf8');
const expenseHistory = readFileSync(resolve(process.cwd(), 'src/features/ops/OpsExpenseHistory.tsx'), 'utf8');

describe('wallet loading surface (SIL-1497 UX-11)', () => {
  it('the feedback block is an opaque bounded surface, not canvas text', () => {
    const body = css.slice(css.indexOf('.ops-query-feedback {'), css.indexOf('.ops-query-feedback--error'));
    expect(body).toMatch(/background:\s*var\(--surface\)/);
    expect(body).toMatch(/border:\s*1px/);
    expect(body).toMatch(/border-radius/);
  });

  it('wallet sections and rows carry defined fills — no transparent cells over the canvas', () => {
    expect(walletCss).toMatch(/\.ops-wallet__section\s*\{[^}]*background:\s*var\(--surface\)/);
    expect(walletCss).toMatch(/\.ops-wallet__row[^{]*\{[^}]*background:\s*var\(--surface\)/);
  });

  it('every wallet panel routes its loading/error through the styled feedback (loud + retry)', () => {
    for (const [name, source] of [['ledger', fundBook], ['reconciliation', reconciliation], ['expense history', expenseHistory]] as const) {
      expect(source, `${name} imports the shared feedback`).toMatch(/OpsQueryFeedback/);
      // No bare loading line may bypass the surface.
      expect(source, `${name} has no unstyled loading row`).not.toMatch(/<p role="status">Đang tải/);
    }
    expect(fundBook).toMatch(/<OpsQueryFeedback loading label="sổ quỹ"/);
    expect(reconciliation).toMatch(/<OpsQueryFeedback (loading|error) label="đối chiếu hoàn ứng"/);
  });
});
