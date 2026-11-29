import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Owner ruling 29/11 (SIL-1437 → this file's SIL-1438 sweep) — the shared
// scroll-hint overlay (right-edge fade + 'Kéo ngang' chip) is RETIRED
// app-wide: the owner dislikes the pattern everywhere. The shared sheet died
// with its last adopter (styles/scroll-hint.css deleted); every lane keeps its
// own overflow law — the lanes were always the scroll containers, the overlay
// was presentation-only. This pin keeps the pattern from coming back.
const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
/** Exact class tokens `scroll-hint` / `scroll-hint__lane`, never the page-local
 *  text hints (`.shipment-debit-scroll-hint`, `.shipment-container-ledger__scroll-hint`)
 *  which are a different, kept affordance. */
const ADOPTION = /(^|[^\w-])scroll-hint(__lane)?(?![\w-])/;

describe('scroll-hint pattern retired (owner ruling 29/11, SIL-1438)', () => {
  it('the shared sheet is deleted and never imported', () => {
    expect(existsSync(resolve(process.cwd(), 'src/styles/scroll-hint.css'))).toBe(false);
    expect(read('src/index.css')).not.toMatch(ADOPTION);
  });

  it('no surface adopts the shared host/lane classes', () => {
    for (const surface of [
      'src/pages/accounting/AccountingDebitClosePage.board.tsx',
      'src/pages/accounting/AccountingDebitClosePage.rounds.tsx',
      'src/pages/TimesheetGridPage.tsx',
      'src/features/shipments/debit/DebitLotSettlementSummary.tsx',
    ]) {
      expect(read(surface), surface).not.toMatch(ADOPTION);
    }
    // The /config/freight-rate-terms binding keyed off CrudTable structure in
    // the deleted sheet — CrudTable itself never carried the pattern.
    expect(read('src/components/config/CrudTable.tsx')).not.toMatch(ADOPTION);
  });

  it('every retired lane keeps its own overflow behavior', () => {
    // /accounting/chot-debit rail: the wrap scrolls below the 1184px clip
    // floor and clips above it (SIL-1177/SIL-1278 law, container query on the
    // .debit-board__hint-host box).
    const debit = read('src/pages/accounting/AccountingDebitClosePage.css');
    expect(debit).toMatch(/\.debit-board__wrap\s*\{[^}]*overflow-x:\s*auto/);
    expect(debit).toMatch(/@media \(min-width: 1184px\)\s*\{\s*\.debit-board__wrap\s*\{\s*overflow-x:\s*clip/);
    expect(debit).toMatch(/@container debit-board \(max-width:\s*1087\.98px\)/);
    // /timesheet grid + /config/freight-rate-terms: the record-table wraps
    // keep their own rules in styles/record-table.css.
    const record = read('src/styles/record-table.css');
    expect(record).toMatch(/\.record-table-wrap\s*\{[^}]*overflow/);
    expect(record).toMatch(/\.record-table-wrap--scroll\s*\{[^}]*overflow/);
    // /shipments debit settlement lane: its scroll box + 240px cap are its own.
    const ship = read('src/pages/ShipmentDebitPage.css');
    expect(ship).toMatch(/\.debit-settlement-band__lane\s*\{[^}]*overflow:\s*auto/);
    expect(ship).toMatch(/max-height:\s*240px/);
  });

  it('kept affordance: the page-local text hints stay plain text, never a chip (QA G2 quan sát .shipment-debit-scroll-hint ở 900px)', () => {
    // QA fail #12820 noted .shipment-debit-scroll-hint at 900px — that is the
    // page-local TEXT hint ('Bảng cuộn ngang…'), the different affordance the
    // ticket explicitly keeps ('không thuộc phạm vi ticket này'). It must
    // never grow the retired chip wording back.
    const ship = read('src/pages/ShipmentDebitPage.tsx');
    const hintLine = ship.match(/<p className="shipment-debit-scroll-hint">([^<]*)<\/p>/)?.[1] ?? '';
    expect(hintLine).toContain('Bảng cuộn ngang');
    expect(hintLine).not.toContain('Kéo ngang');
    const ledger = read('src/features/shipments/detail/ShipmentContainerLedger.tsx');
    const ledgerHint = ledger.match(/<p className="shipment-container-ledger__scroll-hint">([^<]*)<\/p>/)?.[1] ?? '';
    expect(ledgerHint).toContain('Cuộn ngang');
    expect(ledgerHint).not.toContain('Kéo ngang');
  });
});
