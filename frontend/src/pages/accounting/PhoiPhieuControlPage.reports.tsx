import { useEffect, useMemo, useState } from 'react';
import { round2dp } from '@tingting/shared';
import { LedgerRecordList, type LedgerRecord } from '../../components/shared/LedgerRecordList';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getPhoiPhieuReport } from '../../api/phoiPhieuClient';
import { qk } from '../../api/keys';
import { overpayAnnotationOf } from '../../features/accounting/overpayAnnotation';
import { formatCurrency, formatISODate } from '../../lib/format';
import { Money } from '../../components/shared/Money';
import { usePeriodRange } from '../../hooks/usePeriodRange';
import { DateRangeFields, UuiSelectField } from '../../design-system';
import { PhoiPhieuPartyLotsDrawer } from './PhoiPhieuPartyLotsDrawer';

/** Card 20260928_173 AC3 — "Với khách hàng có phát sinh cả thu / trả 1 tháng …
 *  Ưu tiên hiển thị tổng hợp trên cùng 1 dòng: cả cước phải thu / phải trả, số
 *  lượng". A subject moving on BOTH ledger sides in the period shows one row
 *  carrying both figures and the count; a one-sided subject returns null and
 *  keeps the plain report look. Shared by both tables — that is the point of
 *  criterion 5. */
export function aggregateOf(row: { phaiThu: number; phaiTra: number; soLuong: number }): string | null {
  if (row.phaiThu <= 0 || row.phaiTra <= 0) return null;
  return `Phải thu ${formatCurrency(row.phaiThu)} · Phải trả ${formatCurrency(row.phaiTra)} · ${row.soLuong} lượt`;
}

