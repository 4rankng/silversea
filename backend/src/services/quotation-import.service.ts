// Card 20260922_57 — báo giá xlsx import (deterministic layout contract):
//   row1: Khách hàng | <name> | MST | <taxCode>
//   row2: Giá dầu tham chiếu | <num> | Lag Day n | <num> | Phụ phí làm tròn | <3|4>
//   then per-factory blocks: [Nhà máy | <factory>] ; [Nội dung | labels…]
//   ; Hệ số ; Tổng lít dầu/chuyến ; Giá cos ; Phụ phí (values per column).
// SIL-1152 (K5.47/K5.48): first import births a NEW frame; a re-import
// lands as a new VERSION of the khung the file names (hidden '_khung'
// marker a system export stamps) or, without a marker, of the customer's
// newest active frame — never a second 'Đang hiệu lực' khung, never a
// renamed khung, and no other frame is deleted (K5.48's one-frame-per-
// customer list is the display law, listQuotations.isActiveFrame).
// Mappings (PM-verified): km = liters ÷ norm ÷ 2 ; base = Giá cos ÷ (1+share).
import ExcelJS from 'exceljs';
import { and, desc, eq, inArray, isNull, lte } from 'drizzle-orm';
import { identityLabel, identityLabels, identityLabelKey, type MasterDataNamed } from '@tingting/shared';
import { db } from '../db';
import * as s from '../db/schema';
import { ApiError } from '../errors';
import { getQuotation, inheritPriorFrameFees } from './quotation.service';
import { releaseQuotationVersion } from './quotation-version.service';
import { resolveImportedFuelLag } from './freight-import-lag';

const GRID_LABELS = ['Hệ số', 'Tổng lít dầu/chuyến', 'Giá cos', 'Phụ phí'];

function cellText(sheet: ExcelJS.Worksheet, row: number, col: number): string {
  const value = sheet.getCell(row, col).value;
  if (value == null) return '';
  if (typeof value === 'object' && 'text' in (value as unknown as Record<string, unknown>)) {
    return String((value as unknown as { text: unknown }).text ?? '');
  }
  return String(value);
}

function cellNumber(sheet: ExcelJS.Worksheet, row: number, col: number): number | null {
  const value = sheet.getCell(row, col).value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = cellText(sheet, row, col).replace(/\./g, '').replace(/,/g, '.');
  return text ? (Number.isFinite(Number(text)) ? Number(text) : null) : null;
}
// Sheet labels → class codes. The heavy patterns accept both the old sheet
// spelling ('> 20') and the Folio-ruled '>= 20' (SIL-1474) — a system export
// writes the canonical label and a re-import must resolve it back to the same
// code (round-trip law, card 20260922_57).
export function classCodeFromLabel(label: string): string | null {
  const text = label.trim().replace(/\s+/g, ' ');
  if (/cont(ainer)?\s*20.*(>=?\s*20|nặng)/i.test(text)) return 'CONT20.HEAVY';
  if (/cont(ainer)?\s*20.*(<\s*20|nhẹ)/i.test(text)) return 'CONT20.LIGHT';
  if (/cont(ainer)?\s*40.*(>=?\s*20|nặng)/i.test(text)) return 'CONT40.HEAVY';
  if (/cont(ainer)?\s*40.*(<\s*20|nhẹ)/i.test(text)) return 'CONT40.LIGHT';
  if (/^cont(ainer)?\s*20$/i.test(text)) return 'CONT20';
  if (/^cont(ainer)?\s*40$/i.test(text)) return 'CONT40';
  const truck = text.match(/^xe\s+(.+)$/i);
  return truck ? truck[1].trim().toUpperCase() : null;
}

interface ParsedSection {
  factoryName: string;
  columns: Array<{ col: number; label: string; classCode: string | null }>;
  labelRow: Map<string, number>;
}

export interface ImportPreviewRow {
  classCode: string; classLabel: string;
  heSo: number | null; liters: number | null; giaCos: number | null;
  /** True when the sheet's Giá cos cell is genuinely blank (unpriced class). */
  giaCosRawEmpty?: boolean;
  basePrice: number | null; billingKmOneWay: number | null; error: string | null;
  /** Card _8: the grid's Phụ phí cell for this class — the file-carried fee
   *  amount (null when the file has no Phụ phí row for the column). */
  surcharge: number | null;
  /** Source location in the uploaded sheet (Giá cos grid row / sheet column)
   *  — row-level errors name the exact cell per the D1 ruling. */
  sourceRow: number | null; sourceCol: number | null;
}

