import { useEffect, useState, type CSSProperties } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { DRIVER_INCIDENTAL_COST_LABELS } from '@tingting/shared';

import { ApiError } from '../../lib/api';
import {
  correctPhoiPhieuRow,
  updatePhoiPhieuRowAmounts,
  type PhoiPhieuRow,
  type PhoiPhieuVoucherSource,
} from '../../api/phoiPhieuClient';
import { qk } from '../../api/keys';

// SIL-1465 — the wire adds the phiếu-thu badge flag on chi-hộ rows; the
// shared PhoiPhieuRow type predates it, so the board's cell widens locally
// (optional — an older in-flight payload renders without the chip).
export type PhoiPhieuChiHoEditRow = NonNullable<PhoiPhieuRow['chiHoRows']>[number] & { isReceipt?: boolean | null };

/** SIL-783 (id 906) — the audit reason every board invoice edit carries, the
 *  same requirement the chi-hộ detail dialog's amount edits satisfy. */
export const PHOI_INVOICE_EDIT_REASON = 'Kế toán sửa số hóa đơn trên bảng phơi phiếu';

/** Card 071026141580 — blank feeName is the sentinel: the cell falls back to
 *  the driver-cost type label (lái xe khai, SIL-807) before the generic
 *  'Chi phí'. Shared by the fee line and the board's aria labels so a screen
 *  reader hears the same fee name the cell prints. */
export function phoiChiHoFeeLabel(row: Pick<PhoiPhieuChiHoEditRow, 'feeName' | 'sourceKind' | 'costType'>): string {
  return row.feeName?.trim()
    || (row.sourceKind === 'DRIVER' && row.costType
      ? DRIVER_INCIDENTAL_COST_LABELS[row.costType as keyof typeof DRIVER_INCIDENTAL_COST_LABELS] ?? row.costType
      : null)
    || 'Chi phí';
}

interface Props {
  tripId: number;
  chiHoRow: PhoiPhieuChiHoEditRow;
  /** Accessible name — the board row's Bill/Booking plus the fee line. */
  ariaLabel: string;
  /** The line's OUT ("trả") disposition from the row's voucher preview — the
   *  payout eligibility the chip states. Absent keeps the bare approval face. */
  payout?: Pick<PhoiPhieuVoucherSource, 'included' | 'reason'> | null;
}

/** The chip face for a CONFIRMED khoản: trạng thái duyệt + payout eligibility
 *  in one read, so a slip that cannot be paid says WHY instead of silently
 *  missing from the phiếu (the payable rule: only a confirmed khoản with
 *  remaining payable money rides the phiếu chi; a settled one has none left;
 *  lái-xe khai rows are not chi-hộ on the payout road). */
export function phoiPayoutEligibilityFace(
  payout: Pick<PhoiPhieuVoucherSource, 'included' | 'reason'> | null | undefined,
): { label: string; title: string; style: CSSProperties } {
  const muted: CSSProperties = {
    display: 'inline-block', marginLeft: 6, padding: '1px 6px', borderRadius: 999,
    fontSize: 11, fontWeight: 600, lineHeight: '16px', whiteSpace: 'nowrap',
    background: '#f3f4f6', color: '#374151', border: '1px solid #d1d5db',
  };
  const ok: CSSProperties = {
    ...muted, background: '#dcfce7', color: '#166534', border: '1px solid #86efac',
  };
  if (payout?.included) {
    return { label: 'Đã đối chiếu · Lập được phiếu chi', title: 'Khoản đã đối chiếu, còn phải trả — lập được phiếu chi', style: ok };
  }
  if (payout?.reason === 'SETTLED') {
    return { label: 'Đã đối chiếu · Đã trả đủ', title: 'Khoản đã trả đủ qua phiếu — không còn phải trả', style: muted };
  }
  if (payout?.reason === 'NOT_CHI_HO') {
    return { label: 'Đã đối chiếu · Không phải chi hộ', title: 'Khoản lái xe khai không vào phiếu chi — tiền trả ghi ở tiền đường / chi phí chuyến', style: muted };
  }
  if (payout) {
    return { label: 'Đã đối chiếu · Không có phải trả', title: 'Không còn tiền phải trả trên phiếu chi', style: muted };
  }
  return { label: 'Đã đối chiếu', title: 'Khoản đã đối chiếu', style: muted };
}

/**
 * One inline Số-HĐ editor on the phơi-phiếu board (SIL-783, id 906): the
 * accountant edits the invoice number straight in the table — phoi received
 * or not — and it persists through the same update/correct split the chi-hộ
 * detail dialog uses (a confirmed row can only be *corrected*, an open row is
 * updated in place). Empty input clears the stored number (null), matching
 * the nullable column.
 */
