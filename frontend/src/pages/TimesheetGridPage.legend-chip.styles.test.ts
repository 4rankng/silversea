import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1431 — legend dạng chip CSS-only: rule nền .ts-legend span (NGOÀI mọi
// media query) mang nền surface + viền line + radius 8px + padding 2px 10px.
// DOM/text legend là hợp đồng QA (TimesheetGridPage.test.tsx pin chuỗi) — chỉ
// CSS được đổi. TimesheetGridPage.styles.test.ts (hợp đồng SIL-1299: media
// block ≥769px chỉ chứa luật nowrap, gap 8px 16px) giữ nguyên KHÔNG sửa — pin
// này sống file riêng để hợp đồng cũ không bị đụng.
const css = readFileSync(resolve(process.cwd(), 'src/pages/TimesheetGridPage.css'), 'utf8');

describe('TimesheetGridPage — legend chip CSS-only (SIL-1431)', () => {
  it('rule nền .ts-legend span mang chip surface/line/radius 8px/padding 2px 10px', () => {
    // Lần xuất hiện ĐẦU của rule là rule nền (nằm trước media block SIL-1299) —
    // chip chui vào media hoặc bỏ nền là đỏ ngay.
    const match = css.match(/\.ts-legend span \{([^}]*)\}/);
    expect(match, 'expected a base .ts-legend span rule').toBeTruthy();
    const body = match![1];
    expect(body).toMatch(/background:\s*var\(--surface\)/);
    expect(body).toMatch(/border:\s*1px solid var\(--line\)/);
    expect(body).toMatch(/border-radius:\s*8px/);
    expect(body).toMatch(/padding:\s*2px 10px/);
  });
});