export function PhoiPhieuReportTable({ kind, dateFrom, dateTo, scope, onOpenParty }: {
  kind: 'THU' | 'TRA'; dateFrom: string; dateTo: string;
  /** Card 20260921_8: omitted = server default (accountant → self). */
  scope?: 'SELF' | 'ALL' | 'UNASSIGNED';
  /** Card 191026160000 — a party name is a drill-down control: clicking it
   *  opens that party's not-yet-paid lots. Absent (old callers/tests) keeps
   *  the plain text cell. */
  onOpenParty?: (party: string) => void;
}) {
  // Card 374 — the two summary tables are the "bảng con tổng hợp thu/trả" the
  // spec names: a settled party (Còn phải thu/trả = 0) hides by default and the
  // toggle below is the way back. Only an exact 0 hides — an overpaid party
  // (negative remaining, the overpay annotation) always stays visible.
  const [showZero, setShowZero] = useState(false);
  const report = useQuery({
    queryKey: qk.phoiPhieu.report(kind, dateFrom, dateTo, scope),
    queryFn: () => getPhoiPhieuReport(kind, { dateFrom, dateTo, scope }),
  });
  const allRows = report.data?.rows ?? [];
  const zeroRemaining = allRows.filter((row) => round2dp(row.conLai) === 0);
  const rows = showZero ? allRows : allRows.filter((row) => round2dp(row.conLai) !== 0);
  const grand = report.data?.grand;
  const caption = kind === 'THU' ? 'Báo cáo Phải thu (theo khách hàng)' : 'Báo cáo Phải trả (theo nhà xe)';
  const zeroTerm = kind === 'THU' ? 'còn phải thu' : 'còn phải trả';
  // SIL-874 retest (build 61999831) — on a phone the desktop table is hidden
  // (ledger-desktop) so its .ppc-report__unpaid-trigger buttons are 0×0 and
  // the drawer could not be opened at all. The carrier/customer card carries
  // the SAME labeled action over the same onOpenParty drill-down, so the
  // drawer is reachable at 390/360px. Party rows only — the TỔNG CỘNG card is
  // a sum, not a party.
  const recordOf = (row: NonNullable<typeof grand>, title: string, canDrill = false): LedgerRecord => ({
    key: row === grand ? 'grand' : `party:${title}`, title, subtitle: caption, facts: [
      ...(canDrill && onOpenParty ? [{
        key: 'unpaid' as const,
        label: 'Lô',
        value: (
          <button type="button" className="ppc-report__unpaid-trigger" onClick={() => onOpenParty(title)}>
            Lô chưa thanh toán
          </button>
        ),
        primary: true,
      }] : []),
      { key: 'total', label: kind === 'THU' ? 'Tổng phải thu' : 'Tổng phải trả', value: <Money value={row.tongPhaiThuTra} />, primary: true },
      { key: 'paid', label: kind === 'THU' ? 'Đã thu' : 'Đã trả', value: <Money value={row.daThuTra} />, primary: true },
      { key: 'remaining', label: kind === 'THU' ? 'Còn phải thu' : 'Còn phải trả', value: <Money value={row.conLai} />, primary: true },
      { key: 'lift', label: 'Tiền nâng', value: <Money value={row.tienNang} /> },
      { key: 'drop', label: 'Tiền hạ', value: <Money value={row.tienHa} /> },
      { key: 'extra', label: 'PS khác', value: <Money value={row.psKhac} /> },
      { key: 'aggregate', label: 'Tổng hợp', value: aggregateOf(row) ?? '—' },
      { key: 'notes', label: 'Ghi chú', value: [overpayAnnotationOf({ tongPhaiThuTra: row.tongPhaiThuTra, daThuTra: row.daThuTra }), row.ghiChu].filter(Boolean).join(' · ') || '—' },
    ],
  });
  const partyHeading = kind === 'THU' ? 'Khách hàng' : 'Nhà xe';

  const sumRows = (list: typeof rows) => list.reduce((acc, row) => ({
    ...acc,
    tienNang: round2dp(acc.tienNang + row.tienNang),
    tienHa: round2dp(acc.tienHa + row.tienHa),
    psKhac: round2dp(acc.psKhac + row.psKhac),
    tongPhaiThuTra: round2dp(acc.tongPhaiThuTra + row.tongPhaiThuTra),
    daThuTra: round2dp(acc.daThuTra + row.daThuTra),
    conLai: round2dp(acc.conLai + row.conLai),
    soLuong: acc.soLuong + row.soLuong,
    phaiThu: round2dp(acc.phaiThu + row.phaiThu),
    phaiTra: round2dp(acc.phaiTra + row.phaiTra),
  }), {
    party: '', partyShortName: null, partyId: null, partyKind: null, isOwnFleet: false,
    tienNang: 0, tienHa: 0, psKhac: 0, tongPhaiThuTra: 0, daThuTra: 0, conLai: 0,
    ghiChu: null, soLuong: 0, phaiThu: 0, phaiTra: 0,
  });

  // SIL-1015 (CR-011 Task 3.2) — the payables split reads the wire's own
  // fleet fact (`isOwnFleet`), never the party display string: the Xe nhà –
  // Silver Sea table and the Nhà xe ngoài (Vendor) table each keep their own
  // rows and their own TỔNG CỘNG.
  const isInternalFleetRow = (row: (typeof rows)[number]) => row.isOwnFleet;

  const renderTable = (
    tableRows: typeof rows,
    tableGrand: typeof grand | null,
    tableCaption: string,
    grandLabel: string,
    heading: string,
  ) => (
    <>
      <LedgerRecordList rows={[...tableRows.map((row) => recordOf(row, row.party, true)), ...(tableGrand ? [recordOf(tableGrand, grandLabel)] : [])]} />
      <div className="ppc-board-wrap ledger-desktop" role="region" aria-label={tableCaption} tabIndex={0} style={{ marginBottom: 16 }}>
        <table className="tt-table ops-table ppc-report">
          <caption>{tableCaption}</caption>
          <thead>
            <tr>
              <th scope="col" rowSpan={2} className="ppc-report__ordinal">STT</th>
              <th scope="col" rowSpan={2} className="ppc-report__party">{heading}</th>
              <th scope="col" rowSpan={2} className="ppc-report__money">Tiền nâng</th>
              <th scope="col" rowSpan={2} className="ppc-report__money">Tiền hạ</th>
              <th scope="col" rowSpan={2} className="ppc-report__money">PS khác</th>
              <th scope="col" colSpan={3}>{kind === 'THU' ? 'Phải thu' : 'Phải trả'}</th>
              <th scope="col" rowSpan={2} className="ppc-report__note">Tổng hợp</th>
              <th scope="col" rowSpan={2} className="ppc-report__note">Ghi chú</th>
            </tr>
            <tr>
              <th scope="col" className="ppc-report__money">Tổng</th>
              <th scope="col" className="ppc-report__money">{kind === 'THU' ? 'Đã thu' : 'Đã trả'}</th>
              <th scope="col" className="ppc-report__money">{kind === 'THU' ? 'Còn phải thu' : 'Còn phải trả'}</th>
            </tr>
          </thead>
          <tbody>
            {tableRows.length === 0 ? (
              <tr>
                <td colSpan={10} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>Chưa có phát sinh trong kỳ này.</td>
              </tr>
            ) : tableRows.map((row, index) => (
              <tr key={row.party}>
                <td className="ppc-report__ordinal">{index + 1}</td>
                <td className="ppc-report__party">
                  {/* CR12-02 (SIL-1463) — the party name is the ONE drill-down
                      control: the standalone 'Lô chưa thanh toán' button that
                      used to sit beside it (SIL-878) was layout noise on the
                      desktop table (the customer flagged it); the labeled
                      button stays on the phone record card (SIL-874), which
                      still carries the same onOpenParty. */}
                  {onOpenParty
                    ? <button type="button" className="btn btn--ghost btn--sm ppc-report__party-link" title="Bấm để xem các lô chưa thanh toán" onClick={() => onOpenParty(row.party)}>{row.party}</button>
                    : row.party}
                </td>
                <td className="num ppc-report__money"><Money value={row.tienNang} /></td><td className="num ppc-report__money"><Money value={row.tienHa} /></td>
                <td className="num ppc-report__money"><Money value={row.psKhac} /></td><td className="num ppc-report__money"><strong><Money value={row.tongPhaiThuTra} /></strong></td>
                <td className="num ppc-report__money"><Money value={row.daThuTra} /></td><td className="num ppc-report__money"><Money value={row.conLai} /></td>
                <td className="ppc-report__note">{aggregateOf(row) ?? '—'}</td>
                <td className="ppc-report__note">{[overpayAnnotationOf({ tongPhaiThuTra: row.tongPhaiThuTra, daThuTra: row.daThuTra }), row.ghiChu].filter(Boolean).join(' · ') || '—'}</td>
              </tr>
            ))}
            {tableGrand && tableRows.length > 0 && (
              <tr>
                <td colSpan={2} className="ppc-report__party"><strong>{grandLabel}</strong></td>
                <td className="num ppc-report__money"><strong><Money value={tableGrand.tienNang} /></strong></td><td className="num ppc-report__money"><strong><Money value={tableGrand.tienHa} /></strong></td>
                <td className="num ppc-report__money"><strong><Money value={tableGrand.psKhac} /></strong></td><td className="num ppc-report__money"><strong><Money value={tableGrand.tongPhaiThuTra} /></strong></td>
                <td className="num ppc-report__money"><strong><Money value={tableGrand.daThuTra} /></strong></td><td className="num ppc-report__money"><strong><Money value={tableGrand.conLai} /></strong></td>
                <td className="ppc-report__note">{aggregateOf(tableGrand) ?? '—'}</td>
                <td className="ppc-report__note" />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );

  const internalRows = kind === 'TRA' ? rows.filter(isInternalFleetRow) : [];
  const vendorRows = kind === 'TRA' ? rows.filter((row) => !isInternalFleetRow(row)) : rows;

  return (<>
    <p style={{ margin: '8px 0' }}>
      <button
        type="button"
        className="btn btn--secondary btn--sm"
        aria-pressed={showZero}
        aria-label={showZero
          ? `Ẩn các dòng ${zeroTerm} = 0`
          : `Hiện các dòng ${zeroTerm} = 0 đã ẩn (${zeroRemaining.length})`}
        title={zeroRemaining.length === 0 ? `Không có dòng ${zeroTerm} = 0 trong kỳ này` : undefined}
        disabled={zeroRemaining.length === 0}
        onClick={() => setShowZero((current) => !current)}
      >
        {showZero ? 'Ẩn các dòng còn 0' : `Hiện dòng đã ẩn (${zeroRemaining.length})`}
      </button>
    </p>
    {kind === 'TRA' ? (
      <>
        {renderTable(
          internalRows,
          internalRows.length > 0 ? sumRows(internalRows) : null,
          'Bảng 1 — Xe nhà (Silver Sea)',
          'TỔNG CỘNG XE NHÀ',
          'Đội xe nội bộ',
        )}
        {renderTable(
          vendorRows,
          vendorRows.length > 0 ? sumRows(vendorRows) : null,
          'Bảng 2 — Nhà xe ngoài (Vendor)',
          'TỔNG CỘNG VENDOR',
          'Nhà xe ngoài (Vendor)',
        )}
      </>
    ) : (
      renderTable(rows, grand ?? null, caption, 'TỔNG CỘNG', partyHeading)
    )}
  </>);
}

/** Card 191026160000, restored to the pre-tab stacked shape (CR12-02,
 *  SIL-1463 UAT): the whole "BÁO CÁO THU / TRẢ PHƠI" surface shows BOTH
 *  directions ALWAYS — 'Báo cáo Phải thu (theo khách hàng)' first, then the
 *  two TRA tables (Bảng 1 — Xe nhà, Bảng 2 — Vendor, SIL-1015 split with
 *  their own TỔNG CỘNG rows). No Phải thu / Phải trả tab pair. The section
 *  keeps its own date range + 'Phạm vi báo cáo' scope select (SIL-1295
 *  default window) and the 'Lập phiếu thu' / 'Lập phiếu chi' batch buttons
 *  (SIL-916), and every party row drills down into its not-yet-paid lots —
 *  the drill drawer opens for the direction of the table the party sits in. */
export function PhoiPhieuReportSection({ boardDateFrom = '', boardDateTo = '' }: {
  /** The board's "Khoảng ngày hẹn" window (the page's own date filter). When
   *  the user sets it, this report and its drill drawer follow THAT range —
   *  the SIL-1463 QA retest (build 0a91b366) failed the drawer for querying
   *  December while "the November range" was on screen. */
  boardDateFrom?: string;
  boardDateTo?: string;
} = {}) {
  const queryClient = useQueryClient();
  // The section keeps its own range picker (the mockup puts one ON this
  // report), defaulting to the current work period — the exact window the
  // header chip prints ("Kỳ làm việc", SIL-1295). SIL-1463 QA retest: the
  // window must NOT freeze at mount. A change of the page window — the
  // topbar month chip ("Đổi tháng cho toàn bộ báo cáo") or the board's date
  // filter — re-seeds the range (last change wins), so the report refetches
  // ("Bảng 1 figures identical in both views" was the freeze) and the drill
  // drawer always queries the window on screen. A manual edit on the
  // report's own picker sticks until the next page-window change.
  const periodRange = usePeriodRange();
  const [range, setRange] = useState(() => ({ from: periodRange.from, to: periodRange.to }));
  useEffect(() => {
    setRange({ from: periodRange.from, to: periodRange.to });
  }, [periodRange.from, periodRange.to]);
  useEffect(() => {
    if (boardDateFrom || boardDateTo) setRange({ from: boardDateFrom, to: boardDateTo });
  }, [boardDateFrom, boardDateTo]);
  const [scope, setScope] = useState<'' | 'SELF' | 'ALL' | 'UNASSIGNED'>('');
  // The party drill-down (click a party name) opens for the direction of the
  // table the party sits in; null = closed.
  const [drill, setDrill] = useState<{ kind: 'THU' | 'TRA'; party: string } | null>(null);
  // SIL-916 (KB §6.1/§6.2): the BATCH drill-down — "Lập phiếu thu" /
  // "Lập phiếu chi" over EVERY party in the window. The party drill-down
  // below (click a party name) stays the per-party variant.
  const [batchKind, setBatchKind] = useState<'THU' | 'TRA' | null>(null);
  const scopeOptions = useMemo(() => [
    { value: '', label: 'Mặc định (của tôi với kế toán)' },
    { value: 'SELF', label: 'Của tôi' },
    { value: 'ALL', label: 'Tất cả' },
    { value: 'UNASSIGNED', label: 'Chưa gán' },
  ], []);
  return (
    <div style={{ margin: '16px 0' }}>
      {/* Spec 19/10 (2.2): the block renamed from "Báo cáo tháng" carries its
       *  window in the title — "BÁO CÁO THU / TRẢ PHƠI — Ngày … – …". */}
      <h2 style={{ fontSize: 'var(--text-body-size)' }}>
        {/* KB §10.8.4 (24/11): the house date law is DD/MM/YYYY — the caption
            reads like every other date on the board, never the raw ISO pair. */}
        Báo cáo thu / trả phơi{range.from || range.to ? ` — Ngày ${formatISODate(range.from) || '…'} – ${formatISODate(range.to) || '…'}` : ''}
      </h2>
      <div className="ppc-report-controls">
        <DateRangeFields
          id="phoi-phieu-report-range"
          ariaLabel="Khoảng ngày báo cáo"
          from={range.from}
          to={range.to}
          onChange={({ from, to }) => setRange({ from, to })}
        />
        <UuiSelectField
          label="Phạm vi báo cáo"
          hideLabel
          ariaLabel="Phạm vi báo cáo"
          value={scope}
          onChange={(event) => setScope(event.target.value as typeof scope)}
          options={scopeOptions}
          width="content"
        />
        {/* SIL-916 (KB §6.1/§6.2): both directions, one place — the report
            carries "Lập phiếu thu" AND "Lập phiếu chi" so the accountant can
            raise a voucher straight from it. Each button opens the unpaid-lots
            worklist for the whole window in the direction it names; the
            stacked tables below stay as they are (both always visible). */}
        <div className="ppc-report-actions">
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            aria-label="Lập phiếu thu — báo cáo thu / trả phơi"
            title="Chọn các lô chưa thanh toán để lập phiếu thu trong kỳ này"
            onClick={() => setBatchKind('THU')}
          >
            Lập phiếu thu
          </button>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            aria-label="Lập phiếu chi — báo cáo thu / trả phơi"
            title="Chọn các lô chưa thanh toán để lập phiếu chi trong kỳ này"
            onClick={() => setBatchKind('TRA')}
          >
            Lập phiếu chi
          </button>
        </div>
      </div>
      {/* CR12-02 (SIL-1463) — the pre-card-191026160000 stacked layout: BOTH
          directions render, both always visible. Phải thu first, then the
          Phải trả area (Bảng 1 Xe nhà + Bảng 2 Vendor, SIL-1015). */}
      <PhoiPhieuReportTable
        kind="THU"
        dateFrom={range.from}
        dateTo={range.to}
        scope={scope || undefined}
        onOpenParty={(party) => setDrill({ kind: 'THU', party })}
      />
      <PhoiPhieuReportTable
        kind="TRA"
        dateFrom={range.from}
        dateTo={range.to}
        scope={scope || undefined}
        onOpenParty={(party) => setDrill({ kind: 'TRA', party })}
      />
      {drill != null && (
        <PhoiPhieuPartyLotsDrawer
          kind={drill.kind}
          party={drill.party}
          dateFrom={range.from}
          dateTo={range.to}
          scope={scope || undefined}
          onClose={() => setDrill(null)}
          onIssued={() => { void queryClient.invalidateQueries({ queryKey: qk.phoiPhieu.report(drill.kind, range.from, range.to, scope || undefined) }); void queryClient.invalidateQueries({ queryKey: qk.phoiPhieu.rowsAll }); }}
        />
      )}
      {/* SIL-916 — the batch worklist (every party in the window). */}
      {batchKind != null && (
        <PhoiPhieuPartyLotsDrawer
          kind={batchKind}
          party={null}
          dateFrom={range.from}
          dateTo={range.to}
          scope={scope || undefined}
          onClose={() => setBatchKind(null)}
          onIssued={() => { void queryClient.invalidateQueries({ queryKey: qk.phoiPhieu.report(batchKind, range.from, range.to, scope || undefined) }); void queryClient.invalidateQueries({ queryKey: qk.phoiPhieu.rowsAll }); }}
        />
      )}
    </div>
  );
}
