import { Fragment, type ReactNode } from 'react';
import { formatCurrency, formatDate } from '../../lib/format';
import { billBookingReference } from '../../lib/business-reference';
import { StatusPill } from '../../components/UI';
import { NameCell } from '../../components/shared/NameCell';
import { UnmergeRevGroupAction } from '../../features/shipments/debit/UnmergeRevGroupAction';
import { Skeleton } from '../../components/shared/Skeleton';
import type { AccountingDebitBoardRow, DebitRateField } from '../../api/accountingDebitClient';
import { ExternalCostCell } from './AccountingDebitClosePage.external-cost';
import { DebitReadinessPopover } from './DebitReadinessPopover';
import { DebitCarrierWarning } from './DebitCarrierWarning';
import { RateCell } from './AccountingDebitClosePage.rate-cell';
import type { LedgerColumn } from '../../lib/column-visibility';

/**
 * The KIỂM SOÁT LÔ HÀNG board's column model (card 20260921_21).
 *
 * SIL-772 (Rev2 Phần IV.2, QA FAIL build 1ae5afcb comment 5047) — the board
 * renders the customer's LƯỚI 9 CỘT multi-line, not the old 17-track money
 * matrix that scrolled sideways at 1920px and cut TỔNG TRẢ at the right edge.
 * Each of the 9 groups is ONE column whose cell stacks its facts as labeled
 * lines; every group is `pinned`, so nothing hides behind the visibility
 * picker (the picker is gone from the page — 9/9 groups show by default).
 * All wire facts of the old matrix still render (PHÍ RU folds into Cước phải
 * trả as its 4th line; Đối soát folds into Ghi chú & Đối soát), so no data
 * left the board. `frontend/scripts/check-structure.mjs` caps a source file
 * at 400 lines; this is the widest seam in the page and it is a real one
 * (nothing here reads page state).
 */

/** The board's own identity — the DOCUMENT it renders, under the screen's H1. */
export const BOARD_CAPTION = 'Kế hoạch điều động tổng hợp';

/** SIL-1512 (LCL-04) — ONE vocabulary with the dispatch editor's helpText
 *  (DispatchPlanEditorCell "Cước trả dự kiến"): a deferred carrier payable
 *  must SAY when the price appears instead of standing as a bare 0 ₫ / dash.
 *  Adapted per surface (the editor leads with "Bỏ trống ="), the timing
 *  clause stays verbatim: "giá trả tự xác định từ bảng giá nhà xe sau khi
 *  hoàn thành chuyến (phân bổ lead/follower theo cấu hình)". */
export const CARRIER_PAYABLE_DEFERRAL_NOTE =
  'Cước trả chưa xác định — giá trả tự xác định từ bảng giá nhà xe sau khi hoàn thành chuyến (phân bổ lead/follower theo cấu hình).';

export interface CellContext {
  confirm: (requestIds: number[]) => void;
  withdraw: (requestIds: number[]) => void;
  isBusy: boolean;
  /** SIL-771 — save the row's editable 'Chi phí ngoài'. */
  saveExternalCost?: (shipmentId: number, value: number | null) => void;
  externalCostSaving?: boolean;
  /** SIL-805 — save one inline-editable rate/cost cell of the row. KB
   *  Ch.10 §10.6.1 — one row per lot: the write always lands on the LOT row
   *  (containerId null on the wire). */
  saveRate?: (shipmentId: number, field: DebitRateField, value: number) => void;
  /** SIL-805 — the ONE cell whose save is in flight (others stay editable). */
  rateSaving?: { shipmentId: number; field: DebitRateField } | null;
  /** FB-145 — true while a [Tách nhóm] refresh skeletons the cước-thu line. */
  ratesRefreshing?: boolean;
  /** Card 211026024348 — after an unmerge the board refetches. */
  onRevGroupUnmerged: () => void;
  /** FB-093 — the BKS báo khách quick edit opens on the badge cell. */
  editBillingPlate: (shipmentId: number) => void;
  editingBillingShipmentId: number | null;
  rowSelect?: { selected: boolean; toggle: () => void } | null;
  /** SIL-1435 — the phone card carries the payment-term warning as its own
   *  face fact; the shared cell must not paint it a second time inside the
   *  folded Phương tiện fact. */
  hidePaymentTermWarning?: boolean;
}

