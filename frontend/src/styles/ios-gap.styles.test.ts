import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1537 shell-height recipe (verified 12/2026 — Safari iPhone bottom-gap,
// the ~34px gray band under the driver bottom nav):
//   (1) the canvas chain paints one page token — html, body AND #root;
//   (2) the shell grows through min-height 100vh → 100dvh → 100lvh →
//       --app-height with lvh LAST — 100dvh alone misses the safe-area
//       reserve, exactly the band's height;
//   (3) no position:fixed body/root (styles/base.test.ts holds that law);
//   (4) --app-height is JS-published from visualViewport and re-measured on
//       pageshow / app-resume (lib/ios-standalone-viewport.ts);
//   (5) a fixed app-toned strip backs the bottom nav inside standalone
//       launches (belt-and-braces, styles/base.css).
// The 23/10 "chain only inside pwa-standalone" gate is RETIRED: the device
// bug reproduced in plain Safari browser mode, so the chain is the shell's
// general ladder (100lvh is a no-op where the large and dynamic viewports
// agree — desktop).

const cwd = process.cwd();

function read(relativePath: string): string {
  return readFileSync(resolve(cwd, relativePath), 'utf8');
}

const baseCss = read('src/styles/base.css');
const shellCss = read('src/components/layout/app-shell.css');
const navCss = read('src/components/layout/bottom-nav.css');
const mainTsx = read('src/main.tsx');
const publisher = read('src/lib/ios-standalone-viewport.ts');

/* The `.app` base rule owns the chain now (no class/media gate). */
const appRule = shellCss.match(/^\.app\s*\{[^}]*\}/m)?.[0] ?? '';

describe('SIL-1537 shell-height recipe (Safari iPhone bottom-gap)', () => {
  it('unifies the canvas: html, body AND #root paint the same page token', () => {
    expect(baseCss).toMatch(/html,\s*body,\s*#root\s*\{\s*background:\s*var\(--bg\);\s*\}/);
    // The driver-mode :has() mirrors keep #root in the same tone family.
    expect(navCss).toMatch(/#root:has\(\.app\.is-driver\)\s*\{\s*background:\s*var\(--surface\);\s*\}/);
    expect(navCss).toMatch(/#root:has\(\.app\.is-driver \.driver-task-screen\)\s*\{\s*background:\s*var\(--surface-2\);\s*\}/);
  });

  it('grows the shell through the min-height chain ending at 100lvh / --app-height', () => {
    expect(appRule, '.app base rule exists').not.toBe('');
    // Recipe step (2), in order: 100vh → 100dvh → 100lvh → var(--app-height,
    // 100lvh). lvh is the LAST rung — the one that reaches past the Safari
    // safe-area reserve — with the JS measurement overriding it only when
    // the visual viewport actually diverges.
    expect(appRule).toMatch(
      /min-height:\s*100vh;\s*min-height:\s*100dvh;\s*min-height:\s*100lvh;\s*min-height:\s*var\(--app-height,\s*100lvh\);/,
    );
    expect(appRule).toMatch(
      /grid-template-rows:\s*100vh;\s*grid-template-rows:\s*100dvh;\s*grid-template-rows:\s*100lvh;\s*grid-template-rows:\s*var\(--app-height,\s*100lvh\);/,
    );
    // height goes auto so min-height/track own the size — a fixed dvh height
    // would fight the chain when --app-height lands below it.
    expect(appRule).toMatch(/height:\s*auto;/);
  });

  it('keeps the chain UN-gated — plain Safari browser mode must receive it', () => {
    // The standalone-only gate is retired (SIL-1537 reproduced in plain
    // Safari): nothing may re-scop the shell growth behind pwa-standalone or
    // the display-mode media query. The standalone-only body::after strip
    // (step 5) lives in base.css and is pinned below.
    expect(shellCss).not.toMatch(/html\.pwa-standalone/);
    expect(shellCss).not.toMatch(/display-mode:\s*standalone/);
  });

  it('lets the main column stretch to the track instead of re-imposing dvh', () => {
    expect(shellCss).toMatch(/\.app-main\s*\{[^}]*height:\s*auto;/);
    expect(shellCss).not.toMatch(/\.app-main\s*\{[^}]*height:\s*100(?:dvh|vh)/);
  });

  it('keeps the driver shell from re-shortening via a competing min-height', () => {
    // `.app.is-driver { min-height: 100% }` out-specifies the `.app` chain
    // (0,2,0 vs 0,1,0) and would re-open the band on every driver screen.
    expect(navCss).not.toMatch(/\.app\.is-driver\s*\{[^}]*min-height:/);
  });

  it('ships a standalone-only, app-toned fallback strip under the bottom nav', () => {
    expect(baseCss).toMatch(/html\.pwa-standalone body::after\s*\{[\s\S]*?height:\s*env\(safe-area-inset-bottom,\s*0px\);/);
    expect(baseCss).toMatch(/html\.pwa-standalone body::after\s*\{[\s\S]*?background:\s*inherit;/);
    expect(baseCss).toMatch(/html\.pwa-standalone body::after\s*\{[\s\S]*?z-index:\s*calc\(var\(--z-sticky,\s*100\) - 1\);/);
    expect(baseCss).toMatch(/html\.pwa-standalone body::after\s*\{[\s\S]*?pointer-events:\s*none;/);
    // Belt-and-braces form, standalone-only (recipe step 5).
    expect(baseCss).toMatch(/@media all and \(display-mode: standalone\)\s*\{\s*body::after\s*\{/);
  });

  it('publishes --app-height from visualViewport and re-measures on resume', () => {
    expect(mainTsx).toContain('installStandaloneViewportHeight()');
    // Recipe step (4): pageshow AND app-resume re-measure — WebKit reports a
    // stale viewport after switching apps.
    expect(publisher).toContain("win.addEventListener('pageshow', update)");
    expect(publisher).toContain("win.document?.addEventListener('visibilitychange', update)");
  });
});
