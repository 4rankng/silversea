import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { debitRoundVatTotals, round2dp } from '@tingting/shared';
import { listSettlementRounds, DEBIT_SETTLEMENT_ROUNDS_KEY } from '../../api/accountingDebitClient';
import { financialClient } from '../../api/financialClient';
import { getPhoiPhieuReport, type PhoiPhieuReportRow } from '../../api/phoiPhieuClient';
import { useAuth } from '../../hooks/useAuth';
import { formatCurrency } from '../../lib/format';
import { EmptyState } from '../../design-system';
import { DateInput } from '../../design-system/forms/DateInput';
import './PartyMonthlyProductionSummary.css';

/**
 * Card 380 — bảng tổng hợp sản lượng vận tải theo tháng (chi tiết phải thu/trả)
 * under the ledger tables on /debt and /payables.
 *
 * Composition over EXISTING endpoints — never a parallel aggregation:
 * - SL / cước VC / đã thanh toán / tồn cuối kỳ per side come verbatim from the
 *   phoi-phieu period report (`getPhoiPhieuReport('THU' | 'TRA')`, including its
 *   own TỔNG CỘNG `grand` row) — the same numbers the phoi-phieu report table
 *   prints, so the month-close totals match the detailed source by construction.
 * - "Còn nợ" is the party's existing outstanding on THIS page's ledger
 *   (`getCustomerAging` on /debt, `getPayablesSummary` on /payables). Since
 *   card 201026095604b the join is ID-FIRST (aging `customerId`; payables
 *   `supplier.id` scoped by its `kind` branch) with the display name as the
 *   fallback tier, so the column reconciles with the page's `Tổng nợ` by
 *   construction AND survives the operational short-name display: a shortened
 *   label or two same-named parties can no longer mis-join. A party the
 *   ledger endpoint does not surface falls back to the period report's own
 *   primary-side ending balance (SIL-1282 — 'Thiếu nhà xe' has no ledger row
 *   yet owes its 15.541.668 ₫ tồn cuối kỳ phải trả; a bare 0 there read as
 *   'nothing owed' next to the tồn cuối kỳ column).
 *
 * Named gaps, rendered as '—' (see the card DEV NOTE):
 * - No endpoint returns per-party period VAT (thuế) or invoice (HĐ / số CT /
 *   ngày) facts — the phoi-phieu report has no VAT dimension.
 * - "Số ĐNTT" (đề nghị thanh toán) has no per-party in-period source reachable
 *   from these surfaces.
 * - "Lập Phiếu" (SIL-1281 activation rework, id 1577) never builds a voucher
 *   from a partial trip set here (the phoi-phieu rows board caps at a 300-row
 *   window): a row with a ledger identity AND outstanding debt links straight
 *   into the party's own debt page with the ghi nhận thanh toán (phiếu thu /
 *   phiếu chi) dialog open on arrival (?pay=1) — the established flow
 *   allocates server-side. Rows without debt or without a ledger identity
 *   stay disabled with their reason visible.
 */

export type PartyMonthlySummaryVariant = 'receivable' | 'payable';

// Feature-local query keys, built the same way useSalaryQueries builds its
// module-local key factory: one named factory per key family so invalidation
// sites stay discoverable without opening the shared qk registry.
const periodReportKey = (kind: 'THU' | 'TRA', from: string, to: string) =>
  ['accounting', 'party-monthly-production', kind, from, to] as const;
const ledgerOutstandingKey = (variant: PartyMonthlySummaryVariant) =>
  ['accounting', 'party-monthly-production', 'ledger', variant] as const;

const DASH = '—';

/** SIL-1281 (id 1577) — a disabled Lập Phiếu names its reason BOTH as the
 *  button tooltip and in the visible caption under the table: a disabled
 *  button that swallows clicks with no visible explanation reads as broken.
 *  Two honest reasons, one per disabled shape. */