export interface DebitColumn extends LedgerColumn {
  /** The column's track class (see the stylesheet). */
  className: string;
  /** The wire value behind an auto-hide decision (unused while all 9 groups
   *  are pinned; kept for the LedgerColumn contract and the records view). */
  raw?: (row: AccountingDebitBoardRow) => string | null;
  /** The cell body — the ONE place a column's value is rendered. */
  cell: (row: AccountingDebitBoardRow, context: CellContext) => ReactNode;
}

/** SIL-1081 (K2.120, KB Ch.10 money law — 'thiếu dữ liệu hiện —, không hiện
 *  0') — a money cell with NO source value renders the em-dash, never an
 *  empty face QA reads as a broken cell and never a fabricated '0 ₫'. A REAL
 *  0 still formats '0 ₫'. Supersedes the SIL-838 blank face on this board. */
function money(value: string | null): ReactNode {
  return value == null ? '—' : formatCurrency(Number(value));
}

/** SIL-805 — the editable face of one of the 8 rate/cost cells: an inline
 * input while the lot is unlocked (chưa khóa sổ — AC2) and `saveRate` is
 * wired; the formatted text once the cost lock froze the row (sau khóa số
 * đọc thôi) or the cell renders outside the page (records view without a
 * saver). The missing face follows the KB Ch.10 money law (SIL-1081): null
 * reads the em-dash ghost on every face — input placeholder or locked text. */
function editableRate(row: AccountingDebitBoardRow, context: CellContext | undefined, field: DebitRateField, label: string, value: string | null): ReactNode {
  if (row.costLockedAt != null || context?.saveRate == null) {
    return money(value);
  }
  return (
    <RateCell
      row={row}
      field={field}
      label={label}
      value={value}
      onCommit={context.saveRate}
      saving={context.rateSaving?.shipmentId === row.shipmentId && context.rateSaving.field === field}
    />
  );
}

/** KB Ch.10 money law — 'thiếu dữ liệu hiện —, không hiện 0; tiền định dạng
 *  1,000,000 toàn phân hệ': an unpriced Phát sinh (CUS) cell renders the
 *  em-dash face, never a formatted '0 ₫' (QA 27/11: unentered cells showed
 *  '0 đ'). The CUS ledger's OTHER revenue rows park sell = 0 before kế toán
 *  prices the lot, so a wire 0 on THIS line is the unpriced face and
 *  normalizes to null — every face (editable ghost, locked text, phone card)
 *  then reads the dash. Tổng thu is untouched: the rollup is its own wire
 *  field, and 0 adds nothing to it. */
function cusPhatSinhUnpriced(value: string | null): string | null {
  return value != null && Number(value) === 0 ? null : value;
}

/** One labeled line of a multi-line money cell (Rev2: label muted, value
 *  tabular right; the label may wrap, the NUMBER never does). `rate` marks
 *  a SIL-805 inline-editable line: the value track flexes so the input
 *  fills the space left of the (wrapping) label inside the fixed track. */
function MoneyLine({ label, rate, children }: { label: string; rate?: boolean; children: ReactNode }) {
  return (
    <span className={rate ? 'debit-line debit-line--rate' : 'debit-line'}>
      <span className="debit-line__label">{label}</span>
      <span className="debit-line__value">{children}</span>
    </span>
  );
}