export function PhoiPhieuInvoiceCell({ tripId, chiHoRow, ariaLabel, payout }: Props) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(chiHoRow.invoiceNumber ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const payoutFace = chiHoRow.confirmed ? phoiPayoutEligibilityFace(payout) : null;

  // The refetch after a save (or a colleague's edit landing through another
  // surface) is the truth — re-sync the draft so the stale local text can
  // never be re-committed over it.
  useEffect(() => {
    setDraft(chiHoRow.invoiceNumber ?? '');
  }, [chiHoRow.entryId, chiHoRow.invoiceNumber]);

  async function commit() {
    if (saving) return;
    const next = draft.trim();
    if (next === (chiHoRow.invoiceNumber ?? '')) return;
    setSaving(true);
    setError(null);
    const payload = {
      expectedVersion: chiHoRow.version,
      reason: PHOI_INVOICE_EDIT_REASON,
      invoiceNumber: next === '' ? null : next,
    };
    const kind = chiHoRow.sourceKind ?? 'OPS';
    try {
      // SIL-826 — the `confirmed` flag riding the board snapshot can disagree
      // with the server's CURRENT state; its 409 "Khoản chưa đối chiếu có thể
      // sửa trực tiếp." names the OTHER route. One fallback attempt on that
      // exact refusal keeps filling an empty Số HĐ working through the stale
      // snapshot; every other refusal (version drift, financial binding)
      // surfaces verbatim below instead of dying silently (SIL-826).
      try {
        if (chiHoRow.confirmed) await correctPhoiPhieuRow(chiHoRow.entryId, payload, { kind });
        else await updatePhoiPhieuRowAmounts(tripId, chiHoRow.entryId, payload, { kind });
      } catch (routeError) {
        const wrongRoute = routeError instanceof ApiError && routeError.status === 409
          && routeError.message.includes('chưa đối chiếu có thể sửa trực tiếp');
        if (!wrongRoute) throw routeError;
        if (chiHoRow.confirmed) await updatePhoiPhieuRowAmounts(tripId, chiHoRow.entryId, payload, { kind });
        else await correctPhoiPhieuRow(chiHoRow.entryId, payload, { kind });
      }
      await queryClient.invalidateQueries({ queryKey: qk.phoiPhieu.rowsAll });
    } catch (saveError) {
      setError(saveError instanceof Error && saveError.message
        ? saveError.message
        : 'Không lưu được số hóa đơn.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="ppc-invoice-line">
      <label className="ppc-invoice-fee">
        <small>{phoiChiHoFeeLabel(chiHoRow)}</small>
        <input
          className="ppc-invoice-input"
          value={draft}
          aria-label={ariaLabel}
          disabled={saving}
          placeholder="Số HĐ"
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
      </label>
      {/* SIL-1085 (K2.71) — the khoản's RECONCILIATION state on the chip
          itself. The rule says only a confirmed khoản may be issued, so a
          chip that looks exactly like a confirmed one hides a khoản the
          phiếu will skip; the badge names it before the accountant picks the
          row. It rides the snapshot's `confirmed` flag, the same flag the
          edit route splits on. */}
      {/* SIL-1465 — the Phiếu-thu chip: an isReceipt row still waiting for
          its invoice conversion (Số HĐ empty = Chờ đổi HĐ). After the convert
          the real invoice number fills the input and the chip disappears. */}
      {chiHoRow.isReceipt && !(chiHoRow.invoiceNumber ?? '').trim() && (
        <span
          title="Chờ đổi hóa đơn"
          style={{
            display: 'inline-block',
            padding: '1px 6px',
            borderRadius: 999,
            fontSize: 11,
            fontWeight: 600,
            lineHeight: '16px',
            whiteSpace: 'nowrap',
            background: '#fef3c7',
            color: '#92400e',
            border: '1px solid #fcd34d',
          }}
        >
          Phiếu thu
        </span>
      )}
      {!chiHoRow.confirmed && (
        <span className="ppc-invoice-flag" title="Khoản chưa xác nhận — sẽ không được lập phiếu cho tới khi đối chiếu">
          Chưa xác nhận
        </span>
      )}
      {/* The approval + payout-eligibility face of a confirmed khoản: the
          board states the payable rule per line, so an approved slip is
          discoverable (payable, settled, or the named reason it is not)
          instead of silently missing from the phiếu. */}
      {payoutFace && (
        <span title={payoutFace.title} style={payoutFace.style}>{payoutFace.label}</span>
      )}
      {error && <span role="alert" className="ppc-invoice-error">{error}</span>}
    </div>
  );
}