const LAP_PHIEU_NO_DEBT_REASON = 'Không còn nợ — không cần lập phiếu.';
const LAP_PHIEU_NO_IDENTITY_REASON =
  'Chưa lập được từ bảng tổng hợp: đối tượng chưa nhận diện được trên sổ công nợ (cần tra cứu danh sách chuyến theo chủ xe trong kỳ — dịch vụ chưa có). Hãy lập phiếu từ bảng kiểm soát phôi phiếu.';

/** SIL-1281 (id 1577) — where a row's Lập Phiếu leads: the party's own debt
 *  page carrying ?pay=1, so the ghi nhận thanh toán (phiếu thu/chi) dialog is
 *  open on arrival. Entity spaces: customer/carrier rows are customers.id
 *  (/debt/:id on receivable, /payables/:id?kind=carrier on payable), vendor
 *  rows are suppliers.id (/payables/:id). Null when the row has no ledger
 *  identity — there is no detail page to open. */
function lapPhieuHref(row: SummaryRow, variant: PartyMonthlySummaryVariant): string | null {
  if (row.entityKey == null) return null;
  const [space, id] = row.entityKey.split(':');
  if (variant === 'receivable') {
    return space === 'customer' ? `/debt/${id}?pay=1` : null;
  }
  return space === 'vendor' ? `/payables/${id}?pay=1` : `/payables/${id}?kind=carrier&pay=1`;
}

/** The phoi-phieu report's own requireRoles set (ADMIN/MANAGER/ACCOUNTANT). */
function canReadPeriodReport(role: string | undefined): boolean {
  return role === 'ADMIN' || role === 'MANAGER' || role === 'ACCOUNTANT';
}

/** Calendar-month default for the Từ ngày/Đến ngày filter (local time). */
export function calendarMonthBounds(now = new Date()): { from: string; to: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    from: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`,
    to: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate())}`,
  };
}

interface SummaryRow {
  party: string;
  /** Card 201026095604b — the operational display label (shortName ?? name).
   *  The legacy `party` string stays the fallback key and the tooltip text
   *  whenever it differs from the display label. */
  displayName: string;
  /** Canonical entity key (`customer:${id}` / `vendor:${id}`) when either
   *  side resolved an ID; null rows fall back to name-keyed identity. */
  entityKey: string | null;
  /** Every ledger lookup key the row may reconcile under, in priority order
   *  for its variant (see resolveConNo) — ID keys first, name keys last. */
  ledgerKeys: { customer: string[]; carrier: string[]; vendor: string[]; names: string[] };
  slThu: number;
  cuocThu: number;
  slTra: number;
  cuocTra: number;
  /** Variant-primary side's recorded cash in the period. */
  daThanhToan: number;
  tonCuoiThu: number;
  tonCuoiTra: number;
  /** Outstanding on the page's own ledger — reconciles with the `Tổng nợ` column. */
  conNo: number;
}

/** Card 201026095604b — the ledger-side identity of one report row, keyed by
 *  ID first (aging `customerId`; payables `supplier.id` inside its `kind`
 *  branch) with the legacy name as the fallback tier. Two report rows that
 *  carry the same display string but different ids can never collide, and a
 *  short display label can never break the aging/payables reconciliation. */
export interface LedgerOutstanding {
  byId: Map<string, number>;
  byName: Map<string, number>;
}

