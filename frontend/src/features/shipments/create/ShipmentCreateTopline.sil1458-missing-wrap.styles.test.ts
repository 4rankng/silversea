// SIL-1458 (QA 30/11) supersedes SIL-1249's one-line hint contract and the
// QA13-12 ellipsis answer (both previously pinned in
// ShipmentCreateTopline.sil1249-hint-strip.styles.test.ts): the missing-fields
// list WRAPS to full height so every item is readable at 1440 and 390 —
// design law §4 no-truncation (clip/ellipsis on the enumeration are banned;
// owner no-truncate ruling 29/11). Trade-off recorded on the ticket: a
// many-container form's list grows the topline to its real height instead of
// hiding items behind a cut cue. The title attributes stay as hover copies,
// never the only way to the full list. The h-scroll strip stays banned —
// its invisible scroll edge read as lost characters (QA13-12 round 1).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/pages/clerk/ClerkShipmentCreatePage.css'), 'utf8');
const toplineSource = readFileSync(resolve(process.cwd(), 'src/features/shipments/create/ShipmentCreateTopline.tsx'), 'utf8');

function missingBlock(): string {
  const match = css.match(/\.csc-topline__missing\s*\{[^}]*\}/);
  expect(match).toBeTruthy();
  return match![0];
}

describe('SIL-1458 — missing-field list wraps, never cuts', () => {
  it('wraps to full height: no nowrap, no hidden overflow, no ellipsis on the enumeration', () => {
    const block = missingBlock();
    expect(block).toMatch(/white-space:\s*normal/);
    expect(block).not.toMatch(/white-space:\s*nowrap/);
    expect(block).not.toMatch(/overflow:\s*hidden/);
    expect(block).not.toMatch(/text-overflow/);
  });

  it('keeps the invisible scroll edge banned (QA13-12 round 1)', () => {
    const block = missingBlock();
    expect(block).not.toMatch(/overflow-x/);
    expect(css).not.toMatch(/csc-topline__missing[^}]*scrollbar/);
  });

  it('long unbreakable tokens stay inside the block (overflow-wrap)', () => {
    expect(missingBlock()).toMatch(/overflow-wrap:\s*break-word/);
  });

  it('the hint keeps its flexed inline slot beside the chip', () => {
    const block = missingBlock();
    expect(block).toMatch(/flex:\s*1 1 /);
    expect(block).toMatch(/min-width:\s*0/);
  });

  it('the title attribute carries the full missing-field list verbatim', () => {
    expect(toplineSource).toMatch(/title=\{`Còn thiếu: \$\{missingLabels\.join\(', '\)\}`\}/);
  });

  it('the required chip keeps the same full list as its tooltip', () => {
    // Hover copy on the chip is an EXTRA way to the list (SIL-1458 keeps it);
    // the wrapping enumeration below is the primary, always-visible one.
    expect(toplineSource).toMatch(/className="csc-topline__progress"\s+title=\{missingLabels\.length > 0 \? `Còn thiếu: \$\{missingLabels\.join\(', '\)\}` : undefined\}/);
  });
});
