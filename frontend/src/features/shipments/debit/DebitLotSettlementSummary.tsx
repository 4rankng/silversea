// SIL-1238 (KB Ch.2 §2.2.9, K2.74) — the settlement SUMMARY layer ("lớp tổng")
// of /shipments-debit: per lot — Tổng phải thu khách, Tổng phải trả and
// Chênh lệch (= thu − trả), derived FE-side from the L1 wire's
// receivableTotal / payableTotal (no schema churn). Money law (debitMoney):
// known → the formatted number, computed 0 → '0', unknown → '—' — an unknown
// side never fabricates a 0, and Chênh lệch renders only when BOTH sides are
// determined (else blank). The trả/lệch columns hide for the CUS viewer
// exactly per the hideCost law (SIL-776 REV2): the wire strips giá vốn 100%,
// so CUS sees only the thu side.
// SIL-1412 (id 1812): the band wears the shared SummaryRail KPI strip on top
// — the same three totals summed over the rendered rows (never a new query) —
// and the per-lot rows fold behind a disclosure control (default OPEN); the
// KPI strip stays visible while folded.
import { useId, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { SummaryRail, type SummaryRailItem } from '../../../design-system';
import { formatCurrency } from '../../../lib/format';
import { formatKnownMoney, moneyState, sumMoneyStates, PENDING_TOOLTIP, ZERO_TOOLTIP, type MoneyState } from './debitMoney';
import type { ShipmentDebitLotRow } from '../../../api/shipmentClient';

export interface DebitLotSettlementEntry {
  shipmentId: number;
  /** The grid's lot label law: Số Bill/Booking → '#<shipmentId>'. */
  label: string;
  /** The lot's L1 summary row; null → no money anywhere (row hidden — SIL-1254). */
  item: ShipmentDebitLotRow | null;
}

interface DebitLotSettlementSummaryProps {
  entries: DebitLotSettlementEntry[];
  /** SIL-776 REV2 hideCost — true for the CUS viewer (no giá vốn on the surface). */
  hideCost: boolean;
  /** True → the band rows carry the Số Bill/Booking label (accountant face,
   *  pinned by the SIL-1238 specs). On the CUS face the label stays FALSE:
   *  the grid's lot cell right below owns the visible Số Bill, and the
   *  f2-money / rev-merge-tag / tach-nhom pins wait on it with
   *  screen.findByText — exactly ONE match per page. The band row then
   *  reads the 1-based ordinal of the lot's position in the shared filtered
   *  order (kept across hidden no-data rows — SIL-1254 — so '#N' still maps
   *  to grid row N) and keeps the label for assistive tech only. */
  showLotLabels: boolean;
}

const stateValue = (state: MoneyState): number => (state.kind === 'known' ? state.value : 0);
const isDetermined = (state: MoneyState): boolean => state.kind !== 'pending';

function cellTitle(state: MoneyState): string | undefined {
  if (state.kind === 'pending') return PENDING_TOOLTIP;
  if (state.kind === 'zero') return ZERO_TOOLTIP;
  return undefined;
}

function moneyCell(state: MoneyState): string {
  if (state.kind === 'known') return formatKnownMoney(state.value);
  if (state.kind === 'zero') return '0';
  return '—';
}

export function DebitLotSettlementSummary({ entries, hideCost, showLotLabels }: DebitLotSettlementSummaryProps) {
  // SIL-1412 (id 1812) — the per-lot rows fold behind a disclosure control
  // (DEFAULT OPEN, per the owner spec); the KPI totals strip above the band
  // never folds. A native button (chevron + label + aria-expanded/controls)
  // is the keyboard contract; the collapsed label names the hidden count so
  // more content is visibly cued, not silently gone.
  const [rowsOpen, setRowsOpen] = useState(true);
  const laneId = useId();
  // SIL-1254 (id 1531) — "dải tổng chỉ hiện dòng có số liệu": a band row is
  // DATA, not presence. A lot whose VISIBLE money sides are all undetermined
  // (item missing, or every visible side '—') renders no row — the staging
  // wall of 628 '#N' rows was one row per filtered lot regardless of money
  // (absence is not data). 0 is a value (card 20261002_293) and keeps its
  // row. The ordinal stays the lot's position in the shared filtered order
  // (gaps allowed), so '#N' still maps to grid row N.
  const rows = entries
    .map((entry, index) => {
      const receivable = moneyState(entry.item?.receivableTotal ?? null);
      const payable = moneyState(entry.item?.payableTotal ?? null);
      return { entry, index, receivable, payable };
    })
    .filter(({ receivable, payable }) => isDetermined(receivable) || (!hideCost && isDetermined(payable)));

  // SIL-1412 — the KPI strip totals the very rows the band renders (summed
  // over determined sides only — an unknown side never fabricates a 0), and
  // Chênh lệch reads only when BOTH totals are determined. The strip keeps
  // the money law: known → 'N ₫', computed 0 → '0 ₫', unknown → '—'.
  const receivableTotal = sumMoneyStates(rows.map(({ receivable }) => receivable));
  const payableTotal = sumMoneyStates(rows.map(({ payable }) => payable));
  const differenceTotal = receivableTotal != null && payableTotal != null ? receivableTotal - payableTotal : null;
  const totalMoney = (value: number | null): string => (value == null ? '—' : formatCurrency(value));
  const totalItems: SummaryRailItem[] = [
    { label: 'Tổng phải thu khách', value: totalMoney(receivableTotal) },
    ...(!hideCost
      ? [
          { label: 'Tổng phải trả', value: totalMoney(payableTotal) },
          {
            label: 'Chênh lệch',
            value: totalMoney(differenceTotal),
            ...(differenceTotal != null && differenceTotal < 0 ? { tone: 'danger' as const } : {}),
          },
        ]
      : []),
  ];

  return (
    <>
    {/* SIL-1412 — the 56px KPI strip (shared SummaryRail variant): the band's
        own totals, one ruled row. Outside the band region on purpose — it
        stays visible when the per-lot rows below are folded. */}
    <SummaryRail variant="kpi" ariaLabel="Tóm tắt quyết toán" items={totalItems} />
    {/* QA 28/11 T13 — the band wrapped its own overflow, and the packed grid
        track could hand it a width past the visible area (or the macOS overlay
        scrollbar simply never showed), so 'Tổng phải…' headers and the right
        money columns clipped with no scrollbar and no affordance. Adopt the
        shared scroll-hint lane (styles/scroll-hint.css — the anatomy used by
        AccountingDebitClosePage): the section is the presentation-only host,
        the lane div is the ONE scroll container (overflow + the 240px cap
        moved there in ShipmentDebitPage.css), and the inline scroll timeline
        drives the fade + 'Kéo ngang' chip only while the lane overflows. */}
    <section className="debit-settlement-band scroll-hint" aria-label="Quyết toán — lớp tổng" data-component="debit-settlement-band">
      <div className="debit-settlement-band__head">
        <button
          type="button"
          className="debit-settlement-band__toggle"
          aria-expanded={rowsOpen}
          aria-controls={laneId}
          onClick={() => setRowsOpen((open) => !open)}
        >
          {rowsOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
          {rowsOpen ? 'Thu gọn danh sách lô' : `Xem danh sách lô (${rows.length} lô)`}
        </button>
      </div>
      <div className="debit-settlement-band__lane scroll-hint__lane" id={laneId} hidden={!rowsOpen}>
        <table>
          <thead>
            <tr>
              <th scope="col" className="debit-settlement-band__lot">Lô hàng</th>
              <th scope="col" className="debit-settlement-band__money">Tổng phải thu khách</th>
              {!hideCost && <th scope="col" className="debit-settlement-band__money">Tổng phải trả</th>}
              {!hideCost && <th scope="col" className="debit-settlement-band__money">Chênh lệch</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ entry, index, receivable, payable }) => {
              const bothDetermined = isDetermined(receivable) && isDetermined(payable);
              const differenceValue = bothDetermined ? stateValue(receivable) - stateValue(payable) : null;
              const difference = differenceValue == null ? null : moneyState(differenceValue);
              return (
                <tr key={entry.shipmentId}>
                  <th
                    scope="row"
                    className="debit-settlement-band__lot"
                    {...(showLotLabels ? {} : { 'aria-label': `Lô ${entry.label}` })}
                  >
                    {showLotLabels ? entry.label : `#${index + 1}`}
                  </th>
                  <td className="debit-settlement-band__money" title={cellTitle(receivable)}>
                    {moneyCell(receivable)}
                  </td>
                  {!hideCost && (
                    <>
                      <td className="debit-settlement-band__money" title={cellTitle(payable)}>
                        {moneyCell(payable)}
                      </td>
                      <td
                        className={differenceValue != null && differenceValue < 0
                          ? 'debit-settlement-band__money debit-settlement-band__money--negative'
                          : 'debit-settlement-band__money'}
                        title={difference == null ? PENDING_TOOLTIP : cellTitle(difference)}
                      >
                        {difference == null ? '—' : moneyCell(difference)}
                      </td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
    </>
  );
}
