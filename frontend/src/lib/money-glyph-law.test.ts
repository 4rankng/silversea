import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// SIL-1413 (id 1813) supersession 2026-11-29: ₫ là ký hiệu VND duy nhất —
// the owner ruling makes ₫ the ONLY VND currency symbol (never mix đ and ₫).
// This scan bans the rendered misuse shapes app-wide: label parens
// (VND)/(VNĐ)/(đ) and unit parens (đ/lít)-style, spaced or glued number
// suffixes (`200.000 đ`, `} đ`, `999…đ`), JSX unit-span faces (`>đ<`,
// `> đ<`), money-input `prefix="đ"`/`suffix="đ"` props, slash units
// (đ/lít, VNĐ/lít), compact `trđ`, and bare VND/VNĐ money-words in code.
//
// Rule-local discipline (learned from money-zero-suppression-law.test.ts):
// - comments are stripped before matching, so historical prose ("fake 0 đ",
//   "integer VND") never trips the law;
// - the shapes are glyph-exact: ` đ` must NOT be followed by a letter, so
//   Vietnamese words (đã, được, đồng, đường…) are invisible to the scan;
// - the timesheet day-code map (`'đ': 'Đ'`, a weekday symbol, not money) is
//   structurally out of reach: the string-unit shape requires ` đ` or `đ/`,
//   never a bare quoted `đ`;
// - wire tokens survive legally: `currency: 'VND'` API literals (quote-bound,
//   no leading space) and identifiers like `formatVND` (letter-bound);
// - frontend/src/lib/csv.ts keeps `đ` only inside input-parse char-classes.
//
// Tests (*.test.tsx?) are NOT scanned: they carry intentional old-face ban
// regexes (`not.toMatch(/VND|VNĐ|đ\b/)` in DebitLotSettlementSummary.test.tsx
// and DashboardPage.styles.test.ts), historical quotes in `it(...)` titles,
// and NumberField's paste-noise fixture (`'  1.234.567đ '` simulates what a
// user pastes; the field strips it). Their rendered-face pins are enforced by
// their own suites.

const ROOT = join(process.cwd(), 'src');

function walk(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (!/(^|\/)(tests?|__tests__|untitled-ui)$/.test(entry)) walk(full, files);
    } else if (/\.(tsx|ts)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      files.push(full);
    }
  }
  return files;
}

// Drop // and /* */ comments while keeping every string/template byte (the
// banned faces live inside strings and JSX text).
function stripComments(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      while (i < n && source[i] !== '\n') i++;
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = source[i];
        if (c === '\\') {
          out += c + (source[i + 1] ?? '');
          i += 2;
          continue;
        }
        out += c;
        i++;
        if (c === quote) break;
      }
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

const BANNED: Array<[RegExp, string]> = [
  // (VND) (VNĐ) and the slash-unit forms (VND/lít) (VNĐ/tháng)
  [/\((?:VND|VNĐ)(?:\/[^)\n]*)?\)/u, 'label (VND)/(VNĐ)'],
  // (đ) and unit-paren forms (đ/lít) (đ/tháng) (đ/trạm) — never (đã …):
  // the glyph must be followed by "/" or ")".
  [/\(đ(?:\/[^)\n]*)?\)/u, 'label (đ) / (đ/…) unit'],
  // spaced or glued suffix after a digit/closing bracket: 200.000 đ, } đ,
  // ) đ, formatMoney(x)} đ/lít, 999.999.999đ. Letter lookahead keeps
  // đ-words (1 đợt, 0 đồng) out.
  [/[\d)\]}] ?đ(?![\p{L}\p{N}])/u, 'number/expression suffix đ'],
  // quoted unit face (' đ', " đ") or a quoted đ-unit (placeholder "đ/lít").
  // A bare quoted 'đ' (timesheet day code) is NOT matched.
  [/["'`](?:[ \t]đ(?![\p{L}\p{N}])|đ\/)/u, 'string unit đ'],
  // JSX unit-span text: >đ</span>, > đ<
  [/>[ \t]*đ(?![\p{L}\p{N}])/u, 'JSX unit span đ'],
  // money-input unit props
  [/(?:prefix|suffix)\s*=\s*["']đ["']/u, 'prefix/suffix="đ"'],
  // slash units outside parens: đ/lít label text, VNĐ/lít
  [/(?:VND|VNĐ)\//u, 'VNĐ/VND slash unit'],
  // compact glued unit
  [/trđ/u, 'compact trđ'],
  // bare VND/VNĐ money-word: "số nguyên VND", "1 tỷ VND.", "VNĐ trên lít".
  // formatVND / currency: 'VND' never match (letter- or quote-bound).
  [/\s(?:VND|VNĐ)(?![\p{L}\p{N}])/u, 'VND/VNĐ token'],
];

describe('money glyph law (SIL-1413 id 1813 — ₫ là ký hiệu VND duy nhất)', () => {
  it('no rendered surface prints a đ/VNĐ/VND currency face', () => {
    const offenders: string[] = [];
    for (const file of walk(ROOT)) {
      const rel = file.replace(ROOT, 'src');
      const code = stripComments(readFileSync(file, 'utf8'));
      const lines = code.split('\n');
      lines.forEach((line, index) => {
        for (const [pattern, shape] of BANNED) {
          if (pattern.test(line)) offenders.push(`${rel}:${index + 1} [${shape}] ${line.trim().slice(0, 100)}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