export interface ImportPreviewRoute {
  factoryName: string; routeId: number | null; matchedRouteName: string | null;
  sharePct: number | null;
  rows: ImportPreviewRow[]; errors: string[];
}

export interface ImportPreviewSheet {
  sheet: string; customerName: string | null; customerTaxCode: string | null;
  customerId: number | null;
  baseFuelPrice: number | null; fuelLagDays: number | null;
  roundingMode: 'NONE' | 'THOUSAND' | 'TEN_THOUSAND';
  routes: ImportPreviewRoute[]; errors: string[];
}

export interface ImportPreview { sheets: ImportPreviewSheet[]; totalErrors: number; }
function parseSheet(sheet: ExcelJS.Worksheet): ImportPreviewSheet {
  const preview: ImportPreviewSheet = {
    sheet: sheet.name,
    customerId: null,
    customerName: null, customerTaxCode: null, baseFuelPrice: null,
    fuelLagDays: null, roundingMode: 'NONE',
    routes: [], errors: [],
  };
  let section: ParsedSection | null = null;
  const sections: ParsedSection[] = [];
  for (let row = 1; row <= Math.min(sheet.rowCount, 200); row += 1) {
    const first = cellText(sheet, row, 1).trim();
    if (/^khách hàng$/i.test(first) && !preview.customerName) {
      preview.customerName = cellText(sheet, row, 2).trim() || null;
      if (!preview.customerTaxCode) preview.customerTaxCode = cellText(sheet, row, 4).trim() || null;
      continue;
    }
    if (/^mst$|^mã số thuế$/i.test(first) && !preview.customerTaxCode) {
      preview.customerTaxCode = cellText(sheet, row, 2).trim() || null;
      continue;
    }
    if (/giá dầu tham chiếu/i.test(first) && preview.baseFuelPrice == null) {
      preview.baseFuelPrice = cellNumber(sheet, row, 2);
      preview.fuelLagDays = cellNumber(sheet, row, 4);
      const rounding = cellText(sheet, row, 6);
      if (/4/.test(rounding)) preview.roundingMode = 'TEN_THOUSAND';
      else if (/3/.test(rounding)) preview.roundingMode = 'THOUSAND';
      continue;
    }
    if (/^nhà máy$/i.test(first) && cellText(sheet, row, 2).trim()) {
      if (section) sections.push(section);
      section = { factoryName: cellText(sheet, row, 2).trim(), columns: [], labelRow: new Map() };
      continue;
    }
    if (/^nội dung$/i.test(first) && section) {
      for (let col = 2; col <= Math.min(sheet.columnCount, 40); col += 1) {
        const label = cellText(sheet, row, col).trim();
        if (label) section.columns.push({ col, label, classCode: classCodeFromLabel(label) });
      }
      continue;
    }
    if (section && GRID_LABELS.includes(first)) section.labelRow.set(first, row);
  }
  if (section) sections.push(section);

  for (const parsed of sections) {
    const route: ImportPreviewRoute = {
      factoryName: parsed.factoryName, routeId: null, matchedRouteName: null, sharePct: null, rows: [], errors: [],
    };
    for (const column of parsed.columns) {
      if (column.classCode == null) {
        route.errors.push(`Cột "${column.label}" không nhận diện được hạng phương tiện.`);
        continue;
      }
      const heSo = parsed.labelRow.has('Hệ số')
        ? cellNumber(sheet, parsed.labelRow.get('Hệ số')!, column.col) : null;
      const liters = parsed.labelRow.has('Tổng lít dầu/chuyến')
        ? cellNumber(sheet, parsed.labelRow.get('Tổng lít dầu/chuyến')!, column.col) : null;
      const giaCosRow = parsed.labelRow.get('Giá cos');
      const giaCosRawText = giaCosRow != null ? cellText(sheet, giaCosRow, column.col).trim() : '';
      const giaCosRawEmpty = giaCosRow != null && giaCosRawText === '';
      const giaCos = giaCosRow != null
        ? cellNumber(sheet, giaCosRow, column.col) : null;
      // Card _8: the grid's Phụ phí row carries the file's per-class fee
      // amounts — the only fee data real customer files embed.
      const surcharge = parsed.labelRow.has('Phụ phí')
        ? cellNumber(sheet, parsed.labelRow.get('Phụ phí')!, column.col) : null;
      route.rows.push({
        classCode: column.classCode, classLabel: column.label,
        heSo, liters, giaCos, giaCosRawEmpty, basePrice: null, billingKmOneWay: null, error: null,
        surcharge,
        sourceRow: giaCosRow ?? null, sourceCol: column.col,
      });
    }
    preview.routes.push(route);
  }
  return preview;
}
async function loadQuotationWorkbook(buffer: Buffer): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  } catch {
    throw new ApiError(400, 'Tệp XLSX không hợp lệ hoặc đã bị hỏng.');
  }
  return workbook;
}

