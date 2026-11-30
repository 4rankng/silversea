import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(resolve(process.cwd(), 'src', path), 'utf8');

describe('QA-AUDIT-UI-22 numeric identity values', () => {
  it('keeps money cells on one line without clipping — numeric cells are atomic', () => {
    const css = read('styles/record-table.css');
    const rule = css.match(/\.record-table \.num\s*\{([^}]*)\}/)?.[1];
    expect(rule).toBeDefined();
    expect(rule).toMatch(/white-space:\s*nowrap/);
    expect(rule).toMatch(/overflow-wrap:\s*normal/);
    expect(rule).not.toMatch(/ellipsis|overflow:\s*hidden|max-width/);
    const page = read('pages/AccountingInvoiceTrackingPage.css');
    // SIL-873 (CR-009.2): .ivt-stack__sub is the sub-fact lines rendered
    // under an amount cell, not the value itself. Its nowrap was the board's
    // min-content engine ('LOGCOM · 2300975219' alone measured the KH&Lô cell
    // at 357px), pushing the auto board past its wrapper at 1440 and clipping
    // Tiến độ xử lý — sub facts wrap like every other data line now, while the
    // numeric value itself stays pinned by the .num law above. Still never clipped.
    const stack = page.match(/\.ivt-stack__sub\s*\{([^}]*)\}/)?.[1];
    expect(stack).toBeDefined();
    expect(stack).not.toMatch(/white-space:\s*nowrap/);
    expect(stack).not.toMatch(/ellipsis|overflow:\s*hidden|max-width/);
  });

  // The source-level pin above held while PRODUCTION broke: a page-level rule
  // (higher specificity than the shared law) re-allowed wrapping on the two
  // amount cells, and minification/chunk-splitting meant the built sheets were
  // the only place the conflict was visible. This contract reads the BUILT
  // assets: the shared law must survive minification, and NO rule in the
  // page's emitted CSS may set a numeric cell to anything but nowrap.
  it('the production bundle holds the numeric law on the amount cells', () => {
    const distAssets = resolve(process.cwd(), 'dist/assets');
    if (!existsSync(distAssets)) {
      throw new Error('dist/assets missing — run `pnpm --dir frontend build` first; this contract pins the production CSS, not the source.');
    }
    const sharedChunk = readdirSync(distAssets).find((f) => f.startsWith('record-table-') && f.endsWith('.css'));
    expect(sharedChunk).toBeDefined();
    const sharedCss = readFileSync(resolve(distAssets, sharedChunk!), 'utf8');
    const numRule = sharedCss.match(/\.record-table \.num\s*\{[^}]*\}/);
    expect(numRule).toBeTruthy();
    expect(numRule![0]).toMatch(/white-space:\s*nowrap/);
    expect(numRule![0]).toMatch(/overflow-wrap:\s*normal/);

    const pageChunks = readdirSync(distAssets).filter((f) => f.startsWith('AccountingInvoiceTrackingPage') && f.endsWith('.css'));
    expect(pageChunks.length).toBeGreaterThan(0);
    for (const chunk of pageChunks) {
      const css = readFileSync(resolve(distAssets, chunk), 'utf8');
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = m[1];
        const body = m[2];
        if (/data-label=["']?(Số tiền trả|Chênh lệch)/.test(selector)) {
          // The two amount cells stay pinned: any white-space they declare must
          // be nowrap — a page rule re-allowing wrap here is the defect class
          // this contract hunts (QA-AUDIT-UI-22).
          if (/white-space:\s*(?!nowrap)/.test(body)) {
            throw new Error(`built rule un-wraps a numeric cell in ${chunk}: ${selector.trim()} { ${body.slice(0, 140)} }`);
          }
          continue;
        }
        if (/\.ivt-stack__sub/.test(selector)) {
          // SIL-873 (CR-009.2): .ivt-stack__sub is the sub-fact lines under an
          // amount cell, not the value itself — it wraps like every other data
          // line (built law mirrors the source contract above; nowrap here was
          // the min-content engine clipping Tiến độ xử lý at 1440). Never clipped.
          // SUPERSEDED for the D1 dense recipe (b901792f SIL-1412, owner-verified
          // firsthand 30/11): the dense one-line cell pins primary+sub inline
          // TOGETHER as one combined selector and the dense cell ellipsizes with
          // title — a rule re-pinning __sub ALONE is still the defect class.
          const isDenseOneLinePair = /ivt-stack__primary[^{}]*,\s*[^{}]*ivt-stack__sub/.test(selector);
          if (!isDenseOneLinePair && (/white-space:\s*nowrap/.test(body) || /ellipsis|overflow:\s*hidden|max-width/.test(body))) {
            throw new Error(`built rule re-pins .ivt-stack__sub against the SIL-873 wrap law in ${chunk}: ${selector.trim()} { ${body.slice(0, 140)} }`);
          }
        }
      }
    }
  });

  // Card 388 — the expense register's card mode carried the same class of
  // page-rule override (`.expense-register-table .num { white-space: normal }`
  // in the ≤767px band), out-specifying the shared law for money cells. The
  // built bundle must keep the law there too: any rule targeting the register's
  // numeric cells may align them, never un-wrap them. Card-mode stacking of
  // NON-numeric cells (`td { white-space: normal }`) stays legal.
  it('the production bundle holds the numeric law on the expense register cells', () => {
    const distAssets = resolve(process.cwd(), 'dist/assets');
    if (!existsSync(distAssets)) {
      throw new Error('dist/assets missing — run `pnpm --dir frontend build` first; this contract pins the production CSS, not the source.');
    }
    // The Money component itself is the law's rendering: the built `.money`
    // rule must stay a plain inline run — `display: inline-flex` (or any
    // split into sub-boxes) is the two-line-box mechanism the QA v2 staging
    // measurement traced the invoice defect to.
    const moneyChunk = readdirSync(distAssets).find((f) => f.startsWith('Money-') && f.endsWith('.css'));
    expect(moneyChunk).toBeDefined();
    const moneyCss = readFileSync(resolve(distAssets, moneyChunk!), 'utf8');
    const moneyRule = moneyCss.match(/\.money\s*\{[^}]*\}/);
    expect(moneyRule).toBeTruthy();
    expect(moneyRule![0]).not.toMatch(/inline-flex/);
    expect(moneyRule![0]).toMatch(/white-space:\s*nowrap/);

    const expenseChunks = readdirSync(distAssets).filter((f) => f.endsWith('.css') && readFileSync(resolve(distAssets, f), 'utf8').includes('.expense-register-table'));
    expect(expenseChunks.length).toBeGreaterThan(0);
    for (const chunk of expenseChunks) {
      const css = readFileSync(resolve(distAssets, chunk), 'utf8');
      // The register's amounts render inside ghost buttons; the .btn skin
      // resets white-space, so the money element must re-assert the law or a
      // narrow cell breaks the number exactly like the invoice defect.
      const moneyBtn = css.match(/\.expense-register-money\s*\{[^}]*\}/);
      expect(moneyBtn, 'the built expense chunk must carry .expense-register-money { white-space: nowrap }').toBeTruthy();
      expect(moneyBtn![0]).toMatch(/white-space:\s*nowrap/);
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = m[1];
        const body = m[2];
        if (!/\.expense-register-table\s+\.num/.test(selector) && !/\.expense-register-table\.num/.test(selector)) continue;
        if (/white-space:\s*(?!nowrap)/.test(body)) {
          throw new Error(`built rule un-wraps the expense register's numeric cells in ${chunk}: ${selector.trim()} { ${body.slice(0, 140)} }`);
        }
      }
    }
  });

  it('QA-AUDIT-UI-26 keeps semantic row ordinals whole without changing prose wrapping', () => {
    const css = read('styles/record-table.css');
    const rule = css.match(/\.record-table tbody td\[data-label=['"]STT['"]\]\s*\{([^}]*)\}/)?.[1];
    expect(rule).toBeDefined();
    expect(rule).toMatch(/white-space:\s*nowrap/);
    expect(rule).toMatch(/overflow-wrap:\s*normal/);
    expect(rule).not.toMatch(/ellipsis|overflow:\s*hidden|max-width/);
    expect(css).toMatch(/\.record-table tbody td\s*\{[^}]*white-space:\s*normal/);
    // CrudTable stays the STT authority for the config catalogs; the factories
    // board dropped its STT column by owner directive (SIL-467, 24/10).
    expect(read('components/config/CrudTable.tsx')).toContain('data-label="STT">{i + 1}');
    expect(read('pages/config/FactoriesConfigPage.tsx')).not.toContain('data-label="STT"');
  });

  it('keeps the entire value atomic without clipping, while the outer fact can wrap', () => {
    const css = read('styles/utilities.css');
    const rule = css.match(/\.data-token\s*\{([^}]*)\}/)?.[1];
    expect(rule).toBeDefined();
    expect(rule).toMatch(/white-space:\s*nowrap/);
    expect(rule).toMatch(/overflow-wrap:\s*normal/);
    expect(rule).not.toMatch(/ellipsis|overflow:\s*hidden|max-width/);
    const record = read('styles/record-table.css');
    expect(record).toMatch(/\.record-table tbody td\s*\{[^}]*white-space:\s*normal/);
  });

  it('uses the same inner boundary for customer, supplier and driver contacts', () => {
    const targets = [
      ['pages/config/CustomersConfigPage.tsx', 'c.taxCode', 'c.phone', 'c.accountantPhone', 'c.code'],
      ['pages/CustomersPage.tsx', 'c.taxCode', 'c.phone'],
      ['pages/SupplierListPage.tsx', 's.taxCode', 's.phone'],
      ['features/dispatch/catalogs/SuppliersView.tsx', 's.phone'],
      ['features/dispatch/catalogs/FleetDriversView.tsx', 'd.phone'],
      ['features/fleet/driver-card.tsx', 'd.phone'],
    ];
    for (const [path, ...values] of targets) {
      const source = read(path);
      for (const value of values) {
        expect(source, `${path}: ${value}`).toMatch(new RegExp(
          String.raw`className="[^"]*data-token[^"]*"[^>]*>\{${value.replace('.', String.raw`\.`)}(?:\}|\s*\|\|)`,
        ));
      }
    }
  });
});
