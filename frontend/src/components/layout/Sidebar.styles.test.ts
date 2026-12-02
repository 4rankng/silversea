import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/components/layout/sidebar.css'), 'utf8');

describe('sidebar user menu layering', () => {
  it('keeps the profile menu above sticky operational workspace controls', () => {
    expect(css).toMatch(/\.sidebar-footer\s*\{[^}]*z-index:\s*var\(--z-overlay\);/);
  });

  it('portals the profile popover to body at the popover tier — never clipped by the aside (SIL-1405)', () => {
    // The aside paints overflow:hidden and the phone drawer's transform
    // stacks its children below the dialog tiers: the menu must mount on
    // document.body through createPortal and ride --z-popover (the popover
    // rung sits above Drawer --z-modal and Confirm --z-confirm).
    expect(css).toMatch(/\.sidebar-user-dropdown\s*\{[^}]*position:\s*fixed;/);
    expect(css).toMatch(/\.sidebar-user-dropdown\s*\{[^}]*z-index:\s*var\(--z-popover,\s*400\);/);
    const tsx = readFileSync(resolve(process.cwd(), 'src/components/layout/Sidebar.tsx'), 'utf8');
    expect(tsx).toMatch(/createPortal\(\s*<div className="sidebar-user-dropdown" data-dropdown-root=""/);
    // The portaled node re-marks data-dropdown-root so the global dismissal
    // layer still treats its clicks as inside the open menu.
    expect(tsx).toContain('document.body,');
  });

  it('reserves a footer-height scroll clearance so nav items cannot park under the pinned user button (SIL-570)', () => {
    // The nav scroller carries one footer-height of bottom padding: during a
    // 100dvh browser-UI transition or the collapse animation the footer pins
    // to the live viewport edge, and a fully scrolled item must stop its own
    // height above it (same clearance mechanism as the sticky-header
    // scroll-padding law).
    expect(css).toMatch(
      /--sidebar-footer-reserve:\s*72px;/,
    );
    expect(css).toMatch(
      /\.sidebar-nav,\s*\.sidebar__nav\s*\{[^}]*padding:\s*10px 10px calc\(var\(--sidebar-footer-reserve\) \+ 14px\);/,
    );
    // The collapsed rail overrides the nav padding — it must keep the reserve
    // and the expanded sidebar's vertical metrics (SIL-899 Y-parity).
    const appShell = readFileSync(resolve(process.cwd(), 'src/components/layout/app-shell.css'), 'utf8');
    expect(appShell).toMatch(
      /\.app\.sidebar-closed \.sidebar-nav\s*\{[^}]*padding:\s*10px 4px calc\(var\(--sidebar-footer-reserve, 72px\) \+ 14px\);/,
    );
    // Opaque footer: a transient underlap paints the footer, never a ghost
    // item behind it.
    expect(css).toMatch(/\.sidebar-footer\s*\{[^}]*background:\s*var\(--sb-gradient-end\);/);
  });

  it('fades the nav bottom seam so a cut row never reads as hidden behind the footer (SIL-1293)', () => {
    // The 28px mask fade tells the user the list continues below the seam
    // (the repro: the cut row at the profile-footer line looked like the
    // footer HID items). The SIL-570 reserve parks a fully scrolled last item
    // 86px above the seam, so the fade never dims a resting item.
    expect(css).toMatch(
      /\.sidebar-nav,\s*\.sidebar__nav\s*\{[^}]*mask-image:\s*linear-gradient\(to bottom, #000 calc\(100% - 28px\), transparent\);/,
    );
  });
});

describe('CR-010.1 — collapsed-rail hover bloom', () => {
  const appShell = readFileSync(resolve(process.cwd(), 'src/components/layout/app-shell.css'), 'utf8');
  const hoverCss = readFileSync(resolve(process.cwd(), 'src/components/layout/sidebar-hover.css'), 'utf8');

  it('pins the grid tracks so the fixed hover pane cannot collapse the main column', () => {
    // position:fixed removes .sidebar from auto-placement; without explicit
    // tracks .app-main slid into the 48px rail column and the content went
    // zero-width (the "gray canvas" bug). Both children must own their track.
    expect(appShell).toMatch(/\.app > \.sidebar\s*\{[^}]*grid-column:\s*1;[^}]*\}/);
    expect(appShell).toMatch(/\.app > \.app-main\s*\{[^}]*grid-column:\s*2;[^}]*\}/);
  });

  it('keeps user-dropdown geometry out of the bloom CSS — the portaled menu anchors to its trigger (SIL-1405)', () => {
    // CR-010.1 BUG-04(2) re-anchored the menu onto the hover pane because the
    // aside's overflow:hidden clipped the off-pane park. The menu now portals
    // to document.body (Sidebar.tsx) so it can never clip: no pane CSS may
    // re-position it again.
    expect(hoverCss).not.toMatch(/\.sidebar-user-dropdown[^{]*\{[^}]*left:/);
    expect(appShell).not.toMatch(/\.sidebar-user-dropdown[^{]*\{[^}]*(left|bottom):/);
  });
});

