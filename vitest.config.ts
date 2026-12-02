import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const frontendRoot = fileURLToPath(new URL('./frontend', import.meta.url));

/**
 * Repo-root vitest entry — the clean-clone contract seam.
 *
 * The frontend suite's real config lives in frontend/vitest.config.ts (jsdom,
 * src/test-setup.ts, and the `@tingting/shared` → ../shared/src alias). A
 * `vitest run` invoked from the repo root never loaded it, so `@tingting/shared`
 * fell through to shared/package.json `main: dist/index.js` — a gitignored
 * build artifact absent from clean clones. Every test file whose import chain
 * touches @tingting/shared then failed at import ("Failed to resolve entry for
 * package @tingting/shared"), which on a clean clone of b2010385 failed the
 * route/access pin files whole (App.accounting-routes, App.audit-route,
 * App.chot-debit-access) and collapsed collection to the files that never
 * touch shared (2926 vs the full 8519+). Delegating to the frontend project
 * makes root-level runs (pnpm test, npx vitest run) equivalent to
 * `cd frontend && pnpm test` in any clone, built or not.
 */
export default defineConfig({
  test: {
    projects: [frontendRoot],
  },
});
