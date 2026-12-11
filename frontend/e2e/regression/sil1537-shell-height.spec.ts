/**
 * SIL-1537 — shell geometry + tone sync @390×844 (iPhone 14 viewport).
 *
 * Bug gốc (ảnh QA 11/12, build 2cb7129c): trên Safari iPhone, thanh điều
 * hướng đáy (Hành trình / Thu nhập / Kỷ luật / Tài khoản) không chạm đáy —
 * dưới thanh là dải xám ~34px (đúng vùng home indicator); Chrome cùng máy
 * không bị. Desktop không tái hiện (env(safe-area-inset-bottom) = 0 trên
 * CDP) nên phần nhánh 100lvh / --app-height chỉ Safari mới ăn được pin bởi
 * styles law (src/styles/ios-gap.styles.test.ts). Spec này pin phần runtime
 * chơi được trên CDP:
 *   1. shell `.app` lấp kín viewport 390×844 (không còn shortfall dvh);
 *   2. thanh điều hướng chạm đáy viewport;
 *   3. canvas chain (html/body/#root) cùng tone với nền thanh — dải nào lộ
 *      ra cũng đọc màu app, không bao giờ xám ngoại lai.
 *
 * Chạy local: `pnpm reg:local` (stack `make dev`), tài khoản laixe.
 */
import { test, expect } from '@playwright/test';
import { appReady, authedPage, shot } from './helpers';

test.describe.configure({ mode: 'serial' });

test('TC-SIL1537-001: shell lấp kín 390×844, thanh điều hướng chạm đáy, canvas cùng tone', async ({ browser }) => {
  const auth = await authedPage(browser, 'laixe', { viewport: { width: 390, height: 844 } });
  try {
    await appReady(auth.page, '/my-trips');
    await expect(auth.page.locator('.bottom-nav')).toBeVisible();

    // 1. The shell fills the phone viewport — no 100dvh shortfall band.
    const appBox = await auth.page.locator('#root .app').boundingBox();
    expect(appBox, '.app shell renders').not.toBeNull();
    expect(appBox?.height ?? 0).toBeGreaterThanOrEqual(843);

    // 2. The driver bar touches the viewport bottom edge.
    const navBox = await auth.page.locator('.bottom-nav').boundingBox();
    expect(navBox, '.bottom-nav renders').not.toBeNull();
    expect((navBox?.y ?? 0) + (navBox?.height ?? 0)).toBeGreaterThanOrEqual(843);
    expect((navBox?.y ?? 0) + (navBox?.height ?? 0)).toBeLessThanOrEqual(845);

    // 3. Tone sync: every canvas layer paints the bar's token — a revealed
    //    strip must read as the app surface, never a foreign gray.
    const tones = await auth.page.evaluate(() => {
      const bg = (el: Element | null) => (el ? getComputedStyle(el).backgroundColor : '');
      return {
        html: bg(document.documentElement),
        body: bg(document.body),
        root: bg(document.getElementById('root')),
        nav: bg(document.querySelector('.bottom-nav')),
      };
    });
    expect(tones.nav, 'the bar has an opaque fill').not.toBe('');
    expect(tones.html).toBe(tones.nav);
    expect(tones.body).toBe(tones.nav);
    expect(tones.root).toBe(tones.nav);

    await shot(auth.page, 'sil1537-shell-390x844');
  } finally {
    await auth.close();
  }
});
