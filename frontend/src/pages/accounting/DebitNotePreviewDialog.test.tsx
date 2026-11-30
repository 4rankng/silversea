/**
 * Ticket 18/11 Task 2.4 (SIL-855) — the Debit Note preview dialog's own laws:
 * - no đợt picked → the save buttons stay disabled and the dialog says why
 *   (chưa chọn đợt thì chưa thể lưu — the money gate of the chốt law);
 * - a picked đợt pulls the round's FULL lot set from the server preview and
 *   renders 100% BKS báo khách per row (the issued-line plate law) and the
 *   four closing totals as integer VN money;
 * - KB K10.37 §10.6.9 + K10.46 §10.7.4 — [Lưu] carries (roundId, lots,
 *   totals) to the page (the ONLY Công-nợ act); [Lưu và tải file XLSX] hands
 *   the preview for a NO-save XLSX export (SIL-971);
 * - a preview refusal (e.g. đợt còn lô chưa khóa chi phí) and a save/export
 *   refusal surface verbatim.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { roundPreview, roundVariance, reconcileRound } = vi.hoisted(() => ({
  roundPreview: vi.fn(),
  roundVariance: vi.fn(),
  reconcileRound: vi.fn(),
}));

vi.mock('../../api/accountingDebitClient', () => ({
  getDebitNoteRoundPreview: roundPreview,
  getDebitRoundVariance: roundVariance,
  reconcileDebitRound: reconcileRound,
  DEBIT_SETTLEMENT_ROUNDS_KEY: ['accounting-debit-settlement-rounds'],
}));

import { DebitNotePreviewDialog, type DebitNoteSavePayload } from './DebitNotePreviewDialog';
import type { DebitNoteRoundPreview, DebitSettlementRoundRow } from '../../api/accountingDebitClient';

const ROUND: DebitSettlementRoundRow = {
  id: 7,
  customerId: 11,
  customerName: 'KH A',
  direction: 'THU',
  carrierKey: 'OWN',
  carrierLabel: 'Xe công ty',
  periodKey: '2026-09',
  roundNo: 1,
  dateFrom: '2026-09-01',
  dateTo: '2026-09-15',
  amount: '3580000',
  vatRate: 0,
  vatAmount: 0,
  totalAmount: 3580000,
  ghiChu: null,
  lotCount: 2,
  createdAt: '2026-09-16T00:00:00.000Z',
};

const PREVIEW = {
  round: { id: 7, roundNo: 1, periodKey: '2026-09', direction: 'THU' as const, vatRate: 0, customerName: 'KH A' },
  items: [
    { shipmentId: 1, billOrBooking: 'BL-1001', customerName: 'KH A', billingTruckNo: '51A-123.45', net: 1790000, costLockedAt: '2026-09-24T00:00:00.000Z' },
    { shipmentId: 2, billOrBooking: 'BL-1002', customerName: null, billingTruckNo: null, net: 1790000, costLockedAt: '2026-09-24T00:00:00.000Z' },
  ],
  totals: { net: 3580000, tax: 0, gross: 3580000 },
};

function renderDialog(open = true, rounds: DebitSettlementRoundRow[] = [ROUND], error: string | null = null, canReconcile = false, onRefresh?: () => void) {
  const saves: DebitNoteSavePayload[] = [];
  const downloads: DebitNoteRoundPreview[] = [];
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <DebitNotePreviewDialog
        open={open}
        customerIds={[11]}
        rounds={rounds}
        busy={false}
        error={error}
        canReconcile={canReconcile}
        onSaveOnly={(payload) => saves.push(payload)}
        onDownloadXlsx={(preview) => downloads.push(preview)}
        onRefresh={onRefresh}
        onClose={() => {}}
      />
    </QueryClientProvider>,
  );
  return { saves, downloads };
}

/** A reconciled đợt (the QA control pair: 120.000 ₫ + a real 0₫) — the
 *  variance section must stay silent and nothing else changes. */
const RECONCILED_VARIANCE = {
  round: { id: 7, roundNo: 1, periodKey: '2026-09', direction: 'THU', vatRate: 0, closedAmount: 3580000, closedVat: 0, closedGross: 3580000 },
  items: [
    { shipmentId: 1, billOrBooking: 'BL-1001', exportNet: 1790000, closedNet: 1790000, diff: 0, exportVat: 0, closedVat: 0, mismatch: false },
    { shipmentId: 2, billOrBooking: 'BL-1002', exportNet: 1790000, closedNet: 1790000, diff: 0, exportVat: 0, closedVat: 0, mismatch: false },
  ],
  totals: { exportNet: 3580000, closedTotal: 3580000, varianceNet: 0 },
  mismatchCount: 0,
  reconciled: true,
  closedBasis: 'CHOT_RECORDED',
  history: [],
};

/** The QA Lần 12 · 2026-11 shape: chốt ghi nhận 4.638.000 ₫, phí đã khóa cho
 *  3.998.800 ₫ — chênh lệch 639.200 ₫ trên hai dòng, từng dòng nêu tên. */
const MISMATCH_VARIANCE = {
  round: { id: 7, roundNo: 1, periodKey: '2026-09', direction: 'THU', vatRate: 8, closedAmount: 4638000, closedVat: 371040, closedGross: 5009040 },
  items: [
    { shipmentId: 1, billOrBooking: 'BL-2611-A', exportNet: 1998800, closedNet: 2319000, diff: -320200, exportVat: 159904, closedVat: 185520, mismatch: true,
      components: {
        cuocGoc: { export: 1600000, closed: 1919000, diff: -319000 },
        phuPhiDau: { export: 0, closed: 0, diff: 0 },
        chiPhiDuyet: { export: 398800, closed: 400000, diff: -1200 },
        vat: { export: 159904, closed: 185520, diff: -25616 },
      } },
    { shipmentId: 2, billOrBooking: 'BL-2611-B', exportNet: 2000000, closedNet: 2319000, diff: -319000, exportVat: 160000, closedVat: 185520, mismatch: true,
      components: {
        cuocGoc: { export: 1600000, closed: 1919000, diff: -319000 },
        phuPhiDau: { export: 0, closed: 0, diff: 0 },
        chiPhiDuyet: { export: 400000, closed: 400000, diff: 0 },
        vat: { export: 160000, closed: 185520, diff: -25520 },
      } },
  ],
  totals: { exportNet: 3998800, exportVat: 319904, exportGross: 4318704, closedNet: 4638000, closedVat: 371040, closedGross: 5009040, closedTotal: 4638000, varianceNet: -639200 },
  mismatchCount: 2,
  reconciled: false,
  closedBasis: 'CHOT_RECORDED',
  history: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  roundPreview.mockResolvedValue(PREVIEW);
  roundVariance.mockResolvedValue(RECONCILED_VARIANCE);
  reconcileRound.mockResolvedValue({
    roundId: 7, roundNo: 1, periodKey: '2026-09', direction: 'THU', lotCount: 2,
    before: { amount: 4638000, vat: 371040, gross: 5009040 },
    after: { amount: 3998800, vat: 319904, gross: 4318704 },
    varianceNet: -639200, reconciledBy: 9, reconciledByName: 'Kế toán QA',
    reconciledAt: '2026-11-28T10:00:00.000Z', reason: 'đối chiếu',
  });
});

