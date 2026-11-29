import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const topbarCss = readFileSync(resolve(process.cwd(), 'src/components/layout/topbar.css'), 'utf8');
const responsiveCss = readFileSync(resolve(process.cwd(), 'src/styles/responsive.css'), 'utf8');
const entranceHook = readFileSync(resolve(process.cwd(), 'src/hooks/useTopbarEntrance.ts'), 'utf8');

describe('topbar visibility contract', () => {
  it('keeps current-page context on every non-driver route', () => {
    const shell = readFileSync(resolve(process.cwd(), 'src/components/Layout.tsx'), 'utf8');
    const source = readFileSync(resolve(process.cwd(), 'src/components/layout/Topbar.tsx'), 'utf8');
    expect(shell).not.toContain('hideContext');
    expect(source).not.toContain('hideContext');
    expect(source).toContain('aria-label="Trang hiện tại"');
  });
  it('lets a long driver identity shrink without overlapping the month control', () => {
    expect(topbarCss).toMatch(/\.topbar__left-driver\s*\{[^}]*flex:\s*1 1 auto;/);
    expect(topbarCss).toMatch(/\.topbar__welcome \.name\s*\{[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/);
    const source = readFileSync(resolve(process.cwd(), 'src/components/layout/Topbar.tsx'), 'utf8');
    expect(source).toContain('className="name" title={name ?? undefined}');
  });

  it('keeps the layout shell visible before optional entrance animation runs', () => {
    expect(topbarCss).toMatch(/\.topbar\s*\{[\s\S]*?opacity:\s*1;/);
    expect(entranceHook).toContain('utils.set(root, { opacity: 1, translateY: 0 });');
    expect(entranceHook).not.toMatch(/animate\(root,/);
  });

  it('does not clip the current-page name on a narrow mobile topbar', () => {
    expect(responsiveCss).toContain('.topbar__context strong {\n    overflow: visible;\n    text-overflow: clip;\n    white-space: normal;');
  });

  it('expands the global search on focus while keeping the 360px rest cap (case 2026-10-11-R14-07)', () => {
    // Owner ruling 2026-10-11 (FB-057): the 360px cap is a rest-state clamp —
    // it must relax while the field is in use and return on blur, without
    // jumping the topbar height.
    expect(topbarCss).toMatch(/\.topbar__search\s*\{[^}]*max-width:\s*360px;/);
    expect(topbarCss).toMatch(/\.topbar__search:focus-within\s*\{[^}]*max-width:\s*(min\(560px|560px)/);
  });

  it('gives the global search a 360px floor and fluid growth from 1280px — no hard cap (FB-057, owner ruling 2026-10-14)', () => {
    // The re-report ruling supersedes every fixed ceiling at wide viewports:
    // the desktop floor is 360px (never the old 200px shrink), and from the
    // 1280px tier up the field grows with the free topbar space instead of
    // stopping at 360/560px.
    expect(topbarCss).toMatch(/\.topbar__search\s*\{[^}]*min-width:\s*360px;/);
    expect(topbarCss).not.toMatch(/\.topbar__search\s*\{[^}]*min-width:\s*200px;/);
    expect(topbarCss).toMatch(/@media\s*\(min-width:\s*1280px\)\s*\{[\s\S]*?\.topbar__search\s*(,|\{)[^}]*max-width:\s*none;/);
    // Mobile tiers keep their smaller minimum — a 390px phone cannot hold a
    // 360px search beside the context and actions.
    expect(responsiveCss).toMatch(/\.topbar__search\s*\{[^}]*min-width:\s*120px;/);
  });

  it('keeps the search uncapped above 1280px while focused, not just at rest (FB-057 re-report)', () => {
    // The 2026-10-14 fix only unbounded the REST state. `:focus-within` is
    // (0,2,0) against the media block's (0,1,0), so the 560px focus clamp
    // won on specificity and the field snapped back to a hard cap in exactly
    // the state the ruling protects — the field in use. The tier must
    // re-state the focus selector, or no fixed ceiling survives contact
    // with a real click. This is the regression the pin above could not see:
    // its regex only asked that `.topbar__search` appear in the media block,
    // which stayed true while focus was capped.
    const tier = topbarCss.match(
      /@media\s*\(min-width:\s*1280px\)\s*\{([\s\S]*?)\n\}/,
    );
    expect(tier).not.toBeNull();
    expect(tier![1]).toMatch(/\.topbar__search:focus-within\s*\{[^}]*max-width:\s*none;/);
    // Belt-and-braces: no width clamp may survive anywhere inside the tier.
    expect(tier![1]).not.toMatch(/max-width:\s*(360px|560px)/);
  });

  it('keeps the search GROWING into the free topbar space, not merely uncapped (FB-057, card 141026012000)', () => {
    // Card 141026012000 measured ~364px at a 1920px viewport. `max-width:
    // none` alone does not produce a wide field — with no growth the item
    // falls back to its basis and renders at exactly the 360px floor, which
    // is the number the card read. The tier's `max-width: none` is therefore
    // only half the contract: `flex: 1 1 0` is the half that actually spends
    // the free space, and nothing pinned it before this card.
    const base = topbarCss.match(/\.topbar__search\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(base, 'the base search rule must exist').toBeTruthy();
    expect(base).toMatch(/flex:\s*1 1 0;/);
    expect(base).toMatch(/min-width:\s*360px;/);
    // Nothing else in the bar may steal the leftover space: the actions block
    // sits on `margin-left: auto`, which flexbox resolves AFTER distributing
    // free space to the growing item — so it cannot starve the field.
    const actions = topbarCss.match(/\.topbar__actions\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(actions).toMatch(/margin-left:\s*auto;/);
    // The bar itself is never clamped: a max-width on `.topbar` would put a
    // ceiling back on the growing field.
    const topbarBlock = topbarCss.match(/\.topbar\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(topbarBlock).not.toMatch(/max-width/);
  });

  it('keeps driver topbar compact without excess vertical padding (SIL-670)', () => {
    // SIL-670: driver header was too tall due to 10px padding and unread badge sticking out.
    // Vertical padding must be compact (2px) so text and controls determine height.
    expect(topbarCss).toMatch(/\.topbar--driver\s*\{[\s\S]*?padding:\s*2px\s+max\(/);
    // Notification badge keeps the bell's top-right corner position INSIDE
    // the button's bounds (SIL-1411 10): the SIL-1346/1348 transform lift —
    // even bounded to −2px — painted the chip past the button's top edge
    // where the full '99+' clipped. The chip now rides a clean top offset
    // with no negative lift (SIL-670 height ruling holds: no layout growth;
    // ruling 29/11: no 44px/16px sizing — the chip stays 16px).
    expect(topbarCss).toMatch(/\.icon-btn \.badge\s*\{[\s\S]*?top:\s*1px; right: 0;/);
    // Extended pin: the badge sits within the button bounds — no negative top
    // overflow (no negative `top`, no negative translateY lift).
    const badge = topbarCss.match(/\.icon-btn \.badge\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(badge, 'the icon-btn badge rule must exist').toBeTruthy();
    expect(badge).not.toMatch(/transform:\s*translateY\(-/);
    expect(badge).not.toMatch(/top:\s*-/);
    expect(Number(badge.match(/top:\s*(-?\d+)px/)?.[1] ?? -1)).toBeGreaterThanOrEqual(0);
    // Driver controls are compact 32px
    expect(topbarCss).toMatch(/\.topbar--driver \.icon-btn\s*\{[\s\S]*?height:\s*32px;/);
    expect(topbarCss).toMatch(/\.topbar--driver \.topbar-date__trigger\s*\{[\s\S]*?height:\s*32px;/);
  });

  it('keeps the notification popover inside the viewport with the foot toggle visible', () => {
    // The panel is a column flex under a viewport-aware ceiling; the list is
    // the ONLY section that scrolls, so the "Bật thông báo đẩy" foot never
    // sits below the fold and no row is left looking cut above the toggle.
    expect(topbarCss).toMatch(/\.notif-panel\s*\{[^}]*display:\s*flex;\s*flex-direction:\s*column;[^}]*max-height:\s*min\(560px,\s*calc\(100dvh - 84px\)\);/);
    expect(topbarCss).toMatch(/\.notif-panel__head\s*\{[^}]*flex:\s*none;/);
    expect(topbarCss).toMatch(/\.notif-panel__list\s*\{[^}]*flex:\s*1 1 auto;\s*min-height:\s*0;\s*overflow-y:\s*auto;/);
    expect(topbarCss).toMatch(/\.notif-panel__foot\s*\{[^}]*flex:\s*none;/);
    // The old fixed 360px list cap is gone — it is what pushed the foot off
    // short viewports.
    expect(topbarCss).not.toMatch(/\.notif-panel__list\s*\{[^}]*max-height/);
  });
});