/** Party name → existing outstanding, from the ledger endpoint this page uses. */
async function fetchLedgerOutstanding(variant: PartyMonthlySummaryVariant): Promise<LedgerOutstanding> {
  const byId = new Map<string, number>();
  const byName = new Map<string, number>();
  const keepMax = (key: string, value: number, into: Map<string, number>) => {
    const prev = into.get(key);
    if (prev === undefined || value > prev) into.set(key, value);
  };
  if (variant === 'receivable') {
    // Aging endpoint caps at limit 500 (maxLimit) — one call covers the full set.
    const res = await financialClient.getCustomerAging({ page: 1, limit: 500 });
    for (const c of res.customers) {
      if (c.customerId != null) keepMax(`customer:${c.customerId}`, c.totalOutstanding, byId);
      if (!byName.has(c.customerName)) byName.set(c.customerName, c.totalOutstanding);
    }
  } else {
    const res = await financialClient.getPayablesSummary({ page: 1, limit: 500 });
    for (const item of res.items) {
      // The payables list's own id spaces: carrier rows resolve supplier.id
      // from customers, vendor rows from suppliers — the kind tag keeps the
      // two numeric spaces from colliding.
      const kindKey = item.kind === 'carrier' ? 'carrier' : 'vendor';
      keepMax(`${kindKey}:${item.supplier.id}`, item.totalOutstanding, byId);
      if (!byName.has(item.supplier.name)) byName.set(item.supplier.name, item.totalOutstanding);
    }
  }
  return { byId, byName };
}

/** Canonical merge key: customer-space ids (aging customers AND the payables
 *  carrier branch read customers.id) share `customer:`, supplier rows are
 *  `vendor:`. Rows without an ID keep their legacy string identity. */
const entityKeyOf = (row: PhoiPhieuReportRow): string | null => {
  if (row.partyId == null) return null;
  if (row.partyKind === 'customer' || row.partyKind === 'carrier') return `customer:${row.partyId}`;
  if (row.partyKind === 'vendor') return `vendor:${row.partyId}`;
  return null;
};

/** Variant-first, ID-first outstanding resolution with name fallback; null
 *  when the ledger does not surface the party at all (mergeSummaryRows then
 *  falls back to the row's own Tồn cuối kỳ). */
function resolveConNo(row: SummaryRow, ledger: LedgerOutstanding | undefined, variant: PartyMonthlySummaryVariant): number | null {
  if (!ledger) return null;
  const idTiers = variant === 'receivable'
    ? [row.ledgerKeys.customer, row.ledgerKeys.carrier, row.ledgerKeys.vendor]
    : [row.ledgerKeys.carrier, row.ledgerKeys.vendor, row.ledgerKeys.customer];
  for (const tier of idTiers) {
    for (const key of tier) {
      const hit = ledger.byId.get(key);
      if (hit !== undefined) return hit;
    }
  }
  for (const name of row.ledgerKeys.names) {
    const hit = ledger.byName.get(name);
    if (hit !== undefined) return hit;
  }
  return null;
}