export const BOARD_COLUMNS: readonly DebitColumn[] = [
  {
    // Rev2 cột 1 — [Checkbox] & Lô: ngày đóng/trả, khách hàng (nhà máy /
    // tuyến đường ride the wire only after the BE adds them; see the ticket).
    // SIL-727 — a PICKABLE row renders the selection checkbox here (the same
    // useTableRowSelection state the row click drives); a LOCKED row keeps
    // the KT8 cost-state dot. The row's ✓ selection tick rides the leading
    // track (board.tsx).
    key: 'lo', label: 'Lô', className: 'debit-col--lot', pinned: true,
    cell: (row, context) => (
      <div className="record-cell-stack">
        {/* Owner sweep 27/11 — the Lô line splits: [tick + checkbox + readiness
            trigger] above, [ngày] below. With the SIL-1096 trigger (24px) on
            the same line the date measured 113px in the 9.5% track's 101px
            content box and bled into Số Bill/Book; two short lines keep every
            glyph inside the track. The four-line contract keeps its order:
            ngày, khách hàng, nhà máy, tuyến. */}
        <span className="debit-lot-ref">
          {/* §2c: the ✓ tick says WHICH row is selected — the count strip says
              HOW MANY. The 1.1em slot is always reserved so picking a row
              never shifts the date. */}
          <span className="debit-row-tick" aria-hidden="true">{context?.rowSelect?.selected ? '✓' : ''}</span>
          {context?.rowSelect && (
            <input
              type="checkbox"
              role="checkbox"
              className="debit-row-checkbox"
              checked={context.rowSelect.selected}
              aria-checked={context.rowSelect.selected}
              aria-label={`Chọn lô ${billBookingReference(row.billOrBooking) || row.code}`}
              title="Chọn lô"
              onClick={(e) => e.stopPropagation()}
              onChange={() => context.rowSelect?.toggle()}
            />
          )}
          {/* SIL-1096 (K3.5) — the readiness popover trigger on EVERY row:
              the old "Thiếu chi phí" dot now ANSWERS what is missing (4
              conditions + reason + cách bổ sung) instead of silence, and a
              complete row keeps the quiet dot so "còn thiếu gì" stays
              answerable anywhere on the board. */}
          <DebitReadinessPopover row={row} />
        </span>
        {/* SIL-701 — the date is ONE value on ONE line, on its own track line.
            SIL-865 (hotfix CR-009.1) — the Lô column's four-line contract:
            (1) ngày vận chuyển (2) tên rút gọn khách hàng (3) nhà máy
            (4) tuyến đường. The internal SHP-* code is GONE from the
            column — the Số Bill/Book track next door is the visible
            identity; a lot with no nhà máy/tuyến fact renders its own
            '—' line (SIL-876, Ch.10 §10.7.4) — never a cảng name. */}
        <span className="debit-lot-date">{row.ngay == null ? '—' : formatDate(row.ngay)}</span>
        {/* Card 191026202000: the customer name rides the shared NameCell like
            every other grid — short name on the face, full name in the tooltip.
            SIL-876 — a lot with no customer fact still owns its '—' line. */}
        {row.customerName
          ? <NameCell as="small" name={row.customerName} />
          : <small>—</small>}
        {/* SIL-838 điểm 1 (KH 15/11) — nhà máy + tuyến dưới tên KH, cả FCL
            lẫn LCL; SIL-865 — the wire serves ONLY catalog/typed nhà máy and
            route-catalog tuyến names (the cảng-pair tiers were removed).
            SIL-876 (Ch.10 §10.7.4) — the Lô cell ALWAYS renders the four
            lines; a missing fact renders its own '—' and never collapses
            the stack. */}
        <span className="debit-lot-site">{row.factoryName ?? '—'}</span>
        <span className="debit-lot-route">{row.routeName ?? '—'}</span>
      </div>
    ),
  },
  {
    // Ticket 18/11 Task 2.2b — 'Số Bill / Book' is its OWN standalone column,
    // immediately after Lô (the ref used to fold into the Lô line 1). Same
    // display formatter the Lô cell used, so the ref reads identically.
    key: 'soBillBook', label: 'Số Bill/Book', className: 'debit-col--billbook', pinned: true,
    cell: (row) => {
      const ref = billBookingReference(row.billOrBooking);
      // K3.61 — số tờ khai là display key thứ hai ngay sau Bill/Booking:
      // 'W4A-FCL-01 · W4ADEL001, W4ADEL002'. Không có tờ khai → ô giữ nguyên
      // đúng như trước (chỉ ref). KB Ch.10 §10.6.1 — one row per lot: the
      // cell ALWAYS shows the lot's merged key (mọi số tờ khai của lô).
      const declarations = row.customsNumber?.trim() || null;
      if (!declarations) return <span className="debit-bill-book">{ref}</span>;
      return (
        <span className="debit-bill-book">
          <strong>{ref}</strong>
          {` · ${declarations}`}
        </span>
      );
    },
  },
  {
    // Rev2 cột 3 — Hàng hóa & Cont. KB Ch.10 §10.6.1 (SIL-1075 ruling) — one
    // row per lot: EVERY container label of the lot renders in THIS cell.
    // (SIL-944: the LCL container-params facts + the Tách nhóm action moved
    // next door to the dedicated 'Thông số' column — K9.19 wants them OWN
    // column, not buried inline here; an LCL row's containers[] is empty, so
    // the cell reads the house dash.)
    key: 'hangHoaCont', label: 'Hàng hóa & Cont', className: 'debit-col--container', pinned: true,
    cell: (row) => {
      if (row.containers.length === 0) return '—';
      return (
        <div className="record-cell-stack">
          {row.containers.map((label) => (
            <span key={label} className="debit-cont-line">{label}</span>
          ))}
        </div>
      );
    },
  },
  {
    // SIL-944 (K9.19) — cột 'Thông số': the LCL container-params facts get
    // their OWN column — 'Lẻ · Thu: 5T · Trả: 10T' + 'Ghép cùng Bill X' —
    // lifted out of 'Hàng hóa & Cont' where QA found them buried inline
    // (build df7b2a73, three screens had no dedicated column). The Tách nhóm
    // action rides the facts (FB-093: an action never separates from the
    // state it acts on). FCL rows keep the column empty — absence is not
    // data.
    key: 'thongSo', label: 'Thông số', className: 'debit-col--thongso', pinned: true,
    cell: (row, context) => {
      if (row.lcl) {
        // SIL-734(a) — a COST-merged row (revGroupId null, costGroupId set)
        // rides the SAME shared action with dimension='COST'. A cost-locked
        // row stays blocked with the exact reason.
        const mergedGroupId = row.lcl.revGroupId ?? row.lcl.costGroupId ?? null;
        const mergedDimension = row.lcl.revGroupId != null ? 'REV' as const : 'COST' as const;
        return (
          <div className="record-cell-stack">
            <span>
              {row.lcl.label}
              {row.lcl.ghépCùngRef ? ` (Ghép cùng Bill ${row.lcl.ghépCùngRef})` : ''}
            </span>
            {mergedGroupId != null && (
              <UnmergeRevGroupAction
                id={`accounting-debit-tach-nhom-${row.shipmentId}`}
                groupId={mergedGroupId}
                dimension={mergedDimension}
                lotRef={billBookingReference(row.billOrBooking) || '—'}
                disabledReason={row.costLockedAt != null
                  ? 'Nhóm ghép đã chốt kế toán — không thể tách nhóm.'
                  : null}
                onUnmerged={context?.onRevGroupUnmerged}
              />
            )}
          </div>
        );
      }
      return '—';
    },
  },
  {
    // Rev2 cột 3 — Phương tiện. Card 161026232419 (§II.4) + FB-094: an LCL row
    // states BOTH facts — line 1 is the lot's real carrier identity next to
    // the plate that actually ran the lane, line 2 is the orange "xe ảo"
    // badge that fires only when the billing plate differs. SIL-838 điểm 2
    // (KH 15/11): MỌI dòng/cont phải đủ Tên nhà xe + BKS thực — `truckPlates`
    // mang các biển trip chưa có tên; cont nào projection riêng rỗng thì BE
    // mượn danh tính anh em cùng Bill (vd K5K5346365 ×2 cont — dòng 2 mất
    // VĂN LAN). Own-fleet trip: BE tự đặt tên 'Đội xe nội bộ SilverSea',
    // biển chạy dưới "Thực:" (QA fd0f7f14 — hàng chỉ-in-biển là FAIL).
    key: 'phuongTien', label: 'Phương tiện', className: 'debit-col--truck', pinned: true,
    cell: (row, context) => {
      const { editBillingPlate, editingBillingShipmentId } = context ?? { editBillingPlate: () => {}, editingBillingShipmentId: null };
      // K2.45 — the carrier payment-term warning (hạn thanh toán chưa xác
      // định): the amber pill under the vehicle lines quotes the server's
      // named reason verbatim (SIL-1424: the reason never carries row ids);
      // the recovery guidance rides a disclosure so the narrow board column
      // keeps one readable warning line. null keeps the cell silent. Rides
      // the Phương tiện cell — the column that names the carrier the warning
      // is about. SIL-1435: the phone card renders the SAME pill as a face
      // fact, so the folded cell copy is suppressed there (no double paint).
      const termWarningNode = row.paymentTermWarning && !context?.hidePaymentTermWarning
        ? <DebitCarrierWarning warning={row.paymentTermWarning} />
        : null;
      const phanXeNames = (labels: string[]) => labels.map((label, index) => (
        <Fragment key={`${label}-${index}`}>
          {index > 0 && ', '}
          <NameCell name={label} />
        </Fragment>
      ));
      // KB Ch.10 §10.6.1 — one row per lot: the vehicle facts read the
      // lot-level arrays (every trip of the lot, same-bill borrow included).
      const carrierLabels = row.phanXe.filter((label) => label.trim() !== '');
      const plates = (row.truckPlates ?? []).filter((plate) => plate.trim() !== '');
      const platesLine = plates.length > 0 ? plates.join(', ') : null;
      // Owner law 27/11 — a BKS never breaks mid-string ('15E-019.80' wrapping
      // as '15E-' / '019.80' is a FAIL): each plate rides its own nowrap
      // token; the ', ' between plates stays the only legal wrap point.
      const plateNodes = plates.length > 0
        ? plates.map((plate, index) => (
          <Fragment key={`${plate}-${index}`}>
            {index > 0 && ', '}
            <span className="debit-plate">{plate}</span>
          </Fragment>
        ))
        : null;
      if (row.lcl) {
        const carrierLabels = row.phanXe.filter((label) => label.trim() !== '');
        const carrier = carrierLabels.length > 0 ? phanXeNames(carrierLabels) : null;
        const actual = row.lcl.actualTruckNo?.trim() || null;
        // SIL-838 — BKS thực: Gán-xe-nhóm ghi đè (`actualTruckNo`) trước,
        // biển trip làm fallback — ô không bao giờ trống khi lô có xe.
        const thuc = actual ?? (plates.length > 0 ? plates.join(', ') : null);
        const thucNode = actual != null
          ? <span className="debit-plate">{actual}</span>
          : plateNodes;
        const billing = row.lcl.billingTruckNo?.trim() || null;
        const xeoAo = billing != null && billing !== actual ? billing : null;
        // Absence is not data: an LCL row carrying neither identity renders
        // the ONE em-dash, never an empty string or a bare "Thực: undefined".
        if (carrier == null && thuc == null && xeoAo == null) return termWarningNode ?? <span>—</span>;
        return (
          <div className="record-cell-stack">
            <span>{carrier ?? '—'} · Thực: {thucNode ?? '—'}</span>
            {/* FB-093 (card 191026100833): the badge IS the editor trigger —
                not `disabled`: the plate stays readable as text. */}
            {xeoAo != null && (
              <button
                type="button"
                className="debit-billing-badge"
                title="Sửa BKS ảo"
                aria-label={`Sửa BKS ảo: ${xeoAo}`}
                aria-expanded={editingBillingShipmentId === row.shipmentId}
                onClick={() => editBillingPlate(row.shipmentId)}
              >
                BKS ảo: {xeoAo}
              </button>
            )}
            {termWarningNode}
          </div>
        );
      }
      const billing = row.billingTruckNo?.trim() || null;
      // KB Ch.10 §10.6.1 — one row per lot: BKS báo khách rides the LOT row
      // on FCL too; the badge is the FB-093 editor (same affordance as the
      // LCL row) and hides only when it equals an actually-run plate.
      const xeoAo = billing != null && !plates.includes(billing) ? billing : null;
      if (carrierLabels.length === 0 && platesLine == null && xeoAo == null) return termWarningNode ?? '—';
      return (
        <div className="record-cell-stack">
          {carrierLabels.length > 0 && <span>{phanXeNames(carrierLabels)}</span>}
          {platesLine != null && <span>Thực: {plateNodes}</span>}
          {xeoAo != null && (
            <button
              type="button"
              className="debit-billing-badge"
              title="Sửa BKS ảo"
              aria-label={`Sửa BKS ảo: ${xeoAo}`}
              aria-expanded={editingBillingShipmentId === row.shipmentId}
              onClick={() => editBillingPlate(row.shipmentId)}
            >
              BKS ảo: {xeoAo}
            </button>
          )}
          {termWarningNode}
        </div>
      );
    },
  },
  {
    // Rev2 cột 4 — Cước phải thu: cước chính, Lạch Huyện, phụ PS, phát sinh
    // (CUS) as stacked labeled lines. FB-145: while a [Tách nhóm] refresh is
    // in flight the cước-thu line skeletons instead of painting the dissolved
    // group's stale 0₫.
    key: 'cucPhaiThu', label: 'Cước phải thu', className: 'debit-col--money-group', pinned: true,
    cell: (row, context) => (
      <div className="debit-money-group">
        <MoneyLine label="Cước thu" rate>
          {context?.ratesRefreshing
            ? <Skeleton width={64} height={16} />
            : editableRate(row, context, 'cuocThu', 'Cước thu', row.thu.cuocThu)}
          {/* K2.23 (SIL-1084) — the engine/contract price stays visible
              beside the input: the formatted placeholder vanishes the moment
              a draft exists, and an overridden cell never shows the contract
              price at all — this line is the đối chiếu anchor. The engine's
              formula note (nếu có) rides the tooltip. Absent on old wires
              (undefined) and unpriced lots (null — no fabricated data), and
              on locked rows (nothing left to edit against). */}
          {row.costLockedAt == null && row.cuocThuAuto != null && (
            <span
              className="debit-line__auto"
              title={`Giá tự tính/hợp đồng: ${formatCurrency(Number(row.cuocThuAuto))}${row.cuocThuAutoFormula ? ` — ${row.cuocThuAutoFormula}` : ''}`}
            >
              HĐ: {formatCurrency(Number(row.cuocThuAuto))}
            </span>
          )}
        </MoneyLine>
        <MoneyLine label="Lạch Huyện" rate>{editableRate(row, context, 'lachHuyen', 'Lạch Huyện', row.thu.lachHuyen)}</MoneyLine>
        <MoneyLine label="Phụ PS" rate>{editableRate(row, context, 'phuPs', 'Phụ PS', row.thu.phuPs)}</MoneyLine>
        <MoneyLine label="Phát sinh (CUS)" rate>{editableRate(row, context, 'phatSinhCus', 'Phát sinh (CUS)', cusPhatSinhUnpriced(row.thu.phatSinhCus))}</MoneyLine>
      </div>
    ),
  },
  {
    // Rev2 cột 5 — Tổng thu = cước thu + Lạch Huyện + phát sinh; the rollup
    // reads bold (the QA-passed rendering; Rev2's navy is the customer's Excel
    // face — no navy token exists in the house palette, so bold ink it is).
    key: 'tongThu', label: 'Tổng thu', className: 'debit-col--money', pinned: true,
    cell: (row) => <strong className="debit-tong-thu">{money(row.thu.tongThu)}</strong>,
  },
  {
    // Rev2 cột 6 — Cước phải trả: cước trả ĐV, Lạch Huyện ĐV, phát sinh ĐV and
    // the 4th fee line. PHÍ RU is pricing_tables rate_key='RU', shown beside
    // (not inside) Tổng trả by the service — it folds here as its labeled line
    // so the fee stays on the board without a 10th track.
    key: 'cucPhaiTra', label: 'Cước phải trả', className: 'debit-col--money-group', pinned: true,
    cell: (row, context) => (
      <div className="debit-money-group">
        <MoneyLine label="Cước trả ĐV" rate>{editableRate(row, context, 'cuocTraDv', 'Cước trả ĐV', row.tra.cuocTraDv)}</MoneyLine>
        <MoneyLine label="Lạch Huyện ĐV" rate>{editableRate(row, context, 'lachHuyenDv', 'Lạch Huyện ĐV', row.tra.lachHuyenDv)}</MoneyLine>
        <MoneyLine label="Phát sinh ĐV" rate>{editableRate(row, context, 'phatSinhDv', 'Phát sinh ĐV', row.tra.phatSinhDv)}</MoneyLine>
        <MoneyLine label="Phí RU" rate>{editableRate(row, context, 'phiRu', 'Phí RU', row.tra.phiRu)}</MoneyLine>
        {/* SIL-1512 (LCL-04) — a deferred carrier payable names WHEN the
            price appears (deferred determination after completion, lead/
            follower split) — the pre-issue bare 0 ₫ on the follower and the
            dash on the lead are never left unexplained. Post-completion the
            split numbers carry no note. */}
        {row.carrierPayableDeferred === true && (
          <p className="debit-deferred-note">{CARRIER_PAYABLE_DEFERRAL_NOTE}</p>
        )}
      </div>
    ),
  },
  {
    // Rev2 cột 7 — Tổng trả & Chi phí ngoài: the rollup line plus the SIL-771
    // editable external-cost input (công thức lợi nhuận đọc đúng trường này).
    // SIL-864 — Tổng trả reads the container line; 'Chi phí ngoài' stays the
    // LOT input (shipments.debit_external_cost, one setter per lot).
    key: 'tongTraChiPhiNgoai', label: 'Tổng trả & Chi phí ngoài', className: 'debit-col--money-group', pinned: true,
    cell: (row, context) => (
      <div className="debit-money-group">
        <span className="debit-line debit-line--stacked">
          <span className="debit-line__label">Tổng trả</span>
          <span className="debit-line__value">{money(row.tra.tong1)}</span>
        </span>
        <span className="debit-line debit-line--stacked">
          <span className="debit-line__label">Chi phí ngoài</span>
          <ExternalCostCell
            row={row}
            onCommit={context?.saveExternalCost ?? (() => {})}
            saving={context?.externalCostSaving ?? false}
          />
        </span>
        {/* SIL-1512 (LCL-04) — the Tổng trả rollup of a deferred carrier
            payable carries the same timing note as the Cước trả ĐV cell: a
            bare 0 ₫ never stands where the value is genuinely undetermined. */}
        {row.carrierPayableDeferred === true && (
          <p className="debit-deferred-note">{CARRIER_PAYABLE_DEFERRAL_NOTE}</p>
        )}
      </div>
    ),
  },
  {
    // Rev2 cột 8 — Lợi nhuận = Tổng thu − Tổng trả − Chi phí ngoài (server-side,
    // computeDebitBoardProfit). Lợi nhuận âm → ô bôi nền đỏ đậm, chữ trắng.
    key: 'loiNhuan', label: 'Lợi nhuận', className: 'debit-col--money', pinned: true,
    cell: (row) => {
      if (row.loiNhuan == null) return money(null);
      const value = Number(row.loiNhuan);
      return (
        <span className={value < 0 ? 'debit-loinhuan debit-loinhuan--negative' : 'debit-loinhuan'}>
          {formatCurrency(value)}
        </span>
      );
    },
  },
  {
    // Rev2 cột 9 — Ghi chú & Đối soát: the row's đối soát state + its two
    // actions (Xác nhận/Rút) ride with the ghi chú prose so the Rev2 nine-
    // column grid keeps every action reachable (kẹt/hợp TAGS have no wire
    // field yet; the Đối soát state is the third fact of this control column).
    // SIL-773 — a row hidden by 'Lưu - Phê duyệt từng dòng và ẩn' carries its
    // own marker so the history view still tells the hidden set apart.
    key: 'ghiChuDoiSoat', label: 'Ghi chú & Đối soát', className: 'debit-col--note', pinned: true,
    cell: (row, { confirm, withdraw, isBusy }) => {
      const requestId = row.adjustment.requestId;
      const hiddenMarker = row.debitHiddenAt != null
        ? <StatusPill variant="neutral">Đã lưu - ẩn</StatusPill>
        : null;
      const status = row.adjustment.status === 'NONE'
        ? <StatusPill variant="neutral">Chưa gửi</StatusPill>
        : row.adjustment.status === 'CONFIRMED'
          ? <StatusPill variant="success">Đã đối soát</StatusPill>
          : (
            <>
              <StatusPill variant="warn">Chờ xác nhận</StatusPill>
              <button type="button" className="btn btn--secondary btn--sm" disabled={isBusy || requestId == null} onClick={() => requestId != null && confirm([requestId])}>Xác nhận</button>
              <button type="button" className="btn btn--ghost btn--sm" disabled={isBusy || requestId == null} onClick={() => requestId != null && withdraw([requestId])}>Rút</button>
            </>
          );
      return (
        <div className="record-cell-stack">
          <span className="debit-pending">{hiddenMarker}{status}</span>
          <span className="debit-ghi-chu">{row.ghiChu ?? '—'}</span>
        </div>
      );
    },
  },
];
