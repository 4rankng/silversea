/**
 * SIL-1520 — route-level loading surface: the app-wide Suspense/auth fallback
 * ('Đang tải…') must ride an OPAQUE bounded panel — never bare spinner text on
 * the sage canvas — matching the SIL-1497 loading-frame law
 * (.ops-query-feedback: surface fill + 1px boundary). Label stays on the
 * data-dense --text-body-size scale; owner ruling 29/11 abolished the 16px
 * input / 44px target sizing. Pins the LAW in source per house convention
 * (wallet-loading-surface.test.ts, OpsOrdersPage.sil1377-row-surface.styles).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const app = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');

function pageLoaderBody(): string {
  const start = app.indexOf('function PageLoader()');
  expect(start, 'PageLoader exists in App.tsx').toBeGreaterThan(-1);
  const end = app.indexOf('\n}\n', start);
  return app.slice(start, end);
}

describe('route-level loading surface (SIL-1520)', () => {
  it('the spinner+label box is an opaque bounded surface, not canvas text', () => {
    const body = pageLoaderBody();
    // Opaque fill + visible boundary, same law as .ops-query-feedback (SIL-1497).
    expect(body).toMatch(/background:\s*'var\(--surface\)'/);
    expect(body).toMatch(/border:\s*'1px/);
    expect(body).toMatch(/borderRadius:/);
  });

  it('label rides the data-dense type scale, never the abolished 16px floor', () => {
    const body = pageLoaderBody();
    expect(body).toMatch(/fontSize:\s*'var\(--text-body-size\)'/);
    expect(body).not.toMatch(/fontSize:\s*['"]?1[36]px/);
  });

  it('no route fallback bypasses the surface (every PageLoader use is the surfaced one)', () => {
    // PageLoader is the single route-level fallback; its body is the surfaced
    // box — there is no second bare spinner path in App.tsx.
    expect(app).not.toMatch(/padding: 80, gap: 10, color/);
    expect(pageLoaderBody()).toMatch(/data-page-loader="true"/);
  });
});
