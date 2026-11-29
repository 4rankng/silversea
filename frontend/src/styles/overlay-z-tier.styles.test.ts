import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');

/**
 * Overlay z-tier contract — SIL-1405 (owner ruling 29/11, Build2 root cause):
 * one ranking governs every floating layer —
 *
 *   Table z-10 < Drawer z-50 < Confirm z-60 < Popover z-70
 *
 * in the token scale: table/sticky layers below --z-modal (drawer + modal
 * panels), --z-confirm above them, and every popover/dropdown/picker above
 * the confirm rung. A picker opened inside a dialog must never fall behind
 * the dialog (Build2's z-60 date-time panels and row menus painted under the
 * translucent scrim — the "bleed-through" class), and a rogue raw number
 * (20/45/50/60/100/999/1050) is exactly how one gets there. Popovers mount
 * through createPortal(document.body) so no ancestor stacking context can
 * clamp them again (Sidebar user menu, SIL-1405).
 */
const TOKENS = 'src/styles/tokens.css';

function tokenValue(css: string, name: string): number {
  const raw = css.match(new RegExp(`--${name}:\\s*(\\d+)`))?.[1];
  expect(raw, `--${name} must be defined in tokens.css`).toBeTruthy();
  return Number(raw);
}

describe('overlay z-tier scale (SIL-1405)', () => {
  it('orders Table < Drawer/Modal < Confirm < Popover on the scale', () => {
    const tokens = read(TOKENS);
    const base = tokenValue(tokens, 'z-base');
    const modal = tokenValue(tokens, 'z-modal');
    const confirm = tokenValue(tokens, 'z-confirm');
    const popover = tokenValue(tokens, 'z-popover');
    const nested = tokenValue(tokens, 'z-nested-popover');
    const picker = tokenValue(tokens, 'z-picker-modal');

    expect(base).toBeLessThan(modal); // table/sticky rungs stay under dialogs
    expect(modal).toBeLessThan(confirm); // Drawer z-50 < Confirm z-60
    expect(confirm).toBeLessThan(popover); // Confirm z-60 < Popover z-70
    expect(popover).toBeLessThanOrEqual(nested);
    expect(nested).toBeLessThanOrEqual(picker);
  });

  it('rides the dialog/confirm rungs from the tokens — never raw numbers', () => {
    const surfaces: Array<[string, RegExp]> = [
      ['src/design-system/Modal.css', /\.modal\s*\{[^}]*z-index:\s*var\(--z-modal\)/],
      ['src/components/Drawer.css', /\.drawer\s*\{[^}]*z-index:\s*var\(--z-modal\)/],
      ['src/components/ConfirmDialog.css', /\.confirm-overlay\s*\{[^}]*z-index:\s*var\(--z-confirm\)/],
    ];
    for (const [file, pattern] of surfaces) {
      expect(read(file), `${file} must ride the dialog/confirm tier`).toMatch(pattern);
    }
  });

  it('rides the popover rung on every floating menu/popover — never a raw z number', () => {
    const cssSites: Array<[string, RegExp]> = [
      // Table row fee menu + users mobile card menu + dispatch row menu.
      ['src/components/Table.css', /\.fee-action-dropdown\s*\{[^}]*z-index:\s*var\(--z-popover,\s*400\)/],
      ['src/features/users/users.css', /\.users-mobile-card__dropdown\s*\{[^}]*z-index:\s*var\(--z-popover,\s*400\)/],
      ['src/features/dispatch/dispatch-row-menu.css', /\.dispatch-row-menu__list\s*\{[^}]*z-index:\s*var\(--z-popover,\s*400\)/],
      // User Profile popover (portaled) + customer-shell account popover.
      ['src/components/layout/sidebar.css', /\.sidebar-user-dropdown\s*\{[^}]*z-index:\s*var\(--z-popover,\s*400\)/],
      ['src/pages/portal/CustomerPortalLayout.css', /\.customer-shell__account-popover\s*\{[^}]*z-index:\s*var\(--z-popover,\s*400\)/],
      // Pickers opened from inside dialogs (Build2's z-60 panels).
      ['src/design-system/forms/DateTimePickerPanels.css', /\.dtp-popover\s*\{[^}]*z-index:\s*var\(--z-nested-popover,\s*410\)/],
      ['src/design-system/forms/DateTimePickerPanels.css', /\.dtp-dialog-host\s*\{[^}]*z-index:\s*var\(--z-picker-modal,\s*420\)/],
      ['src/features/dispatch/detailed-plan/DispatchPlanEditorCell.css', /\.dispatch-tag-manager\s*\{[^}]*z-index:\s*var\(--z-nested-popover,\s*410\)/],
    ];
    for (const [file, pattern] of cssSites) {
      expect(read(file), `${file} must ride a popover-tier token`).toMatch(pattern);
    }

    const tsxSites: Array<[string, string]> = [
      ['src/components/SearchDropdown.tsx', "zIndex: 'var(--z-popover, 400)'"],
      ['src/features/users/components/UserTable.tsx', "zIndex: 'var(--z-popover, 400)'"],
      ['src/pages/SupplierListPage.tsx', "zIndex: 'var(--z-popover, 400)'"],
      ['src/pages/PayableDetailPage.tsx', "zIndex: 'var(--z-popover, 400)'"],
    ];
    for (const [file, literal] of tsxSites) {
      const src = read(file);
      expect(src, `${file} must ride the popover token`).toContain(literal);
      expect(src, `${file} must not carry a raw z number on a floating layer`).not.toMatch(/zIndex:\s*\d+/);
    }
  });

  it('keeps overlay surfaces free of backdrop blur (SIL-1405 — opaque surfaces)', () => {
    // The glass blur is the translucency half of the Build2 bleed-through:
    // an overlay must read as an opaque surface, never a frosted pane.
    for (const file of [
      'src/design-system/Modal.css',
      'src/components/shared/CommandPalette.css',
    ]) {
      expect(read(file), `${file} must not blur the backdrop`).not.toContain('backdrop-filter');
    }
    // The phone band re-declares .confirm-overlay — same ban there.
    expect(read('src/styles/responsive.css')).not.toMatch(/\.confirm-overlay\s*\{[^}]*backdrop-filter/);
  });
});
