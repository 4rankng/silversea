import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// SIL-1501 (EXP-03) — browser print of the customer statement must carry the
// FULL ledger. The ≤1023px customer shell is a fixed 100dvh flex column whose
// content column scrolls; print used to clip that scrollport to one viewport
// (summary + first follow-up cards) and lose every transaction row — receipt
// refs and running balance included — below the fold.
describe('SIL-1501 — statement browser print paginates the whole ledger', () => {
  const shell = readFileSync('src/pages/portal/CustomerPortalLayout.css', 'utf8');
  const pages = readFileSync('src/pages/portal/PortalPages.css', 'utf8');
  const base = readFileSync('src/styles/base.css', 'utf8');
  const shellPrint = shell.slice(shell.indexOf('@media print'));
  const pagesPrint = pages.slice(pages.lastIndexOf('@media print'));
  const basePrint = base.slice(base.indexOf('@media print'));

  it('un-clips the app-root chain (html/body/#root) for print', () => {
    // QA-2 root cause: the shell-owns-scrolling root keeps 100% height +
    // overflow:hidden ("app root giữ 844px + hidden overflow") — overriding the
    // customer shell alone is NOT enough; the whole root chain must return to
    // normal flow for print pagination.
    expect(basePrint).toMatch(/html:has\(\.portal-ledger\),[\s\S]*?html:has\(\.portal-ledger\)\s+body,[\s\S]*?html:has\(\.portal-ledger\)\s+#root\s*\{[^}]*height:\s*auto;[^}]*overflow:\s*visible;/);
  });

  it('un-clips the 100dvh customer shell scrollport for print', () => {
    // The scrollport clip is the defect class: a fixed-height overflow scroller
    // prints only its visible box.
    expect(shellPrint).toMatch(
      /body:has\(\.portal-ledger\)\s+\.customer-shell__content\s*\{[^}]*overflow:\s*visible;/,
    );
    expect(shellPrint).toMatch(
      /body:has\(\.portal-ledger\)\s+\.customer-shell\s*\{[^}]*height:\s*auto;/,
    );
  });

  it('keeps navigation chrome off the paper', () => {
    for (const chrome of [
      '.customer-shell__sidebar',
      '.customer-shell__mobile-header',
      '.customer-shell__desktop-topbar',
      '.customer-shell__bottom-nav',
    ]) {
      expect(shellPrint).toContain(chrome);
    }
    expect(shellPrint).toMatch(/\.customer-shell__bottom-nav[^{]*\{[^}]*display:\s*none;/);
  });

  it('drops the filter form and follow-up cards but keeps the applied-period label and the ledger rows', () => {
    // The form holds the date inputs + Áp dụng kỳ/XLSX/PDF actions — screen
    // chrome; the kỳ label lives in .portal-panel__heading and stays. The
    // "Cần theo dõi" cards are the screen tracking aid (QA-2 verified print
    // layout: đối chiếu + Chi tiết giao dịch only).
    expect(pagesPrint).toMatch(/body:has\(\.portal-ledger\)\s+\.portal-panel\s+form\s*\{[^}]*display:\s*none;/);
    expect(pagesPrint).toMatch(/body:has\(\.portal-ledger\)\s+\.portal-due-list\s*\{[^}]*display:\s*none;/);
    // Rows print whole (receipt ref + running balance ride the row).
    expect(pagesPrint).toMatch(/\.record-table\s+tbody\s+tr[^{]*\{[^}]*break-inside:\s*avoid;/);
    // Sticky thead carries a screen scrollport offset that must not survive
    // into pagination.
    expect(pagesPrint).toMatch(/\.record-table\s+thead\s+th\s*\{[^}]*position:\s*static;/);
  });

  it('never hides the statement ledger in print', () => {
    // The shared record table must not grow a print-hide (the LedgerRecordList
    // display:none trap) — that is the same defect class this fix removes.
    // The lookbehind skips `.portal-ledger` inside `body:has(...)`, which only
    // scopes rules and never hides the ledger itself.
    expect(pagesPrint).not.toMatch(/(?<!\()\b\.portal-ledger\b[^{]*\{[^}]*display:\s*none/);
    const recordTable = readFileSync('src/styles/record-table.css', 'utf8');
    const printIdx = recordTable.indexOf('@media print');
    if (printIdx !== -1) {
      expect(recordTable.slice(printIdx)).not.toMatch(/\.record-table[^{]*\{[^}]*display:\s*none/);
    }
  });
});