describe('DebitNotePreviewDialog (SIL-855)', () => {
  it('mở đủ rộng cho cột tiền — Modal không còn mặc định 480px (QA phải cuộn ngang)', () => {
    renderDialog();
    const surface = document.querySelector<HTMLElement>('[style*="modal-max-w"]');
    expect(surface).not.toBeNull();
    expect(surface!.style.getPropertyValue('--modal-max-w')).toBe('min(92vw, 860px)');
  });

  it('without a đợt the saves stay disabled and the dialog says why', async () => {
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    expect(roundPreview).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/Chọn đợt chốt để gom toàn bộ lô của đợt/)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Lưu' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Lưu và tải file XLSX' })).toBeDisabled();
  });

  it('a picked đợt pulls its full lot set: 100% BKS báo khách + 4 integer totals, saves carry (roundId, lots, totals)', async () => {
    const { saves } = renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lần 1 · 2026-09 · Phải thu' }));

    const table = await screen.findByRole('region', { name: 'Bảng tổng hợp Debit Note' });
    expect(roundPreview).toHaveBeenCalledWith(7);
    // Both đợt lots render, identified by SỐ BILL/BOOKING (SIL-868: the
    // internal SHP-* code never reaches the preview), with the issued-line
    // plate law per row.
    expect(table).toHaveTextContent('BL-1001');
    expect(table).toHaveTextContent('51A-123.45');
    expect(table).toHaveTextContent('BL-1002');
    expect(table).not.toHaveTextContent('SHP-');
    // No plate known → the honest dash, never a fabricated plate.
    expect(table).toHaveTextContent('—');
    // The four closing totals, integer VN money (zero digits).
    expect(table).toHaveTextContent('Tổng tiền trước thuế');
    expect(table).toHaveTextContent('3.580.000 ₫');
    expect(table).toHaveTextContent('Giảm giá');
    expect(table).toHaveTextContent('VAT');
    expect(table).toHaveTextContent('Tổng tiền sau thuế');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toEqual({
      roundId: 7,
      roundLabel: 'Lần 1 · 2026-09 · Phải thu',
      lotIds: [1, 2],
      totals: { net: 3580000, tax: 0, gross: 3580000 },
    });
  });

  it('[Lưu và tải file XLSX] hands the whole preview to the page — a NO-save export (KB K10.46 §10.7.4)', async () => {
    const { saves, downloads } = renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lần 1 · 2026-09 · Phải thu' }));
    await screen.findByRole('region', { name: 'Bảng tổng hợp Debit Note' });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu và tải file XLSX' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    // The download act carries the preview data — and NEVER the save
    // payload: nothing may reach Công nợ from this button.
    expect(downloads[0]).toEqual(PREVIEW);
    expect(saves).toHaveLength(0);
  });

  it('a save/export refusal surfaces verbatim inside the dialog (SIL-971)', async () => {
    renderDialog(true, [ROUND], 'Các lô SHP-2611-00657 đã xuất Debit Note #29. Mỗi lô đã khóa chỉ xuất trong một Debit Note duy nhất.');
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Các lô SHP-2611-00657 đã xuất Debit Note #29');
  });

  it('no đợt for the selection’s customer → the create-đợt guidance replaces the picker options', async () => {
    renderDialog(true, []);
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    expect(within(dialog).getByText(/Chưa có đợt chốt \(Lần\/Tháng\/Năm\) cho khách của lựa chọn/)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Lưu' })).toBeDisabled();
  });

  it('a preview refusal (lô chưa khóa) surfaces verbatim and keeps the saves disabled', async () => {
    roundPreview.mockRejectedValue(new Error('Đợt còn 1 lô chưa khóa chi phí: SHP-26-0002 — hãy khóa chi phí các lô (Khóa lô / Khóa & xem trước) rồi xem lại bảng xem trước.'));
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lần 1 · 2026-09 · Phải thu' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Đợt còn 1 lô chưa khóa chi phí');
    expect(screen.getByRole('button', { name: 'Lưu' })).toBeDisabled();
  });
});

// SIL-1094 (KB §3.6.5 K3.87) — cột GHI CHÚ: dòng lô ghép mang chú thích
// "Ghép xe cùng Bill [Số Bill Lô 1]"; lô không ghép để trống (absence is
// not data). The column rides the THU Debit Note table before the money.
describe('DebitNotePreviewDialog — GHI CHÚ chú thích Ghép xe cùng Bill (SIL-1094)', () => {
  it('dòng lô ghép mang "Ghép xe cùng Bill [Số Bill Lô 1]", dòng lô thường để trống', async () => {
    roundPreview.mockResolvedValue({
      ...PREVIEW,
      items: [
        { ...PREVIEW.items[0], mergeNote: 'Ghép xe cùng Bill BL-P' },
        PREVIEW.items[1],
      ],
    });
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lần 1 · 2026-09 · Phải thu' }));

    const table = await screen.findByRole('region', { name: 'Bảng tổng hợp Debit Note' });
    expect(within(table).getByText('GHI CHÚ')).toBeTruthy();
    const rows = within(table).getAllByRole('row');
    const memberRow = rows.find((row) => row.textContent?.includes('BL-1001'))!;
    expect(memberRow.querySelectorAll('td')[3]!.textContent).toBe('Ghép xe cùng Bill BL-P');
    const plainRow = rows.find((row) => row.textContent?.includes('BL-1002'))!;
    expect(plainRow.querySelectorAll('td')[3]!.textContent).toBe('');
  });
});