describe('SIL-899/SIL-1522 — collapsed-rail Y parity (rail == hover bloom)', () => {
  const appShell = readFileSync(resolve(process.cwd(), 'src/components/layout/app-shell.css'), 'utf8');
  const hoverCss = readFileSync(resolve(process.cwd(), 'src/components/layout/sidebar-hover.css'), 'utf8');

  it('renders the section header as one compact inert divider on the rail (SIL-1522)', () => {
    // SIL-899 kept the header's expanded 44px box so the bloom swapped rows
    // at identical Y — but the unlabeled box with a bottom-parked hairline
    // read as a dead empty gap (owner report 02/12: three voids on the
    // dispatcher rail, one under the brand, two between item groups). The
    // header is now a 21px centered divider. It still stays in flow (no
    // display:none): the divider IS the layout, and the bloom inherits the
    // same box (test below).
    expect(appShell).not.toMatch(/\.app\.sidebar-closed \.sidebar-section-label\s*\{[^}]*display:\s*none/);
    expect(appShell).toMatch(
      /\.app\.sidebar-closed \.sidebar-section-label\s*\{[^}]*pointer-events:\s*none;/,
    );
    expect(appShell).toMatch(
      /\.app\.sidebar-closed \.sidebar-section-label\s*\{[^}]*min-height:\s*0;/,
    );
    expect(appShell).toMatch(
      /\.app\.sidebar-closed \.sidebar-section-label\s*\{[^}]*height:\s*21px;/,
    );
    expect(appShell).toMatch(
      /\.app\.sidebar-closed \.sidebar-section-label\s*\{[^}]*padding:\s*0 10px;/,
    );
    expect(appShell).toMatch(
      /\.app\.sidebar-closed \.sidebar-section-label::after\s*\{[^}]*height:\s*1px;/,
    );
    // Centered by the header's own align-items:center — the old top:-4px
    // parked the line at the bottom of the tall box, inside the void.
    expect(appShell).not.toMatch(/\.app\.sidebar-closed \.sidebar-section-label::after\s*\{[^}]*top:/);
  });

  it('keeps the bloom on the same compact divider — no label re-print (SIL-1522)', () => {
    // The bloom replaces the rail in place under a stationary cursor: any
    // header-box difference between rail and bloom re-opens the SIL-899
    // wrong-item click. The compact divider comes from app-shell's
    // .app.sidebar-closed scope (the bloom root carries that class), so
    // sidebar-hover.css must carry NO section-header rules of its own.
    expect(hoverCss).not.toMatch(/sidebar-hover-open [^{]*\.sidebar-section-label/);
  });

  it('brand and nav vertical metrics are identical in all three states', () => {
    // Expanded base.
    expect(css).toMatch(/\.sidebar-brand\s*\{[^}]*padding:\s*18px 16px 16px;/);
    // Rail: same vertical paddings, only inline squeezed.
    expect(appShell).toMatch(
      /\.app\.sidebar-closed \.sidebar-brand\s*\{[^}]*padding:\s*18px 4px 16px;/,
    );
    // Bloom: the expanded paddings.
    expect(hoverCss).toMatch(
      /\.app\.sidebar-closed\.sidebar-hover-open \.sidebar-brand\s*\{[^}]*padding:\s*18px 16px 16px;/,
    );
    // Nav: same top padding + footer reserve everywhere.
    expect(css).toMatch(
      /\.sidebar-nav,\s*\.sidebar__nav\s*\{[^}]*padding:\s*10px 10px calc\(var\(--sidebar-footer-reserve\) \+ 14px\);/,
    );
    expect(appShell).toMatch(
      /\.app\.sidebar-closed \.sidebar-nav\s*\{[^}]*padding:\s*10px 4px calc\(var\(--sidebar-footer-reserve, 72px\) \+ 14px\);/,
    );
    expect(hoverCss).toMatch(
      /\.app\.sidebar-closed\.sidebar-hover-open \.sidebar-nav\s*\{[^}]*padding:\s*10px 10px calc\(var\(--sidebar-footer-reserve, 72px\) \+ 14px\);/,
    );
  });

  it('the brand descriptor stays on one line so the brand box is font-metric independent', () => {
    // If the descriptor wraps, the expanded/bloom brand grows taller than the
    // rail's (meta hidden) and the whole nav shifts — the Y-parity killer.
    expect(css).toMatch(/\.sidebar-brand-meta span\s*\{[^}]*white-space:\s*nowrap;/);
  });
});