function mergeSummaryRows(
  thuRows: PhoiPhieuReportRow[],
  traRows: PhoiPhieuReportRow[],
  ledger: LedgerOutstanding | undefined,
  variant: PartyMonthlySummaryVariant,
): SummaryRow[] {
  // Card 201026095604b — merge by CANONICAL ENTITY when either side carries
  // an id (a dual-role party's THU and TRA legs become one row even though
  // their legacy name strings differ); name-keyed only for id-less rows.
  const sideKey = (row: PhoiPhieuReportRow) => entityKeyOf(row) ?? `name:${row.party}`;
  const into = (map: Map<string, PhoiPhieuReportRow[]>, row: PhoiPhieuReportRow) => {
    const list = map.get(sideKey(row)) ?? [];
    list.push(row);
    map.set(sideKey(row), list);
  };
  const thuByParty = new Map<string, PhoiPhieuReportRow[]>();
  for (const row of thuRows) into(thuByParty, row);
  const traByParty = new Map<string, PhoiPhieuReportRow[]>();
  for (const row of traRows) into(traByParty, row);
  const parties = new Set<string>([...thuByParty.keys(), ...traByParty.keys()]);
  const merged: SummaryRow[] = [...parties].map((key) => {
    const thu = thuByParty.get(key) ?? [];
    const tra = traByParty.get(key) ?? [];
    // Same-side id-less rows with different names stay distinct (their keys
    // differ); an id-carrying side absorbs the money of id-less rows that
    // share its legacy label (superset of the old name-merge).
    const pick = <T,>(fn: (row: PhoiPhieuReportRow) => T | undefined): T | undefined => {
      for (const row of [...thu, ...tra]) { const v = fn(row); if (v !== undefined) return v; }
      return undefined;
    };
    const sum = (rows: PhoiPhieuReportRow[], fn: (row: PhoiPhieuReportRow) => number) =>
      round2dp(rows.reduce((acc, row) => acc + fn(row), 0));
    const displayName = pick((row) => row.partyShortName?.trim() || undefined) ?? thu[0]?.party ?? tra[0]?.party ?? key.slice('name:'.length);
    const fullName = pick((row) => row.party?.trim() || undefined) ?? displayName;
    const idKeys = (kind: 'customer' | 'carrier' | 'vendor') =>
      [...thu, ...tra].filter((row) => row.partyKind === kind && row.partyId != null).map((row) => `${kind}:${row.partyId}`);
    const names = [...new Set([...thu, ...tra].flatMap((row) => [row.party, row.partyShortName].filter((n): n is string => !!n?.trim())))];
    const row: SummaryRow = {
      party: fullName,
      displayName,
      entityKey: key.startsWith('name:') ? null : key,
      ledgerKeys: {
        customer: idKeys('customer'),
        carrier: idKeys('carrier'),
        vendor: idKeys('vendor'),
        names,
      },
      slThu: sum(thu, (row) => row.soLuong),
      cuocThu: sum(thu, (row) => row.tongPhaiThuTra),
      slTra: sum(tra, (row) => row.soLuong),
      cuocTra: sum(tra, (row) => row.tongPhaiThuTra),
      daThanhToan: round2dp((variant === 'receivable' ? sum(thu, (row) => row.daThuTra) : sum(tra, (row) => row.daThuTra))),
      tonCuoiThu: sum(thu, (row) => row.conLai),
      tonCuoiTra: sum(tra, (row) => row.conLai),
      conNo: 0,
    };
    row.conNo = round2dp(
      resolveConNo(row, ledger, variant)
      // SIL-1282 — outside the ledger the party still owes its own ending
      // balance: the primary side's Tồn cuối kỳ, never a bare 0.
      ?? (variant === 'receivable' ? row.tonCuoiThu : row.tonCuoiTra),
    );
    return row;
  });
  // The period report's own order — busiest subjects first — on the variant's
  // primary side, name as the stable tiebreaker.
  const primarySl = (row: SummaryRow) => (variant === 'receivable' ? row.slThu : row.slTra);
  return merged.sort((a, b) => primarySl(b) - primarySl(a) || a.party.localeCompare(b.party, 'vi'));
}