// SIL-855 QA fail (build 09069560): the preview footer ignored the đợt's
// recorded VAT (showed 0 ₫ / 7.904.000 ₫ while the đợt row said VAT 8% =
// 632.320 ₫ / 8.536.320 ₫) and rendered '—' BKS for lots whose plate rides
// the ĐV-assigned trip (15H-104.03). The dialog renders the server preview —
// these pins hold the footer to the QA repro's exact four numbers and the
// plate column to 100% coverage, so a regression surfaces in vitest.
describe('DebitNotePreviewDialog QA regression — đợt VAT totals + real BKS', () => {
  const VAT_ROUND: DebitSettlementRoundRow = {
    ...ROUND,
    id: 91,
    periodKey: '2026-11',
    amount: '7904000',
    vatRate: 8,
    vatAmount: 632320,
    totalAmount: 8536320,
  };
  const VAT_PREVIEW = {
    round: { id: 91, roundNo: 1, periodKey: '2026-11', direction: 'THU' as const, vatRate: 8, customerName: 'KH A' },
    items: [
      { shipmentId: 301, billOrBooking: 'BL-2611-00308', customerName: 'Long Minh', billingTruckNo: '15H-104.03', net: 3952000, costLockedAt: '2026-11-18T00:00:00.000Z' },
      { shipmentId: 310, billOrBooking: 'BL-2611-00310', customerName: 'Long Minh', billingTruckNo: '15H-104.03', net: 3952000, costLockedAt: '2026-11-18T00:00:00.000Z' },
    ],
    totals: { net: 7904000, tax: 632320, gross: 8536320 },
  };

  it('the footer carries the đợt VAT (QA numbers) and every row shows its BKS báo khách', async () => {
    roundPreview.mockResolvedValue(VAT_PREVIEW);
    const { saves } = renderDialog(true, [VAT_ROUND]);
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lần 1 · 2026-11 · Phải thu' }));

    const table = await screen.findByRole('region', { name: 'Bảng tổng hợp Debit Note' });
    // Both đợt lots render the ĐV-assigned plate — no fabricated '—' — and
    // identify by Số Bill/Booking (SIL-868), never the internal code.
    expect(table).toHaveTextContent('BL-2611-00308');
    expect(table).toHaveTextContent('BL-2611-00310');
    expect(table).not.toHaveTextContent('SHP-');
    expect(within(table).getAllByText('15H-104.03')).toHaveLength(2);
    expect(table).not.toHaveTextContent('—');
    // The four closing totals = the đợt row's recorded VAT math (8%).
    expect(table).toHaveTextContent('7.904.000 ₫');
    expect(table).toHaveTextContent('632.320 ₫');
    expect(table).toHaveTextContent('8.536.320 ₫');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toEqual({
      roundId: 91,
      roundLabel: 'Lần 1 · 2026-11 · Phải thu',
      lotIds: [301, 310],
      totals: { net: 7904000, tax: 632320, gross: 8536320 },
    });
  });
});

// SIL-1092 (K3.86 + K6.32) — a TRA (phải trả nhà xe) đợt is the BẢN KÊ CÔNG
// NỢ NHÀ XE PHẢI TRẢ: its table prints BKS THỰC + loại xe tính cước trả and
// NEVER the BKS báo khách column (the wire carries billingTruckNo null; the
// dialog renders no such column either). The THU table above stays untouched.
describe('DebitNotePreviewDialog bản kê nhàxe (SIL-1092)', () => {
  const TRA_ROUND: DebitSettlementRoundRow = {
    ...ROUND,
    id: 77,
    direction: 'TRA',
    carrierKey: 'CUST:42',
    carrierLabel: 'Nhà xe Long Minh',
    periodKey: '2026-10',
    customerName: 'KH A',
  };
  const TRA_PREVIEW = {
    round: { id: 77, roundNo: 1, periodKey: '2026-10', direction: 'TRA' as const, vatRate: 0, customerName: 'KH A' },
    items: [
      {
        shipmentId: 501, billOrBooking: 'BL-2610-00501', customerName: 'KH A',
        billingTruckNo: null, actualTruckNo: '29H-888.88, 51B-999.99',
        vehicleType: 'Xe tải 9 tấn', net: 1_000_000, costLockedAt: '2026-10-24T00:00:00.000Z',
      },
    ],
    totals: { net: 1_000_000, tax: 0, gross: 1_000_000 },
  };

  it('TRA đợt renders the nhà xe statement: BKS thực + loại xe tính cước trả, no BKS báo khách column', async () => {
    roundPreview.mockResolvedValue(TRA_PREVIEW);
    renderDialog(true, [TRA_ROUND]);
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lần 1 · 2026-10 · Phải trả' }));

    const table = await screen.findByRole('region', { name: 'Bảng bản kê công nợ nhà xe phải trả' });
    // The statement names itself + the counterparty nhà xe (the round's
    // carrier label), never the customer-plate column.
    expect(screen.getByText(/Bản kê công nợ nhà xe phải trả/)).toBeTruthy();
    expect(screen.getByText(/nhà xe: Nhà xe Long Minh/)).toBeTruthy();
    expect(within(table).getByRole('columnheader', { name: 'BKS thực' })).toBeTruthy();
    expect(within(table).getByRole('columnheader', { name: 'Loại xe tính cước trả' })).toBeTruthy();
    expect(within(table).queryByRole('columnheader', { name: 'BKS báo khách' })).toBeNull();
    // Row facts: real plates + pricing class; the billing-plate column and
    // any of its values never appear (the header-absence check above is the
    // structural pin; the note line may NAME the law in prose).
    expect(table).toHaveTextContent('29H-888.88, 51B-999.99');
    expect(table).toHaveTextContent('Xe tải 9 tấn');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Lô', 'Khách hàng', 'BKS thực', 'Loại xe tính cước trả', 'Tiền trước thuế',
    ]);
    expect(table).toHaveTextContent('1.000.000 ₫');
  });

  // SIL-1092 (K3.86/K6.32) — the reported bug: đợt THU and đợt TRA of the
  // SAME Lần·kỳ rendered two identical 'Lần 1 · 2026-11' options; the chiều
  // in the label keeps them distinguishable.
  it('dropdown distinguishes a THU and a TRA đợt of the same Lần·kỳ by chiều', async () => {
    const thuRound: DebitSettlementRoundRow = { ...ROUND, id: 201, direction: 'THU', periodKey: '2026-11', roundNo: 1 };
    const traRound: DebitSettlementRoundRow = { ...ROUND, id: 202, direction: 'TRA', carrierKey: 'CUST:42', carrierLabel: 'Nhà xe Long Minh', periodKey: '2026-11', roundNo: 1 };
    renderDialog(true, [thuRound, traRound]);
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ }));
    // Both same-Lần same-kỳ rounds appear, told apart ONLY by the chiều.
    expect(await screen.findByRole('option', { name: 'Lần 1 · 2026-11 · Phải thu' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Lần 1 · 2026-11 · Phải trả' })).toBeTruthy();
  });
});

