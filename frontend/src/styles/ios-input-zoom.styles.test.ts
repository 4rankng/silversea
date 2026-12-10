import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * iOS input focus-zoom contract — SIL-558, SUPERSEDED by the owner density
 * ruling 2026-11-29 (design-guidelines §5): "I don't fucking care about zoom,
 * mobile design must be data dense 11px 12px". The touch bands still route
 * every shared field face through `--control-zoom-safe-font-size`, but the
 * token now computes the DENSE 12px control size — field text follows the
 * operational scale and iOS focus-zoom is accepted. These pins keep every
 * shared field face on that one token.
 *
 * 2026-12-10 viewport ruling (acbe14eb, owner): zoom-on-focus is blocked at
 * the meta level (`maximum-scale=1`) while pinch zoom stays available (no
 * `user-scalable=no` — deliberate, iOS Safari keeps pinch, Lighthouse-clean).
 * SIL-557's lock-free viewport is superseded; the dense 12px token remains
 * the one shared field face.
 */
const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('iOS input focus-zoom floor (SIL-558, superseded by the 2026-11-29 density ruling)', () => {
  it('defines the dense 12px zoom-safe field token (16px floor rejected)', () => {
    expect(read('src/styles/tokens.css')).toMatch(
      /--control-zoom-safe-font-size:\s*12px;/,
    );
    expect(read('src/styles/tokens.css')).not.toMatch(
      /--control-zoom-safe-font-size:\s*16px;/,
    );
  });

  it('maps the touch control-field band to the zoom-safe token', () => {
    const tokens = read('src/styles/tokens.css');
    const band = tokens.match(
      /@media \(max-width: 640px\), \(pointer: coarse\) \{\s*:root \{\s*--control-field-font-size:[^}]+\}\s*\}/,
    )?.[0] ?? '';
    expect(band, 'touch --control-field-font-size band exists').not.toBe('');
    expect(band).toMatch(/--control-field-font-size:\s*var\(--control-zoom-safe-font-size\)/);
    expect(band).not.toMatch(/--text-input-touch-size/);
  });

  it('keeps the native .input touch bands on the zoom-safe token', () => {
    const responsive = read('src/styles/responsive.css');
    expect(responsive).toMatch(
      /\.input,\s*select\.input,\s*input\.input,\s*textarea\.input \{[^}]*font-size:\s*var\(--control-zoom-safe-font-size\)/,
    );
    expect(responsive).toMatch(
      /#root input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\),\s*#root select,\s*#root textarea,\s*#root \.input \{[^}]*font-size:\s*var\(--control-zoom-safe-font-size\)/,
    );
    // No responsive rule may compute a focusable field under the iOS floor.
    expect(responsive).not.toMatch(/font-size:\s*var\(--text-input-touch-size\)/);
  });

  it('keeps the UUI control-typography touch variants on the zoom-safe token', () => {
    const typography = read('src/components/untitled-ui/base/control-typography.ts');
    expect(typography).not.toMatch(/--text-input-touch-size/);
    expect((typography.match(/--control-zoom-safe-font-size/g) ?? []).length).toBeGreaterThanOrEqual(6);
  });

  it('keeps the known direct field-face rules on the zoom-safe token', () => {
    expect(read('src/components/Toolbar.css')).toMatch(
      /\.toolbar__search input \{[^}]*font-size:\s*var\(--control-zoom-safe-font-size\)/,
    );
    expect(read('src/components/Input.css')).toMatch(
      /\.input \{[^}]*font-size:\s*var\(--control-zoom-safe-font-size\)/,
    );
    expect(read('src/pages/FleetPage.css')).toMatch(
      /\.fleet-form \.input \{[^}]*font-size:\s*var\(--control-zoom-safe-font-size\)/,
    );
    expect(read('src/design-system/Pagination.css')).toMatch(
      /\.ds-pagination__jump input \{[^}]*font-size:\s*var\(--control-zoom-safe-font-size\)/,
    );
    expect(read('src/design-system/Modal.css')).toMatch(
      /\.modal__body \.field \.input:not\(textarea\) \{[^}]*font-size:\s*var\(--control-zoom-safe-font-size\)/,
    );
    expect(read('src/design-system/forms/SearchableSelect.css')).toMatch(
      /\.searchable-select__search-input \{[^}]*font-size:\s*var\(--control-zoom-safe-font-size\)/,
    );
  });

  it('viewport zoom lock is present — dense 12px token stands under it (acbe14eb, 2026-12-10)', () => {
    const html = read('index.html');
    expect(html).toMatch(/name="viewport"/);
    expect(html).toMatch(/maximum-scale=1/);
    expect(html).not.toMatch(/user-scalable/);
  });
});