export function PartyMonthlyProductionSummary({
  variant,
  className = '',
}: {
  /** receivable = the /debt surface (customers lead); payable = /payables. */
  variant: PartyMonthlySummaryVariant;
  /** The host page's own data-card skin (`.debt-data-card` / `.payables-data-card`). */
  className?: string;
}) {
  // The section is accounting-staff tooling: hidden for roles the period
  // report's requireRoles would 403, so the page never renders a dead panel.
  // The hook is null outside an AuthProvider (unwrapped render contexts) —
  // treated as no role, never a crash.
  const auth = useAuth();
  const role = auth?.user?.role;
  const allowed = canReadPeriodReport(role);

  const bounds = useMemo(calendarMonthBounds, []);
  const [from, setFrom] = useState(bounds.from);
  const [to, setTo] = useState(bounds.to);

  const period = { dateFrom: from, dateTo: to };
  const thu = useQuery({
    queryKey: periodReportKey('THU', from, to),
    queryFn: () => getPhoiPhieuReport('THU', period),
    enabled: allowed,
  });
  const tra = useQuery({
    queryKey: periodReportKey('TRA', from, to),
    queryFn: () => getPhoiPhieuReport('TRA', period),
    enabled: allowed,
  });
  // Reconciliation source: the SAME ledger endpoint/field the page's table
  // prints as Tổng nợ, so "còn nợ khớp số liệu công nợ hiện có" is structural.
  // Card 201026095604b: the join is ID-first (kind-scoped), name only the
  // fallback tier — a short display label cannot break it.
  const ledger = useQuery({
    queryKey: ledgerOutstandingKey(variant),
    queryFn: () => fetchLedgerOutstanding(variant),
    enabled: allowed,
  });
  // Card 051026231555 — the period VAT line. The VAT dimension of the monthly
  // debt summary is the recorded `vatRate` (0/5/8/10) on each chốt-debit
  // settlement round (PRD QuyTrinhO2C; PM 24/09 law) — the same rounds the
  // debit board chốt popup writes, totals composed by the ONE shared
  // implementation (`debitRoundVatTotals`) so the summary can never drift
  // from the chốt-time money.
  const rounds = useQuery({
    queryKey: DEBIT_SETTLEMENT_ROUNDS_KEY,
    queryFn: listSettlementRounds,
    enabled: allowed,
  });

  const rows = useMemo(
    () => mergeSummaryRows(thu.data?.rows ?? [], tra.data?.rows ?? [], ledger.data, variant),
    [thu.data, tra.data, ledger.data, variant],
  );
  const vatTotals = useMemo(
    () => debitRoundVatTotals(rounds.data?.items ?? [], from.slice(0, 7), to.slice(0, 7)),
    [rounds.data, from, to],
  );
  const loading = thu.isLoading || tra.isLoading || ledger.isLoading;
  const error = [thu.error, tra.error, ledger.error].find(Boolean) as Error | undefined;

  // The role gate stays AFTER every hook (rules of hooks) — the queries above
  // are `enabled: allowed`, so a gated-out render never fetches either.
  if (!allowed) return null;

  const grandThu = thu.data?.grand;
  const grandTra = tra.data?.grand;
  const primaryGrand = variant === 'receivable' ? grandThu : grandTra;
  const tongConNo = round2dp(rows.reduce((sum, row) => sum + row.conNo, 0));

  const vatNote = vatTotals.hasRounds
    ? 'Tổng hợp công nợ theo tháng — Phải thu: ' +
      `${formatCurrency(round2dp(grandThu?.tongPhaiThuTra ?? 0))} · Phải trả: ` +
      `${formatCurrency(round2dp(grandTra?.tongPhaiThuTra ?? 0))} · VAT: ` +
      `${formatCurrency(vatTotals.totalVat)} (VAT các đợt chốt công nợ trong kỳ — ` +
      `thu: ${formatCurrency(vatTotals.thuVat)} · trả: ${formatCurrency(vatTotals.traVat)})`
    : 'Tổng hợp công nợ theo tháng — Phải thu: ' +
      `${formatCurrency(round2dp(grandThu?.tongPhaiThuTra ?? 0))} · Phải trả: ` +
      `${formatCurrency(round2dp(grandTra?.tongPhaiThuTra ?? 0))} · ` +
      'VAT: — (chưa có đợt chốt công nợ trong kỳ)';

  return (
    <section className={`pm-summary${className ? ` ${className}` : ''}`} aria-label="Tổng hợp sản lượng vận tải theo tháng">
      <div className="pm-summary__head">
        <div>
          <h2 className="pm-summary__title">Tổng hợp sản lượng vận tải theo tháng</h2>
          <p className="pm-summary__sub">
            Đối soát cuối tháng theo khoảng Từ ngày – Đến ngày · SL và cước lấy từ báo cáo phôi phiếu kỳ ·
            còn nợ theo sổ công nợ của trang, ngoài sổ thì bằng tồn cuối kỳ
          </p>
        </div>
        <div className="pm-summary__period">
          <label className="pm-summary__period-field">
            <span>Từ ngày</span>
            <DateInput
              className="input"
              name="pmSummaryFrom"
              value={from}
              max={to}
              onChange={setFrom}
              aria-label="Tổng hợp sản lượng từ ngày"
            />
          </label>
          <label className="pm-summary__period-field">
            <span>Đến ngày</span>
            <DateInput
              className="input"
              name="pmSummaryTo"
              value={to}
              min={from}
              onChange={setTo}
              aria-label="Tổng hợp sản lượng đến ngày"
            />
          </label>
          {/* SIL-962 (K6.27) — the KB's 'làm lại' control: recomputes the
              summary for the chosen Từ ngày – Đến ngày by refetching BOTH
              period-report sides, the ledger outstanding join and the
              settlement rounds behind the VAT note — composition over the
              same endpoints, never a parallel aggregation. */}
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            title="Tính lại tổng hợp theo khoảng Từ ngày – Đến ngày đã chọn"
            onClick={() => {
              void thu.refetch();
              void tra.refetch();
              void ledger.refetch();
              void rounds.refetch();
            }}
          >
            Làm lại
          </button>
        </div>
      </div>

      {error && (
        <div className="pm-summary__error" role="alert">{error.message || 'Lỗi tải tổng hợp sản lượng.'}</div>
      )}

      {loading ? (
        <div className="pm-summary__loading" role="status">Đang tải tổng hợp sản lượng…</div>
      ) : rows.length === 0 ? (
        <EmptyState
          variant="compact"
          context={variant === 'receivable' ? 'debts' : 'payables'}
          title="Không có sản lượng vận tải trong kỳ đã chọn."
        />
      ) : (
        <>
          <div className="record-table-wrap record-table-wrap--scroll pm-summary__scroll">
            <table className="record-table ops-table pm-summary__table">
              <thead>
                <tr>
                  <th scope="col" rowSpan={2} className="pm-summary__stt">STT</th>
                  <th scope="col" rowSpan={2} className="pm-summary__party">Chủ xe</th>
                  <th scope="col" colSpan={3} className="pm-summary__group">Phải thu</th>
                  <th scope="col" colSpan={3} className="pm-summary__group">Phải trả</th>
                  <th scope="col" rowSpan={2} className="pm-summary__money-head">Đã thanh toán</th>
                  <th scope="col" colSpan={2} className="pm-summary__group">Tồn cuối kỳ</th>
                  <th scope="col" rowSpan={2} className="pm-summary__money-head pm-summary__conno-head">Còn nợ</th>
                  <th scope="col" rowSpan={2}>Số ĐNTT</th>
                  <th scope="col" rowSpan={2} className="pm-summary__invoice-head">% thuế · HĐ · số CT/ngày</th>
                  <th scope="col" rowSpan={2} className="pm-summary__act-head">Lập Phiếu</th>
                </tr>
                <tr>
                  <th scope="col" className="num pm-summary__sl">SL</th>
                  <th scope="col" className="num">Cước VC</th>
                  <th scope="col" className="num">Thuế</th>
                  <th scope="col" className="num pm-summary__sl">SL</th>
                  <th scope="col" className="num">Cước VC</th>
                  <th scope="col" className="num">Thuế</th>
                  <th scope="col" className="num">Phải thu</th>
                  <th scope="col" className="num">Phải trả</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => {
                  // SIL-1281 (id 1577) — Lập Phiếu is live on rows with BOTH a
                  // ledger identity and outstanding debt: a real link into the
                  // party's debt page (phiếu flow). Elsewhere it stays visibly
                  // disabled with its reason, tooltip AND caption.
                  const lapPhieu = lapPhieuHref(row, variant);
                  return (
                  <tr key={row.entityKey ?? row.party}>
                    <td className="num pm-summary__stt">{index + 1}</td>
                    {/* Card 201026095604b — the operational short name rides
                        the wire's own partyShortName field (never a string
                        derivation); the legacy full label stays one tooltip
                        away whenever it differs. */}
                    <td
                      data-label="Chủ xe"
                      className="pm-summary__party"
                      title={row.party !== row.displayName ? row.party : undefined}
                    >
                      {row.displayName}
                    </td>
                    <td data-label="Phải thu SL" className="num">{row.slThu}</td>
                    <td data-label="Phải thu cước" className="num typo-mono">{formatCurrency(row.cuocThu)}</td>
                    <td data-label="Phải thu thuế" className="num pm-summary__gap">{DASH}</td>
                    <td data-label="Phải trả SL" className="num">{row.slTra}</td>
                    <td data-label="Phải trả cước" className="num typo-mono">{formatCurrency(row.cuocTra)}</td>
                    <td data-label="Phải trả thuế" className="num pm-summary__gap">{DASH}</td>
                    <td data-label="Đã thanh toán" className="num typo-mono">{formatCurrency(row.daThanhToan)}</td>
                    <td data-label="Tồn cuối kỳ phải thu" className="num typo-mono">{formatCurrency(row.tonCuoiThu)}</td>
                    <td data-label="Tồn cuối kỳ phải trả" className="num typo-mono">{formatCurrency(row.tonCuoiTra)}</td>
                    <td data-label="Còn nợ" className="num typo-mono pm-summary__conno">{formatCurrency(row.conNo)}</td>
                    <td data-label="Số ĐNTT" className="pm-summary__gap">{DASH}</td>
                    <td data-label="% thuế · HĐ · số CT/ngày" className="pm-summary__gap">{DASH}</td>
                    <td data-label="Lập Phiếu" className="pm-summary__act">
                      {lapPhieu != null && row.conNo > 0 ? (
                        <Link
                          className="btn btn--secondary btn--sm"
                          to={lapPhieu}
                          title={`Lập phiếu cho ${row.displayName} — mở trang công nợ với hộp ghi nhận thanh toán (phiếu thu/chi) sẵn sàng`}
                          aria-label={`Lập phiếu cho ${row.displayName}`}
                        >
                          Lập Phiếu
                        </Link>
                      ) : (
                        <button
                          type="button"
                          className="btn btn--secondary btn--sm"
                          disabled
                          title={row.conNo > 0 ? LAP_PHIEU_NO_IDENTITY_REASON : LAP_PHIEU_NO_DEBT_REASON}
                          aria-label={`Lập phiếu cho ${row.displayName} (chưa khả dụng)`}
                        >
                          Lập Phiếu
                        </button>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="pm-summary__totals">
                  <td colSpan={2}>Tổng cộng theo báo cáo kỳ</td>
                  <td className="num">{grandThu?.soLuong ?? 0}</td>
                  <td className="num typo-mono">{formatCurrency(round2dp(grandThu?.tongPhaiThuTra ?? 0))}</td>
                  <td className="num pm-summary__gap">{DASH}</td>
                  <td className="num">{grandTra?.soLuong ?? 0}</td>
                  <td className="num typo-mono">{formatCurrency(round2dp(grandTra?.tongPhaiThuTra ?? 0))}</td>
                  <td className="num pm-summary__gap">{DASH}</td>
                  <td className="num typo-mono">{formatCurrency(round2dp(primaryGrand?.daThuTra ?? 0))}</td>
                  <td className="num typo-mono">{formatCurrency(round2dp(grandThu?.conLai ?? 0))}</td>
                  <td className="num typo-mono">{formatCurrency(round2dp(grandTra?.conLai ?? 0))}</td>
                  <td className="num typo-mono pm-summary__conno">{formatCurrency(tongConNo)}</td>
                  <td colSpan={3} className="pm-summary__gap">VAT: {vatTotals.hasRounds ? formatCurrency(vatTotals.totalVat) : DASH}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          {/* SIL-1281 (id 1577) — every disabled reason stays on the page, not
              hover-only; the live rows' target is named alongside them. */}
          <p className="pm-summary__act-note">
            Lập Phiếu — dòng còn nợ bấm để mở trang công nợ của đối tượng với hộp ghi nhận thanh toán (phiếu thu/chi) sẵn sàng. Vô hiệu kèm lý do tại chỗ: {LAP_PHIEU_NO_DEBT_REASON} · {LAP_PHIEU_NO_IDENTITY_REASON}
          </p>
          <p className="pm-summary__vat-note">{vatNote}</p>
        </>
      )}
    </section>
  );
}