// ─── FIN-01 (QA 28/11, đợt Lần 12 · 2026-11 · Phải thu) — the export dialog's
// mismatch alert names only the two aggregates; these pins hold the dialog to
// the line-level variance table under that alert, the reason-gated
// reconciliation for the office trio, and the SAME export gate (Save/XLSX
// unlock ONLY through the preview passing on the reconciled record). ───
describe('DebitNotePreviewDialog — FIN-01 line variance + controlled reconciliation', () => {
  const MISMATCH_ALERT = 'Tổng Debit Note lệch với đợt chốt Lần 1 · 2026-09 (#7): bảng khóa lô cho 3.998.800 ₫ + VAT 319.904 ₫ = 4.318.704 ₫, đợt đã chốt 4.638.000 ₫ + VAT 371.040 ₫ = 5.009.040 ₫.';

  function seedMismatch() {
    roundPreview.mockRejectedValue(new Error(MISMATCH_ALERT));
    roundVariance.mockResolvedValue(MISMATCH_VARIANCE);
  }

  it('a mismatched đợt renders the per-line variance table under the alert and keeps the saves disabled', async () => {
    seedMismatch();
    renderDialog(true, [ROUND], null, true);
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lần 1 · 2026-09 · Phải thu' }));

    // The standing block alert stays verbatim (scoped by text: the variance
    // summary below is an alert of its own)…
    expect(await screen.findByText(/bảng khóa lô cho 3.998.800/)).toBeTruthy();
    // …and now the variance region names the DRIFTING LINES (bill / locked /
    // closed / diff / VAT), not just the two aggregates.
    const varianceRegion = await screen.findByRole('region', { name: 'Đối chiếu chênh lệch theo lô' });
    expect(within(varianceRegion).getByText(/chênh lệch -639.200 ₫/)).toBeTruthy();
    expect(within(varianceRegion).getAllByText('BL-2611-A').length).toBeGreaterThan(0);
    expect(within(varianceRegion).getAllByText('BL-2611-B').length).toBeGreaterThan(0);
    // The per-line diffs: -320.200 and -319.000 (integer VN money).
    expect(varianceRegion).toHaveTextContent('-320.200 ₫');
    expect(varianceRegion).toHaveTextContent('-319.000 ₫');
    // VAT column rides the đợt's 8%: 1.998.800 → 159.904.
    expect(varianceRegion).toHaveTextContent('159.904 ₫');
    // Mismatched rows highlighted (a class hook the CSS paints).
    const mismatchedRows = within(varianceRegion).getAllByRole('row').filter((row) => row.className.includes('debit-round-variance__row--mismatch'));
    expect(mismatchedRows).toHaveLength(2);
    // The hard block is intact: no preview → no Save, no XLSX.
    expect(within(dialog).getByRole('button', { name: 'Lưu' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Lưu và tải file XLSX' })).toBeDisabled();
    // The office trio sees the controlled correction act.
    expect(within(varianceRegion).getByRole('button', { name: 'Đối chiếu theo phí đã khóa' })).toBeTruthy();
  });

  it('reconcile runs ONLY through the reason prompt; after it the preview passes and Save/XLSX unlock', async () => {
    seedMismatch();
    // After the reconciled write the gate re-runs: the preview passes on the
    // corrected record and the variance reads back reconciled WITH its trail.
    roundPreview.mockRejectedValueOnce(new Error(MISMATCH_ALERT)).mockResolvedValue({
      ...PREVIEW,
      totals: { net: 3998800, tax: 319904, gross: 4318704 },
    });
    roundVariance.mockResolvedValueOnce(MISMATCH_VARIANCE).mockResolvedValue({
      ...MISMATCH_VARIANCE,
      reconciled: true,
      totals: { exportNet: 3998800, closedTotal: 3998800, varianceNet: 0 },
      items: MISMATCH_VARIANCE.items.map((item) => ({ ...item, closedNet: item.exportNet, diff: 0, mismatch: false, closedVat: item.exportVat })),
      history: [{
        at: '2026-11-28T10:00:00.000Z',
        actorName: 'Kế toán QA',
        reason: 'khớp tổng theo phí đã khóa — lô khóa khi chưa đủ cước',
        beforeAmount: 4638000,
        afterAmount: 3998800,
        varianceNet: -639200,
      }],
    });
    renderDialog(true, [ROUND], null, true);
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lần 1 · 2026-09 · Phải thu' }));
    await screen.findByRole('region', { name: 'Đối chiếu chênh lệch theo lô' });

    fireEvent.click(within(screen.getByRole('region', { name: 'Đối chiếu chênh lệch theo lô' })).getByRole('button', { name: 'Đối chiếu theo phí đã khóa' }));
    // The reason prompt: empty grounds keep Confirm disabled — the reason is
    // mandatory on the FRONT line, the server guard is only the backstop.
    const reasonDialog = await screen.findByRole('dialog', { name: 'Nhập lý do' });
    const confirm = within(reasonDialog).getByRole('button', { name: 'Đối chiếu' });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(reasonDialog).getByLabelText('Lý do đối chiếu (bắt buộc)'), { target: { value: 'khớp tổng theo phí đã khóa — lô khóa khi chưa đủ cước' } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);

    // The act carries the reason verbatim to the server.
    await waitFor(() => expect(reconcileRound).toHaveBeenCalledWith(7, 'khớp tổng theo phí đã khóa — lô khóa khi chưa đủ cước'));
    // The refetched preview passes on the reconciled record → its table
    // renders the AUTHORITATIVE total, and Save/XLSX unlock through the
    // EXISTING gate (still keyed to the preview, never bypassed).
    const table = await screen.findByRole('region', { name: 'Bảng tổng hợp Debit Note' });
    expect(table).toHaveTextContent('4.318.704 ₫');
    expect(within(dialog).getByRole('button', { name: 'Lưu' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Lưu và tải file XLSX' })).toBeEnabled();
    // The variance section is gone (totals agree) and the audit trail shows
    // who/why/old→new — a corrected total is never silent. (Scoped to the
    // history box: the closed prompt's textarea can still hold the same
    // string while its exit animation plays.)
    expect(screen.queryByRole('region', { name: 'Đối chiếu chênh lệch theo lô' })).toBeNull();
    const historyBox = screen.getByText('Nhật ký đối chiếu').parentElement as HTMLElement;
    expect(within(historyBox).getByText(/khớp tổng theo phí đã khóa — lô khóa khi chưa đủ cước/)).toBeTruthy();
    expect(within(historyBox).getByText(/Kế toán QA/)).toBeTruthy();
    expect(historyBox).toHaveTextContent('4.638.000 ₫ → 3.998.800 ₫');
  });

  it('the zero-variance control stays untouched: the khớp evidence table renders, saves enabled', async () => {
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lần 1 · 2026-09 · Phải thu' }));
    await screen.findByRole('region', { name: 'Bảng tổng hợp Debit Note' });
    // SIL-1324 — a reconciled đợt NO LONGER renders silent: the khớp
    // evidence region (per-line reconciliation table) is the export's
    // audit proof, while the mismatch block stays absent.
    const okRegion = screen.getByRole('region', { name: 'Đối soát từng dòng' });
    expect(within(okRegion).getByText(/Đối soát từng dòng — khớp/)).toBeTruthy();
    expect(within(okRegion).getAllByRole('row').length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByRole('region', { name: 'Đối chiếu chênh lệch theo lô' })).toBeNull();
    expect(screen.queryByText('Nhật ký đối chiếu')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Lưu' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Lưu và tải file XLSX' })).toBeEnabled();
  });

  it('without reconciliation clearance the table still explains the block but offers no act', async () => {
    seedMismatch();
    renderDialog(); // canReconcile omitted → non-office viewer
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lần 1 · 2026-09 · Phải thu' }));
    const varianceRegion = await screen.findByRole('region', { name: 'Đối chiếu chênh lệch theo lô' });
    expect(within(varianceRegion).queryByRole('button', { name: 'Đối chiếu theo phí đã khóa' })).toBeNull();
    expect(within(varianceRegion).getByText(/Chỉ Quản trị \/ Giám đốc \/ Kế toán đối chiếu được/)).toBeTruthy();
  });

  it('a reconcile refusal surfaces verbatim inside the dialog and the block holds', async () => {
    seedMismatch();
    reconcileRound.mockRejectedValue(new Error('Đợt đã phát hành Debit Note #29 — tổng đợt chỉ đối chiếu được trước khi phát hành; hủy chứng từ (có kiểm soát) rồi đối chiếu lại.'));
    renderDialog(true, [ROUND], null, true);
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lần 1 · 2026-09 · Phải thu' }));
    await screen.findByRole('region', { name: 'Đối chiếu chênh lệch theo lô' });
    fireEvent.click(within(screen.getByRole('region', { name: 'Đối chiếu chênh lệch theo lô' })).getByRole('button', { name: 'Đối chiếu theo phí đã khóa' }));
    const reasonDialog = await screen.findByRole('dialog', { name: 'Nhập lý do' });
    fireEvent.change(within(reasonDialog).getByLabelText('Lý do đối chiếu (bắt buộc)'), { target: { value: 'thử đối chiếu đợt đã phát hành' } });
    fireEvent.click(within(reasonDialog).getByRole('button', { name: 'Đối chiếu' }));
    // SIL-971 — the refusal reads verbatim INSIDE the dialog, never silent.
    expect(await screen.findByText(/đã phát hành Debit Note #29/)).toBeTruthy();
    // The block holds: variance section still there, saves still disabled.
    expect(screen.getByRole('region', { name: 'Đối chiếu chênh lệch theo lô' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Lưu' })).toBeDisabled();
  });
});

// ─── SIL-1324 (K2.173 §2.2.9) — the per-line 4-component reconciliation ────
// The preview must carry EXPORT EVIDENCE in both directions: khớp renders
// the per-line component table (no silent export), lệch names the FIRST
// divergence (line + component), and both save acts unlock ONLY on the
// proven agreement. Cases pinned: khớp / lệch-ch_tổng (totals-only drift) /
// lệch-dòng (a line's component drifts).
describe('DebitNotePreviewDialog — SIL-1324 per-line 4-component reconciliation', () => {
  /** A line with full component pairs on both computations. */
  const lineWith = (shipmentId: number, bill: string, opts: {
    exportNet: number; closedNet: number;
    cuocGoc: [number | null, number | null];
    phuPhiDau: [number | null, number | null];
    chiPhiDuyet: [number | null, number | null];
  }) => ({
    shipmentId,
    billOrBooking: bill,
    exportNet: opts.exportNet,
    closedNet: opts.closedNet,
    diff: opts.exportNet - opts.closedNet,
    exportVat: 0,
    closedVat: 0,
    mismatch: opts.exportNet !== opts.closedNet,
    components: {
      cuocGoc: { export: opts.cuocGoc[0], closed: opts.cuocGoc[1], diff: opts.cuocGoc[0] != null && opts.cuocGoc[1] != null ? opts.cuocGoc[0]! - opts.cuocGoc[1]! : null },
      phuPhiDau: { export: opts.phuPhiDau[0], closed: opts.phuPhiDau[1], diff: opts.phuPhiDau[0] != null && opts.phuPhiDau[1] != null ? opts.phuPhiDau[0]! - opts.phuPhiDau[1]! : null },
      chiPhiDuyet: { export: opts.chiPhiDuyet[0], closed: opts.chiPhiDuyet[1], diff: opts.chiPhiDuyet[0] != null && opts.chiPhiDuyet[1] != null ? opts.chiPhiDuyet[0]! - opts.chiPhiDuyet[1]! : null },
      vat: { export: 0, closed: 0, diff: 0 },
    },
  });

  const pickRound = async () => {
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lần 1 · 2026-09 · Phải thu' }));
    await screen.findByRole('region', { name: 'Bảng tổng hợp Debit Note' });
    return dialog;
  };

  it('case KHỚP: the evidence table shows both computations per line per component and the saves open', async () => {
    roundVariance.mockResolvedValue({
      round: { id: 7, roundNo: 1, periodKey: '2026-09', direction: 'THU', vatRate: 0, closedAmount: 1520000, closedVat: 0, closedGross: 1520000 },
      items: [
        lineWith(1, 'LG28-E2E-LCL1', {
          exportNet: 1520000, closedNet: 1520000,
          cuocGoc: [1200000, 1200000], phuPhiDau: [320000, 320000], chiPhiDuyet: [0, 0],
        }),
      ],
      totals: { exportNet: 1520000, closedTotal: 1520000, varianceNet: 0 },
      componentTotals: undefined,
      firstMismatch: null,
      mismatchCount: 0,
      reconciled: true,
      closedBasis: 'CHOT_RECORDED',
      history: [],
    });
    renderDialog();
    const dialog = await pickRound();
    const okRegion = screen.getByRole('region', { name: 'Đối soát từng dòng' });
    // Both computations render per component — the khớp is EVIDENCE, not a
    // silent pass-through.
    expect(within(okRegion).getByText('Cước gốc')).toBeTruthy();
    expect(within(okRegion).getByText('Phụ phí dầu')).toBeTruthy();
    expect(within(okRegion).getByText('Chi phí đã duyệt')).toBeTruthy();
    expect(within(okRegion).getByText('VAT')).toBeTruthy();
    expect(okRegion).toHaveTextContent('1.200.000 ₫');
    expect(okRegion).toHaveTextContent('320.000 ₫');
    // First-divergence line: a khớp đợt names none.
    expect(within(okRegion).queryByText(/Điểm lệch đầu tiên/)).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Lưu' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Lưu và tải file XLSX' })).toBeEnabled();
  });

  it('case LỆCH CH_TỔNG: every line agrees but the recorded total drifted — the net component is the first divergence and the saves stay locked', async () => {
    // Legacy round: the recorded amount was corrected without the per-lot
    // bases — lines equal, aggregate off by 639.200.
    roundVariance.mockResolvedValue({
      round: { id: 7, roundNo: 1, periodKey: '2026-09', direction: 'THU', vatRate: 0, closedAmount: 4227800, closedVat: 0, closedGross: 4227800 },
      items: [
        lineWith(1, 'BL-2611-A', { exportNet: 1793800, closedNet: 1793800, cuocGoc: [1793800, 1793800], phuPhiDau: [null, null], chiPhiDuyet: [0, 0] }),
        lineWith(2, 'BL-2611-B', { exportNet: 1793800, closedNet: 1793800, cuocGoc: [1793800, 1793800], phuPhiDau: [null, null], chiPhiDuyet: [0, 0] }),
      ],
      totals: { exportNet: 3587600, closedTotal: 4226800, varianceNet: -639200 },
      firstMismatch: { shipmentId: 1, billOrBooking: 'BL-2611-A', component: 'net', diff: -639200 },
      mismatchCount: 0,
      reconciled: false,
      closedBasis: 'BOARD_FALLBACK',
      history: [],
    });
    renderDialog(true, [ROUND], null, true);
    const dialog = await pickRound();
    const varianceRegion = screen.getByRole('region', { name: 'Đối chiếu chênh lệch theo lô' });
    expect(within(varianceRegion).getByText(/Điểm lệch đầu tiên: lô BL-2611-A — tổng trước thuế \(-639\.200 ₫\)/)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Lưu' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Lưu và tải file XLSX' })).toBeDisabled();
  });

  it('case LỆCH DÒNG: the first drifting component of the first line is named and highlighted', async () => {
    roundVariance.mockResolvedValue({
      round: { id: 7, roundNo: 1, periodKey: '2026-09', direction: 'THU', vatRate: 0, closedAmount: 2420000, closedVat: 0, closedGross: 2420000 },
      items: [
        lineWith(1, 'LG28-E2E-LCL1', {
          exportNet: 1200000, closedNet: 1520000,
          cuocGoc: [1200000, 1520000], phuPhiDau: [0, 0], chiPhiDuyet: [0, 0],
        }),
        lineWith(2, 'W4A-LCL-06', {
          exportNet: 506714, closedNet: 900000,
          cuocGoc: [0, 393286], phuPhiDau: [506714, 506714], chiPhiDuyet: [0, 0],
        }),
      ],
      totals: { exportNet: 1706714, closedTotal: 2420000, varianceNet: -713286 },
      firstMismatch: { shipmentId: 1, billOrBooking: 'LG28-E2E-LCL1', component: 'cuocGoc', diff: -320000 },
      mismatchCount: 2,
      reconciled: false,
      closedBasis: 'CHOT_RECORDED',
      history: [],
    });
    renderDialog(true, [ROUND], null, true);
    const dialog = await pickRound();
    const varianceRegion = screen.getByRole('region', { name: 'Đối chiếu chênh lệch theo lô' });
    // The FIRST divergence: line 1's cước gốc — not the second line's.
    expect(within(varianceRegion).getByText(/Điểm lệch đầu tiên: lô LG28-E2E-LCL1 — cước gốc \(-320\.000 ₫\)/)).toBeTruthy();
    // Component rows render on both sides; the drifting cước gốc diff shows.
    expect(varianceRegion).toHaveTextContent('Phụ phí dầu');
    expect(varianceRegion).toHaveTextContent('506.714 ₫');
    const diffRows = within(varianceRegion).getAllByRole('row').filter((row) => row.className.includes('debit-round-variance__row--component-diff'));
    expect(diffRows.length).toBeGreaterThanOrEqual(2);
    expect(within(dialog).getByRole('button', { name: 'Lưu' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Lưu và tải file XLSX' })).toBeDisabled();
  });
});

// ─── SIL-1404 (QA đợt Lần 12 · 2026-11) — the preview's two total rows ────
// 'Tổng trước thuế' = Σ the pre-VAT rows; 'Tổng' = trước thuế + VAT (VAT 0 →
// the two rows are equal). The footer 'Tổng' renders the ROW-DERIVED gross —
// the recorded total never shows beside rows that already count their own
// components (the QA self-contradiction: 'Tổng trước thuế' 4.658.800 vs
// 'Tổng' 4.638.000 — a drop of the already-counted chi phí đã duyệt 20.800).
describe('DebitNotePreviewDialog — SIL-1404 Tổng = Tổng trước thuế + VAT (the two rows never disagree)', () => {
  const pickRound = async () => {
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lần 1 · 2026-09 · Phải thu' }));
    await screen.findByRole('region', { name: 'Bảng tổng hợp Debit Note' });
    return dialog;
  };
  const totalRows = (region: HTMLElement) => {
    const rows = within(region).getAllByRole('row');
    return {
      netRow: rows.find((row) => (row.textContent ?? '').includes('Tổng trước thuế'))!,
      tongRow: rows.find((row) => (row.textContent ?? '').includes('Tổng') && !(row.textContent ?? '').includes('Tổng trước thuế'))!,
    };
  };

  it('VAT 0: the two total rows are equal (4.658.800 ₫) — the footer never prints the stale recorded 4.638.000 ₫', async () => {
    roundVariance.mockResolvedValue({
      round: { id: 13, roundNo: 12, periodKey: '2026-11', direction: 'THU', vatRate: 0, closedAmount: 4638000, closedVat: 0, closedGross: 4638000 },
      items: [{
        shipmentId: 28265,
        billOrBooking: 'QA-E2E-1128-28265',
        exportNet: 4658800,
        closedNet: 4658800,
        diff: 0,
        exportVat: 0,
        closedVat: 0,
        mismatch: false,
        components: {
          cuocGoc: { export: 3978000, closed: 3978000, diff: 0 },
          phuPhiDau: { export: 660000, closed: 660000, diff: 0 },
          chiPhiDuyet: { export: 20800, closed: 20800, diff: 0 },
          vat: { export: 0, closed: 0, diff: 0 },
        },
      }],
      totals: {
        exportNet: 4658800, exportVat: 0, exportGross: 4658800,
        closedNet: 4658800, closedVat: 0, closedGross: 4658800,
        closedTotal: 4638000, varianceNet: 20800,
      },
      firstMismatch: null,
      mismatchCount: 0,
      reconciled: true,
      closedBasis: 'CHOT_RECORDED',
      history: [],
    });
    renderDialog();
    const dialog = await pickRound();
    const okRegion = screen.getByRole('region', { name: 'Đối soát từng dòng' });
    const { netRow, tongRow } = totalRows(okRegion);
    // 'Tổng trước thuế' = Σ the pre-VAT rows …
    expect(netRow.textContent).toContain('4.658.800 ₫');
    // … and 'Tổng' = trước thuế + VAT (VAT 0 → equal): BOTH rows agree and
    // the already-counted chi phí đã duyệt is never dropped.
    expect(tongRow.textContent).toContain('4.658.800 ₫');
    expect(tongRow.textContent).not.toContain('4.638.000 ₫');
    // Totals match → the export unlocks.
    expect(within(dialog).getByRole('button', { name: 'Lưu' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Lưu và tải file XLSX' })).toBeEnabled();
  });

  it('VAT 8%: Tổng = trước thuế + VAT (4.658.800 ₫ + 372.704 ₫ = 5.031.504 ₫), never the pre-tax sum twice', async () => {
    roundVariance.mockResolvedValue({
      round: { id: 13, roundNo: 12, periodKey: '2026-11', direction: 'THU', vatRate: 8, closedAmount: 4638000, closedVat: 371040, closedGross: 5009040 },
      items: [{
        shipmentId: 28265,
        billOrBooking: 'QA-E2E-1128-28265',
        exportNet: 4658800,
        closedNet: 4658800,
        diff: 0,
        exportVat: 372704,
        closedVat: 372704,
        mismatch: false,
        components: {
          cuocGoc: { export: 3978000, closed: 3978000, diff: 0 },
          phuPhiDau: { export: 660000, closed: 660000, diff: 0 },
          chiPhiDuyet: { export: 20800, closed: 20800, diff: 0 },
          vat: { export: 372704, closed: 372704, diff: 0 },
        },
      }],
      totals: {
        exportNet: 4658800, exportVat: 372704, exportGross: 5031504,
        closedNet: 4658800, closedVat: 372704, closedGross: 5031504,
        closedTotal: 4638000, varianceNet: 20800,
      },
      firstMismatch: null,
      mismatchCount: 0,
      reconciled: true,
      closedBasis: 'CHOT_RECORDED',
      history: [],
    });
    renderDialog();
    await pickRound();
    const okRegion = screen.getByRole('region', { name: 'Đối soát từng dòng' });
    const { netRow, tongRow } = totalRows(okRegion);
    expect(netRow.textContent).toContain('4.658.800 ₫');
    expect(tongRow.textContent).toContain('5.031.504 ₫');
    expect(tongRow.textContent).not.toContain('4.658.800 ₫');
    expect(okRegion).toHaveTextContent('372.704 ₫');
  });
});

// ─── SIL-1395 (DEB-01) — the export dialog's 409 conflict law ──────────────
// A refused save/preview load keeps the server's clear message ON SCREEN with
// its [Làm mới] remedy (refetch the preview + re-sync the page boards so
// availability re-derives from the real lot state); with no refresh hook the
// note names the close-and-reload path instead of leaving a dead button.
describe('DebitNotePreviewDialog — SIL-1395 (DEB-01) the 409 carries its message + [Làm mới]', () => {
  it('a save refusal shows the verbatim message + a working [Làm mới]', async () => {
    const onRefresh = vi.fn();
    renderDialog(true, [ROUND], 'Không thể xuất Debit Note: Lô QA-R12-RACE-A còn 1 khoản chi phí chưa được Kế toán duyệt.', false, onRefresh);
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    const alert = within(dialog).getByRole('alert');
    expect(alert.textContent).toContain('Lô QA-R12-RACE-A còn 1 khoản chi phí chưa được Kế toán duyệt.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Làm mới' }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it('a preview-load refusal shows its message + [Làm mới] refetches the preview', async () => {
    roundPreview.mockRejectedValue(new Error('Không đối chiếu được dòng QA-R12-RACE-A của đợt chốt Lần 2 · 2026-11: Lô chưa khóa chi phí — chưa có nền số liệu khóa để đối chiếu.'));
    const onRefresh = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <DebitNotePreviewDialog
          open
          customerIds={[11]}
          rounds={[ROUND]}
          initialRoundId={ROUND.id}
          busy={false}
          error={null}
          onSaveOnly={() => {}}
          onDownloadXlsx={() => {}}
          onRefresh={onRefresh}
          onClose={() => {}}
        />
      </QueryClientProvider>,
    );
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('chưa có nền số liệu khóa để đối chiếu.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Làm mới' }));
    expect(onRefresh).toHaveBeenCalledOnce();
    await waitFor(() => expect(roundPreview).toHaveBeenCalledTimes(2));
  });

  it('without a refresh hook the note names the close-and-reload path — no dead button', async () => {
    renderDialog(true, [ROUND], 'Không thể xuất Debit Note: Lô QA-R12-RACE-A còn 1 khoản chi phí chưa được Kế toán duyệt.');
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    const alert = within(dialog).getByRole('alert');
    expect(alert.textContent).toContain('Đóng hộp thoại rồi tải lại bảng.');
    expect(within(alert).queryByRole('button', { name: 'Làm mới' })).toBeNull();
  });
});

// ─── SIL-1363 acceptance (QA fail 3, staging a795bca4) — the automatic ─────
// bridge unlocks the export WITHOUT the manual reconcile dance, and the
// bridged money is counted ONCE (the lot row carries it; the named bridge row
// explains it).
describe('DebitNotePreviewDialog — SIL-1363 the automatic bridge unlocks the export', () => {
  const pickRound = async () => {
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lần 1 · 2026-09 · Phải thu' }));
    return dialog;
  };
  /** The QA shape as the server now serves it after folding the bridge: the
   *  legacy freeze's missing 660.000 ₫ phụ phí dầu rides the lot's note side
   *  through the plan's "Phát sinh đợt chốt" line — component AND totals
   *  equal on both sides at 4.658.800 ₫. */
  const seedBridged = () => {
    roundVariance.mockResolvedValue({
      round: { id: 7, roundNo: 1, periodKey: '2026-09', direction: 'THU', vatRate: 0, closedAmount: 4638000, closedVat: 0, closedGross: 4638000 },
      items: [{
        shipmentId: 1,
        billOrBooking: 'QA-E2E-1128-28265',
        exportNet: 4658800, closedNet: 4658800, diff: 0, exportVat: 0, closedVat: 0, mismatch: false,
        components: {
          cuocGoc: { export: 3978000, closed: 3978000, diff: 0 },
          phuPhiDau: { export: 660000, closed: 660000, diff: 0 },
          chiPhiDuyet: { export: 20800, closed: 20800, diff: 0 },
          vat: { export: 0, closed: 0, diff: 0 },
        },
      }],
      totals: {
        exportNet: 4658800, exportVat: 0, exportGross: 4658800,
        closedNet: 4658800, closedVat: 0, closedGross: 4658800,
        closedTotal: 4638000, varianceNet: 20800,
      },
      componentTotals: {
        cuocGoc: { export: 3978000, closed: 3978000, diff: 0 },
        phuPhiDau: { export: 660000, closed: 660000, diff: 0 },
        chiPhiDuyet: { export: 20800, closed: 20800, diff: 0 },
        vat: { export: 0, closed: 0, diff: 0 },
      },
      firstMismatch: { shipmentId: 1, billOrBooking: 'QA-E2E-1128-28265', component: 'net', diff: 20800 },
      mismatchCount: 0,
      reconciled: true,
      reconciliation: {
        lines: [{
          shipmentId: 1,
          billOrBooking: 'QA-E2E-1128-28265',
          amount: 660000,
          label: 'Phát sinh đợt chốt Lần 12 · 2026-11 — bổ sung từ bill trước (QA-E2E-1128-28265)',
        }],
        block: null,
      },
      closedBasis: 'BOARD_FALLBACK',
      history: [],
    });
    roundPreview.mockResolvedValue({
      round: { id: 7, roundNo: 1, periodKey: '2026-09', direction: 'THU' as const, vatRate: 0, customerName: 'KH A' },
      items: [
        { shipmentId: 1, billOrBooking: 'QA-E2E-1128-28265', customerName: 'KH A', billingTruckNo: '51A-123.45', net: 4658800, costLockedAt: '2026-11-28T00:00:00.000Z' },
      ],
      reconciliationLines: [{
        shipmentId: 1,
        billOrBooking: 'QA-E2E-1128-28265',
        amount: 660000,
        label: 'Phát sinh đợt chốt Lần 12 · 2026-11 — bổ sung từ bill trước (QA-E2E-1128-28265)',
      }],
      totals: { net: 4658800, tax: 0, gross: 4658800 },
    });
  };

  it('(a)+(b)+(c) Phụ phí dầu 660.000 ₫ on the note side, totals equal, saves unlock with NO reconcile act', async () => {
    seedBridged();
    const { saves } = renderDialog();
    const dialog = await pickRound();
    const okRegion = await screen.findByRole('region', { name: 'Đối soát từng dòng' });
    const table = within(okRegion).getByRole('table');
    const phuPhiRow = within(table).getAllByRole('row').find((row) => (row.textContent ?? '').startsWith('Phụ phí dầu'))!;
    expect(within(phuPhiRow).getAllByRole('cell').map((cell) => cell.textContent))
      .toEqual(['Phụ phí dầu', '660.000 ₫', '660.000 ₫', '0 ₫']);
    const tongRow = within(table).getAllByRole('row').find((row) => (row.textContent ?? '').startsWith('Tổng'))!;
    expect(within(tongRow).getAllByRole('cell').map((cell) => cell.textContent))
      .toEqual(['Tổng', '4.658.800 ₫', '4.658.800 ₫', '0 ₫']);
    // The gate opens on the automatic bridge alone — no reconcile act offered.
    expect(within(okRegion).queryByRole('button', { name: 'Đối chiếu theo phí đã khóa' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Lưu' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Lưu và tải file XLSX' })).toBeEnabled();
    // (d) the save carries Tổng đợt chốt as the note total.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
    expect(saves[0]!.totals.net).toBe(4658800);
  });

  it('the bridged money is counted ONCE — the lot row carries it, the named bridge row explains it', async () => {
    seedBridged();
    renderDialog();
    await pickRound();
    const noteTable = await screen.findByRole('region', { name: 'Bảng tổng hợp Debit Note' });
    const bridgeRow = within(noteTable).getAllByRole('row').find((row) => (row.textContent ?? '').includes('Phát sinh đợt chốt'))!;
    // ONE cell (label — money): a second money cell would double-count the
    // table against its own four closing totals.
    expect(within(bridgeRow).getAllByRole('cell')).toHaveLength(1);
    expect(bridgeRow.textContent).toContain('bổ sung từ bill trước (QA-E2E-1128-28265) — 660.000 ₫');
    const lotRow = within(noteTable).getAllByRole('row').find((row) => (row.textContent ?? '').includes('QA-E2E-1128-28265') && !(row.textContent ?? '').includes('Phát sinh'))!;
    expect(within(lotRow).getAllByRole('cell').map((cell) => cell.textContent)[4]).toBe('4.658.800 ₫');
  });

  it('the reconcile prompt names the real target: recorded → Σ số chốt từng lô, never the frozen export basis', async () => {
    roundVariance.mockResolvedValue(MISMATCH_VARIANCE);
    renderDialog(true, [ROUND], null, true);
    await pickRound();
    await screen.findByRole('region', { name: 'Đối chiếu chênh lệch theo lô' });
    fireEvent.click(within(screen.getByRole('region', { name: 'Đối chiếu chênh lệch theo lô' })).getByRole('button', { name: 'Đối chiếu theo phí đã khóa' }));
    const reasonDialog = await screen.findByRole('dialog', { name: 'Nhập lý do' });
    // The act realigns the record to the per-lot closed basis — naming the
    // frozen export number would advertise pouring the lost fuel out of it.
    expect(reasonDialog).toHaveTextContent('tổng ghi nhận 4.638.000 ₫ → 4.638.000 ₫');
    expect(reasonDialog).not.toHaveTextContent('→ 3.998.800 ₫');
  });
});