/** SIL-1152: parse the hidden '_khung' sheet a system export stamps with its
 *  frame id (round-trip identity — the re-import must land as a new version
 *  of the exported khung). Any non-positive-integer cell reads as "no
 *  marker": customer files and pre-marker exports keep the newest-active
 *  fallback. */
function readQuotationFrameMarker(workbook: ExcelJS.Workbook): number | null {
  const marker = workbook.getWorksheet('_khung');
  if (!marker) return null;
  const raw = marker.getCell('A1').value;
  const id = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** Only visible sheets carry quotation data — the '_khung' identity marker
 *  (and any hidden helper sheet inside a customer's workbook) must never
 *  surface as a preview sheet full of junk errors. */
function visibleQuotationSheets(workbook: ExcelJS.Workbook): ExcelJS.Worksheet[] {
  return workbook.worksheets.filter((sheet) =>
    sheet.state !== 'hidden' && sheet.state !== 'veryHidden'
    && sheet.rowCount > 0 && sheet.columnCount > 0);
}

export async function previewQuotationImport(buffer: Buffer): Promise<ImportPreview> {
  const workbook = await loadQuotationWorkbook(buffer);
  const previews: ImportPreviewSheet[] = [];
  for (const sheet of visibleQuotationSheets(workbook)) {
    previews.push(await enrichPreview(parseSheet(sheet)));
  }
  const totalErrors = previews.reduce((sum, sheet) => (
    sum + sheet.errors.length
    + sheet.routes.reduce((inner, route) => inner + route.errors.length
      + route.rows.filter((row) => row.error != null).length, 0)
  ), 0);
  return { sheets: previews, totalErrors };
}
type NameMatch<T> = { kind: 'match'; entry: T } | { kind: 'ambiguous'; candidates: T[] };

/**
 * SIL-1511 — name matching must never bind a same-name sibling by position.
 * The old matcher took the FIRST normalized/substring hit, so a sheet naming
 * 'KCN Đồng Văn' landed on whichever of the Hà Nam / Ninh Bình routes the
 * query returned first and the price bound to the wrong route-id. Now a hit
 * resolves only while it is UNIQUE (exact name/shortName first, then the
 * ≥3-char substring tier); an ambiguous hit is refused with the candidates
 * named under the shared identity-label law, so the operator disambiguates
 * explicitly instead of guessing.
 */
export function matchByName<T extends MasterDataNamed>(target: string | null, pool: readonly T[]): NameMatch<T> | null {
  if (!target) return null;
  const wanted = identityLabelKey(target);
  const exact = pool.filter((entry) => identityLabelKey(entry.name) === wanted
    || (entry.shortName != null && identityLabelKey(entry.shortName) === wanted));
  const hits = exact.length > 0 ? exact : (wanted.length >= 3
    ? pool.filter((entry) => identityLabelKey(entry.name).includes(wanted)
      || (entry.shortName != null && identityLabelKey(entry.shortName).includes(wanted)))
    : []);
  if (hits.length === 0) return null;
  if (hits.length > 1) return { kind: 'ambiguous', candidates: hits };
  return { kind: 'match', entry: hits[0]! };
}

/** D1 single source of truth (card _57, Director ruling 2026-09-24): THE one
 *  row-level validator — the preview AND the commit both call it, so an
 *  all-✓ preview can never be refused by the commit for these checks (the
 *  defect class is divergence itself). A quotation engine never invents
 *  prices: missing/null/non-numeric/non-positive liters or Giá cos is a
 *  row-level error naming the factory, the class label, the source row and
 *  column in the sheet, and the expected format — never a silent zero or
 *  skip. Returns one issue per failing check; `row` lets callers attach the
 *  message to the rendered row. */
export interface ImportRowIssue {
  row: ImportPreviewRow;
  message: string;
}

export function validateImportRows(route: ImportPreviewRoute): ImportRowIssue[] {
  const issues: ImportRowIssue[] = [];
  let pricedCount = 0;
  for (const row of route.rows) {
    // K2.22: genuinely blank Giá cos cells in system-exported quotations
    // represent unpriced vehicle classes — skip them instead of raising false
    // mapping errors. Non-empty invalid/non-positive values still error.
    if (row.giaCos == null && row.giaCosRawEmpty === true) {
      continue;
    }
    pricedCount += 1;
    const where = `${route.factoryName} · ${row.classLabel}`;
    const at = row.sourceRow != null && row.sourceCol != null
      ? ` (hàng ${row.sourceRow}, cột ${row.sourceCol})`
      : '';
    if (row.liters == null || row.liters <= 0) {
      issues.push({ row, message: `${where}${at}: thiếu hoặc sai Tổng lít dầu/chuyến — điền số lít > 0 cho từng hạng.` });
    }
    if (row.giaCos == null || row.giaCos <= 0) {
      issues.push({ row, message: `${where}${at}: thiếu hoặc sai Giá cos — điền số tiền > 0 (số, VD 1234567 hoặc 1.234.567).` });
    }
  }
  if (route.rows.length > 0 && pricedCount === 0) {
    const first = route.rows[0]!;
    issues.push({ row: first, message: `${route.factoryName}: chưa có hạng phương tiện nào có Giá cos > 0.` });
  }
  return issues;
}

/** Resolve catalog rows for a parsed sheet (customer + routes + norms). */
async function enrichPreview(preview: ImportPreviewSheet): Promise<ImportPreviewSheet> {
  const customers = await db.select({ id: s.customers.id, name: s.customers.name, shortName: s.customers.shortName, taxCode: s.customers.taxCode })
    .from(s.customers).where(isNull(s.customers.deletedAt));
  const routes = await db.select({ id: s.routes.id, name: s.routes.name, shortName: s.routes.shortName, code: s.routes.code })
    .from(s.routes).where(isNull(s.routes.deletedAt));
  const customerHit = matchByName(preview.customerName, customers);
  const customer = (customerHit?.kind === 'match' ? customerHit.entry : null)
    ?? (preview.customerTaxCode
      ? customers.find((entry) => entry.taxCode === preview.customerTaxCode) ?? null
      : null);
  if (!customer) {
    if (customerHit?.kind === 'ambiguous') {
      const labels = identityLabels(customerHit.candidates);
      preview.errors.push(`Nhiều khách hàng khớp "${preview.customerName}": ${customerHit.candidates.map((c) => labels.get(c.id)).join(' · ')} — nhập MST để phân biệt.`);
    } else {
      preview.errors.push('Không nhận diện được khách hàng trong danh mục (theo tên đầy đủ hoặc MST).');
    }
    return preview;
  }
  preview.customerName = identityLabel(customer, customers);
  preview.customerId = customer.id;
  for (const route of preview.routes) {
    const hit = matchByName(route.factoryName, routes);
    if (hit?.kind === 'ambiguous') {
      const labels = identityLabels(hit.candidates);
      route.errors.push(`Nhiều tuyến khớp "${route.factoryName}": ${hit.candidates.map((c) => labels.get(c.id)).join(' · ')} — viết đủ tên phân biệt trong file để chốt đúng tuyến.`);
      continue;
    }
    if (!hit) {
      route.errors.push(`Không tìm thấy tuyến đường cho nhà máy "${route.factoryName}".`);
      continue;
    }
    const match = hit.entry;
    route.routeId = match.id;
    route.matchedRouteName = identityLabel(match, routes);
    const [terms] = await db
      .select({ sharePct: s.freightRateTerms.sharePct })
      .from(s.freightRateTerms)
      .where(and(
        eq(s.freightRateTerms.customerId, customer.id),
        eq(s.freightRateTerms.routeId, match.id),
        isNull(s.freightRateTerms.deletedAt),
      ))
      .orderBy(desc(s.freightRateTerms.effectiveDate))
      .limit(1);
    route.sharePct = terms ? Number(terms.sharePct) : 2;
    // D1: the preview runs the SAME row validator the commit runs — a row
    // that would be refused at commit carries its row-level error here, so
    // the preview can never promise "khớp toàn bộ" over a refused row.
    for (const issue of validateImportRows(route)) {
      if (issue.row.error == null) issue.row.error = issue.message;
    }
  }
  return preview;
}
export interface CommitSheetResult {
  sheet: string; quotationId: number | null; customerName: string; errors: string[];
}

function cellWhere(factory: string, label: string): string {
  return `${factory} · ${label}`;
}

/** Derive one-way km from the liters row: km = liters ÷ norm ÷ 2.
 * Family-safe (fuel-period 500 class): the norm may live on the base class
 * row or on a weight-split sibling — resolve across the whole family.
 * Deliberately NO name matching (lead ruling 2026-09-23): a substring name
 * match silently priced one class with another class's norm — an exact-code
 * miss returns null and the route's 400 names the missing code instead. */
export async function normForBase(baseCode: string): Promise<number | null> {
  const base = baseCode.includes('.') && !/^[0-9]/.test(baseCode)
    ? baseCode.split('.')[0]
    : baseCode;
  const familyCodes = [baseCode, `${base}.LIGHT`, `${base}.HEAVY`, base]
    .filter((code, index, all) => all.indexOf(code) === index);
  const classRows = await db.select({ id: s.vehicleSizeClasses.id })
    .from(s.vehicleSizeClasses).where(inArray(s.vehicleSizeClasses.code, familyCodes));
  if (classRows.length === 0) return null;
  const [norm] = await db
    .select({ litersPerKm: s.fuelConsumptionNorms.litersPerKm })
    .from(s.fuelConsumptionNorms)
    .where(and(
      inArray(s.fuelConsumptionNorms.vehicleSizeClassId, classRows.map((row) => row.id)),
      lte(s.fuelConsumptionNorms.effectiveDate, new Date().toISOString().slice(0, 10)),
      isNull(s.fuelConsumptionNorms.deletedAt),
    ))
    .orderBy(desc(s.fuelConsumptionNorms.effectiveDate))
    .limit(1);
  return norm ? Number(norm.litersPerKm) : null;
}
/** Commit writes the customer's quotation import: a first-ever import births
 *  a NEW frame; a re-import becomes a new VERSION of the frame the file
 *  names ('_khung' marker) or, marker-less, of the customer's newest active
 *  frame (SIL-1152 — never a second 'Đang hiệu lực' khung, never a rename,
 *  no other frame deleted; fee catalog untouched per SIL-1153). Upserts
 *  freight terms + pricing rows, derives km from liters ÷ norm ÷ 2 and base
 *  prices from Giá cos ÷ (1+share). Per-sheet transactional: any error in a
 *  sheet writes NOTHING for that sheet. */
export async function commitQuotationImport(
  buffer: Buffer,
  actorId: number,
): Promise<CommitSheetResult[]> {
  // One workbook load serves both the round-trip frame marker (SIL-1152)
  // and the sheet parse — the commit never re-reads the file.
  const workbook = await loadQuotationWorkbook(buffer);
  const markerFrameId = readQuotationFrameMarker(workbook);
  const results: CommitSheetResult[] = [];
  for (const sheet of visibleQuotationSheets(workbook)) {
    const enriched = await enrichPreview(parseSheet(sheet));
    const errors: string[] = [...enriched.errors];
    for (const route of enriched.routes) {
      errors.push(...route.errors);
      // D1 single source of truth: the commit's row checks ARE the preview's
      // row checks — same function, same messages. (The norm/catalog
      // resolution below stays a commit-side backstop: the catalog can
      // change between preview and commit.)
      errors.push(...validateImportRows(route).map((issue) => issue.message));
    }
    if (errors.length > 0 || enriched.routes.length === 0) {
      results.push({ sheet: enriched.sheet, quotationId: null, customerName: enriched.customerName ?? '(không rõ khách hàng)', errors });
      continue;
    }
    const quotationId = await db.transaction(async (tx) => {
      if (!enriched.customerId) {
        throw new ApiError(400, `Không nhận diện được khách hàng cho sheet "${enriched.sheet}".`);
      }
      const today = new Date().toISOString().slice(0, 10);
      // QA R32 (BaoGia.md §2): the frame carries its own fuel-price lag. The
      // file's "Lag Day n" header is the customer's confirmation; an omitted
      // cell carries the customer×route terms forward (R31 freight-04 law —
      // never fabricate 0/confirmed). Same decision table as the per-route
      // terms below, resolved once from the first route's current terms.
      const [firstRouteTerms] = await tx
        .select({ fuelLagDays: s.freightRateTerms.fuelLagDays, fuelLagConfirmed: s.freightRateTerms.fuelLagConfirmed })
        .from(s.freightRateTerms)
        .where(and(
          eq(s.freightRateTerms.customerId, enriched.customerId),
          eq(s.freightRateTerms.routeId, enriched.routes[0]!.routeId!),
          lte(s.freightRateTerms.effectiveDate, today),
          isNull(s.freightRateTerms.deletedAt),
        ))
        .orderBy(desc(s.freightRateTerms.effectiveDate))
        .limit(1);
      const frameLag = resolveImportedFuelLag(enriched.fuelLagDays, firstRouteTerms);
      // SIL-1152 (K2.22/K5.47/K5.48) target resolution, in order:
      //   1. A valid '_khung' marker (system export) — the file NAMES the
      //      khung it came from, so THAT frame rises to the new version (QA
      //      acceptance: exporting khung 20 and re-importing bumps khung 20
      //      to v3), even when a newer stray frame exists.
      //   2. No/invalid marker (real customer files): the customer's newest
      //      active frame (effectiveDate ≤ today; updatedAt breaks same-day
      //      ties toward the frame an earlier import bumped — the same law
      //      listQuotations' isActiveFrame and inheritPriorFrameFees pin).
      //   3. Neither: a first-ever import births a new frame.
      // NO other frame is written or deleted here — K5.48's "chưa lọc chỉ
      // hiện bản mới nhất mỗi khách" is the DISPLAY law (isActiveFrame),
      // not a data law; the stray keeps its history.
      const [activeFrame] = await tx.select({ id: s.quotations.id, customerId: s.quotations.customerId })
        .from(s.quotations)
        .where(and(
          eq(s.quotations.customerId, enriched.customerId),
          isNull(s.quotations.deletedAt),
          lte(s.quotations.effectiveDate, today),
        ))
        .orderBy(desc(s.quotations.effectiveDate), desc(s.quotations.updatedAt))
        .limit(1);
      const [markerFrame] = markerFrameId != null
        ? await tx.select({ id: s.quotations.id, customerId: s.quotations.customerId })
          .from(s.quotations)
          .where(and(eq(s.quotations.id, markerFrameId), isNull(s.quotations.deletedAt)))
          .limit(1)
        : [];
      // A marker naming another customer's frame (edited/mixed-up file) is
      // ignored — the sheet's own customer row stays authoritative.
      const targetFrame = markerFrame && markerFrame.customerId === enriched.customerId
        ? markerFrame
        : activeFrame;
      const reimport = targetFrame != null;
      let frameId: number;
      if (reimport) {
        frameId = targetFrame.id;
        // templateName stays: the operator's khung name survives a re-import
        // (the IMPORT version release already records the event + date).
        await tx.update(s.quotations).set({
          effectiveDate: today,
          surchargeRoundingMode: enriched.roundingMode === 'NONE' ? 'NONE' : enriched.roundingMode,
          fuelPriceLagDays: frameLag.fuelLagDays,
          updatedAt: new Date(),
        }).where(eq(s.quotations.id, frameId));
        // SIL-1153 (K5.6/K2.22): the new version keeps the target khung's
        // own fee catalog verbatim — no fee write on a re-import at all.
        // The file's fuel-surcharge grid row is never materialized as fee
        // rows here, and operator edits between imports survive.
      } else {
        const [frame] = await tx.insert(s.quotations).values({
          customerId: enriched.customerId,
          templateName: `${enriched.sheet} (${today})`,
          effectiveDate: today,
          surchargeRoundingMode: enriched.roundingMode === 'NONE' ? 'NONE' : enriched.roundingMode,
          fuelPriceLagDays: frameLag.fuelLagDays,
        }).returning({ id: s.quotations.id });
        frameId = frame.id;
      }
      // Card _8 (Director ruling, 2026-09-25) + SIL-1153 (K5.6/K2.22): the
      // file's Phụ phí grid row seeds the fee catalog ONLY on a FIRST-EVER
      // import (real customer files carry their fee data nowhere else). A
      // re-import keeps the target khung's catalog verbatim — never
      // fabricates per-class 'Phụ phí' rows over it (the grid's Phụ phí
      // values are fuel-surcharge figures, not Chi-phí-khác catalog data),
      // so /fees/active keeps answering the operator-maintained catalog.
      if (!reimport) {
        const feeRows = enriched.routes.flatMap((route, routeIndex) =>
          route.rows
            .filter((row) => row.surcharge != null)
            .map((row, index) => ({
              quotationId: frameId,
              feeName: 'Phụ phí',
              subType: enriched.routes.length > 1
                ? `${route.factoryName} · ${row.classLabel}`
                : row.classLabel,
              defaultAmount: String(row.surcharge),
              routing: 'OTHER_COSTS' as const,
              note: null,
              sortOrder: routeIndex * 100 + index,
            })));
        if (feeRows.length > 0) {
          await tx.insert(s.quotationFees).values(feeRows);
        } else {
          // Ruling (ii) INHERIT (card _57 follow-up, 2026-09-24): the new frame
          // inherits the customer's prior frame's quotation_fees verbatim
          // (routing + defaultAmount), editable via the config page thereafter.
          // A FIRST-EVER import (no prior frame) stays fee-less until configured.
          // One law, shared with the manual create path (KB K5.6 / SIL-1070).
          await inheritPriorFrameFees(enriched.customerId, frameId, tx);
        }
      }
      // SIL-1152: a re-import replaces the active frame's grid wholesale —
      // the same replace-all semantics as the manual edit path — so stale
      // factory/class columns from the prior contract never survive into the
      // released version.
      if (reimport) {
        await tx.delete(s.quotationCells).where(eq(s.quotationCells.quotationId, frameId));
      }
      for (const route of enriched.routes) {
        const routeId = route.routeId!;
        const preparedRows: Array<{ row: (typeof route.rows)[number]; km: number; classId: number }> = [];
        for (const row of route.rows) {
          // K2.22: skip unpriced columns whose Giá cos cell was genuinely blank.
          if (row.giaCos == null && row.giaCosRawEmpty === true) continue;
          // Pass the class code WHOLE: normForBase resolves the digit-leading
          // dotted family itself ('1.25T' → 1.25T/LIGHT/HEAVY); pre-splitting
          // here truncated '1.25T' to '1' and 400'd a resolvable row.
          const norm = await normForBase(row.classCode);
          if (norm == null || norm <= 0) {
            throw new ApiError(400, `${cellWhere(route.factoryName, row.classLabel)}: không có định mức dầu cho ${row.classCode}. Kiểm tra hạng xe "${row.classCode}" tồn tại trong danh mục và định mức có ngày hiệu lực ≤ ngày nhập.`);
          }
          const km = Math.round(row.liters! / norm / 2);
          const [cls] = await tx.select({ id: s.vehicleSizeClasses.id })
            .from(s.vehicleSizeClasses).where(eq(s.vehicleSizeClasses.code, row.classCode)).limit(1);
          if (!cls) throw new ApiError(400, `${cellWhere(route.factoryName, row.classLabel)}: hạng ${row.classCode} chưa có trong danh mục.`);
          preparedRows.push({ row, km, classId: cls.id });
        }
        // Terms are live-view parameters (referenced, not versioned): an
        // import UPSERTS them in place. billingKmOneWay lives here (derived
        // liters ÷ norm ÷ 2), NOT on the routes table.
        // Fuel lag (R31 freight-04, card 211026221918): an Excel without a
        // "Lag Day n" cell must carry the customer×route's current terms
        // forward — NOT fabricate 0/confirmed, which superseded NEWEB's
        // confirmed lag 1 (áp ngay) on every import after the seed row.
        const [currentTerms] = await tx
          .select({ fuelLagDays: s.freightRateTerms.fuelLagDays, fuelLagConfirmed: s.freightRateTerms.fuelLagConfirmed })
          .from(s.freightRateTerms)
          .where(and(
            eq(s.freightRateTerms.customerId, enriched.customerId),
            eq(s.freightRateTerms.routeId, routeId),
            lte(s.freightRateTerms.effectiveDate, today),
            isNull(s.freightRateTerms.deletedAt),
          ))
          .orderBy(desc(s.freightRateTerms.effectiveDate))
          .limit(1);
        const resolvedLag = resolveImportedFuelLag(enriched.fuelLagDays, currentTerms);
        await tx.insert(s.freightRateTerms).values({
          customerId: enriched.customerId, routeId,
          sharePct: String(route.sharePct ?? 2),
          billingKmOneWay: preparedRows[0]?.km ?? 1,
          billingKmMultiplier: '2',
          baseFuelPrice: String(enriched.baseFuelPrice ?? 0),
          fuelLagDays: resolvedLag.fuelLagDays,
          fuelLagConfirmed: resolvedLag.fuelLagConfirmed,
          surchargeThresholdMode: 'NONE',
          effectiveDate: today,
          note: `Q57 import ${enriched.sheet}`,
        }).onConflictDoUpdate({
          target: [s.freightRateTerms.customerId, s.freightRateTerms.routeId, s.freightRateTerms.effectiveDate],
          set: {
            baseFuelPrice: String(enriched.baseFuelPrice ?? 0),
            fuelLagDays: resolvedLag.fuelLagDays,
            fuelLagConfirmed: resolvedLag.fuelLagConfirmed,
            billingKmOneWay: preparedRows[0]?.km ?? 1,
            sharePct: String(route.sharePct ?? 2),
            updatedAt: new Date(),
          },
        });
        if (preparedRows.length > 0) {
          // One multi-row insert for the whole route's cells instead of one
          // statement per vehicle-class row.
          await tx.insert(s.quotationCells).values(preparedRows.map((prepared) => ({
            quotationId: frameId, routeId, vehicleSizeClassId: prepared.classId,
            heSo: String(prepared.row.heSo ?? 1),
          })));
        }
        // One read per route instead of one per vehicle-class row. Keys are
        // folded last-wins so duplicate class rows end in the same state the
        // old select-then-upsert loop produced.
        const priceByKey = new Map<string, string>();
        for (const prepared of preparedRows) {
          const share = route.sharePct ?? 2;
          priceByKey.set(prepared.row.classCode, String(Math.round(prepared.row.giaCos! / (1 + share / 100))));
        }
        const existingPricings = await tx.select({ id: s.pricingTables.id, rateKey: s.pricingTables.rateKey })
          .from(s.pricingTables)
          .where(and(
            eq(s.pricingTables.customerId, enriched.customerId),
            eq(s.pricingTables.routeId, routeId),
            eq(s.pricingTables.effectiveDate, today),
            isNull(s.pricingTables.deletedAt),
          ));
        const pricingIdByKey = new Map(existingPricings.map((p) => [p.rateKey, p.id]));
        for (const [rateKey, price] of priceByKey) {
          const existingPricingId = pricingIdByKey.get(rateKey);
          if (existingPricingId !== undefined) {
            await tx.update(s.pricingTables).set({ price, updatedAt: new Date() })
              .where(eq(s.pricingTables.id, existingPricingId));
          } else {
            await tx.insert(s.pricingTables).values({
              customerId: enriched.customerId, routeId, rateKey,
              price, effectiveDate: today,
            });
          }
        }
      }
      return frameId;
    });
    // Card _62: the import commit releases the frame's IMPORT version —
    // v1 on a first-ever frame, max+1 on a re-import of the active frame —
    // post-commit so the frozen payload sees the committed state.
    const view = await getQuotation(quotationId);
    await releaseQuotationVersion(view, { triggerKind: 'IMPORT', actorId });
    results.push({ sheet: enriched.sheet, quotationId, customerName: enriched.customerName ?? '(không rõ khách hàng)', errors: [] });
  }
  return results;
}
