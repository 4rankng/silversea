/**
 * SIL-1401 (DEB-02) — the Chọn Debit popup's round selector on the QA repro:
 * a fresh lot (Long Minh, month 11/2026) opened with the default Lần 12 —
 * ALREADY CLOSED for that (khách, tháng, chiều) — and Chốt đợt ate the
 * server's duplicate-lần 400.
 *
 * Pinned contract:
 *  - a lần already chốt for the current (khách, tháng, chiều) renders in the
 *    Lần selector disabled + labelled «đã đóng»;
 *  - the default is the SMALLEST OPEN lần of that key (SIL-1325 law,
 *    exhausted-safe): the default never names a closed lần;
 *  - SIL-1451: the band grows past 12 — an exhausted Lần 1–12 range opens
 *    the NEXT Lần (13) as the default and submits with it (the đợt creates
 *    it); the no-open-Lần backstop keeps the explicit-choice block;
 *  - a failed act carries the picked chiều + VAT into the NEXT open (the
 *    operator fixes only the Lần); the pages keep the lot selection.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DebitSettlementRoundDialog } from './DebitSettlementRoundDialog';
import type { AccountingDebitBoardRow } from '../../api/accountingDebitClient';

const row = (over: Partial<AccountingDebitBoardRow> = {}): AccountingDebitBoardRow => ({
  shipmentId: 901,
  code: 'SHP-26-0901',
  customerName: 'Long Minh',
  customerId: 7,
  carrierKeys: [],
  ngay: '2026-11-05',
  billOrBooking: 'LM-111',
  containers: [],
  phanXe: [],
  thu: { cuocThu: '1520000', lachHuyen: null, phuPs: null, phatSinhCus: null, tongThu: '1520000' },
  tra: { cuocTraDv: null, lachHuyenDv: null, phatSinhDv: null, tong1: null, phiRu: null },
  chiPhiNgoai: null,
  loiNhuan: null,
  ghiChu: null,
  adjustment: { status: 'NONE', requestId: null, requestedAt: null, confirmedAt: null },
  debitHiddenAt: null,
  costLockedAt: '2026-11-20T00:00:00.000Z',
  ...over,
});

/** THU đợt already chốt for Long Minh, 2026-11. */
const usedThu = (roundNo: number) => ({ roundNo, periodKey: '2026-11', direction: 'THU' as const });

type DialogProps = Parameters<typeof DebitSettlementRoundDialog>[0];

function mountDialog(over: Partial<DialogProps> = {}) {
  const onSubmit = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <DebitSettlementRoundDialog
      isOpen
      rows={[row()]}
      defaultDateFrom=""
      defaultDateTo=""
      serverError={null}
      isPending={false}
      usedRounds={[]}
      onSubmit={onSubmit}
      onClose={onClose}
      {...over}
    />,
  );
  return { view, onSubmit, onClose };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('SIL-1401 — the Chọn Debit round selector never suggests a closed lần', () => {
  it('defaults to the smallest OPEN lần of (tháng, chiều) and renders closed slots disabled + «đã đóng»', async () => {
    mountDialog({ usedRounds: [usedThu(1), usedThu(2)] });

    // Pick the chiều: the default re-keys to that direction's open slots.
    fireEvent.click(screen.getByLabelText('Phải thu (từ khách hàng)'));
    const lanTrigger = screen.getByRole('combobox', { name: /Lần/ });
    await waitFor(() => expect(lanTrigger).toHaveValue('Lần 3'));

    // The closed slots read disabled + labelled, the open ones are armed
    // (react-aria omits aria-disabled on enabled options).
    fireEvent.click(lanTrigger);
    const closedOption = await screen.findByRole('option', { name: 'Lần 1 — đã đóng' });
    expect(closedOption.getAttribute('aria-disabled')).toBe('true');
    const openOption = screen.getByRole('option', { name: 'Lần 3' });
    expect(openOption.getAttribute('aria-disabled')).not.toBe('true');
  });

  it('an exhausted Lần 1–12 range opens the NEXT Lần (13) and submits with it — never dead-ends', async () => {
    const { onSubmit } = mountDialog({ usedRounds: Array.from({ length: 12 }, (_, i) => usedThu(i + 1)) });

    fireEvent.click(screen.getByLabelText('Phải thu (từ khách hàng)'));
    fireEvent.click(screen.getByLabelText('0%'));
    // SIL-1451 — the band grows past 12: the default is the NEXT Lần (13,
    // the slot that creates the new đợt), explained BEFORE [Chốt đợt]; the
    // 12 chốt slots stay disabled + «— đã đóng»; submit carries roundNo 13.
    const lanTrigger = screen.getByRole('combobox', { name: /Lần/ });
    await waitFor(() => expect(lanTrigger).toHaveValue('Lần 13'));
    expect(screen.getByTestId('dsr-round-next-note').textContent).toContain('đợt này tạo Lần 13 mới');
    expect(screen.queryByTestId('dsr-round-exhausted-note')).toBeNull();
    expect(screen.queryByTestId('dsr-round-closed-note')).toBeNull();
    const chot = screen.getByRole('button', { name: 'Chốt đợt' });
    expect(chot).not.toBeDisabled();
    fireEvent.click(chot);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ roundNo: 13, direction: 'THU', vatRate: 0, month: 11, year: 2026 }));

    fireEvent.click(lanTrigger);
    expect((await screen.findByRole('option', { name: 'Lần 12 — đã đóng' })).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('option', { name: 'Lần 13' }).getAttribute('aria-disabled')).not.toBe('true');
  });

  it('a different chiều of an exhausted range re-opens slots (the closed set is direction-keyed)', async () => {
    // TRA carries no closed đợt: the default arms Lần 1 and no block note
    // renders — the exhaustion is bound to the (tháng, chiều) key. The row
    // carries one nhà xe so the TRA pair check passes.
    mountDialog({ rows: [row({ phanXe: ['Nhà xe A'], carrierKeys: ['carrier-a'] })], usedRounds: Array.from({ length: 12 }, (_, i) => usedThu(i + 1)) });
    fireEvent.click(screen.getByLabelText('Phải trả (cho nhà xe)'));
    fireEvent.click(screen.getByLabelText('0%'));
    const lanTrigger = screen.getByRole('combobox', { name: /Lần/ });
    await waitFor(() => expect(lanTrigger).toHaveValue('Lần 1'));
    expect(screen.queryByTestId('dsr-round-closed-note')).toBeNull();
    expect(screen.queryByTestId('dsr-round-exhausted-note')).toBeNull();
    expect(screen.getByRole('button', { name: 'Chốt đợt' })).not.toBeDisabled();
  });

  it('reopening after a failed act keeps the picked chiều + VAT (the operator fixes only the Lần)', async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error('Lần 2 đã chốt cho khách hàng này trong tháng 11/2026.'));
    const view = render(
      <DebitSettlementRoundDialog
        isOpen
        rows={[row()]}
        defaultDateFrom=""
        defaultDateTo=""
        serverError={null}
        isPending={false}
        usedRounds={[usedThu(1)]}
        onSubmit={onSubmit}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByLabelText('Phải thu (từ khách hàng)'));
    fireEvent.click(screen.getByLabelText('5%'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Chốt đợt' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Chốt đợt' }));
    // The refusal reads INSIDE the popup (pattern catch surface), never silent.
    expect(await screen.findByText('Lần 2 đã chốt cho khách hàng này trong tháng 11/2026.')).toBeTruthy();

    // Close + reopen: the chiều + VAT survive; only the Lần needs fixing.
    view.rerender(
      <DebitSettlementRoundDialog
        isOpen={false}
        rows={[row()]}
        defaultDateFrom=""
        defaultDateTo=""
        serverError={null}
        isPending={false}
        usedRounds={[usedThu(1)]}
        onSubmit={onSubmit}
        onClose={vi.fn()}
      />,
    );
    view.rerender(
      <DebitSettlementRoundDialog
        isOpen
        rows={[row()]}
        defaultDateFrom=""
        defaultDateTo=""
        serverError={null}
        isPending={false}
        usedRounds={[usedThu(1)]}
        onSubmit={onSubmit}
        onClose={vi.fn()}
      />,
    );
    expect((screen.getByLabelText('Phải thu (từ khách hàng)') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('5%') as HTMLInputElement).checked).toBe(true);
    // The default re-derives past the closed Lần 1 (the failed lần was 2).
    await waitFor(() => expect(screen.getByRole('combobox', { name: /Lần/ })).toHaveValue('Lần 2'));
  });

  it('SIL-1423 — an unknown đợt feed preselects NOTHING («— chọn Lần —») and demands an explicit pick', async () => {
    const onSubmit = vi.fn();
    render(
      <DebitSettlementRoundDialog
        isOpen
        rows={[row()]}
        defaultDateFrom=""
        defaultDateTo=""
        serverError={null}
        isPending={false}
        onSubmit={onSubmit}
        onClose={vi.fn()}
      />,
    );
    const lanTrigger = screen.getByRole('combobox', { name: /Lần/ });
    // usedRounds undefined = the feed has not landed: no default, no blind
    // Lần 1 that may already be chốt (the QA 400 class this ticket kills).
    expect(lanTrigger).toHaveValue('');

    fireEvent.click(screen.getByLabelText('Phải thu (từ khách hàng)'));
    fireEvent.click(screen.getByLabelText('0%'));
    expect(screen.getByTestId('dsr-round-unknown-note').textContent).toContain('Hãy chọn Lần rõ ràng');
    expect(screen.getByRole('button', { name: 'Chốt đợt' })).toBeDisabled();

    // An explicit pick is honoured — the only way to close on an unknown feed.
    fireEvent.click(lanTrigger);
    fireEvent.click(await screen.findByRole('option', { name: 'Lần 2' }));
    const chot = screen.getByRole('button', { name: 'Chốt đợt' });
    expect(chot).not.toBeDisabled();
    fireEvent.click(chot);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ roundNo: 2, direction: 'THU', vatRate: 0 }));
  });

  it('SIL-1423 — the default derives only when the đợt feed lands (preselect from known data)', async () => {
    const props = {
      isOpen: true,
      rows: [row()],
      defaultDateFrom: '',
      defaultDateTo: '',
      serverError: null,
      isPending: false,
      onSubmit: vi.fn(),
      onClose: vi.fn(),
    };
    const view = render(<DebitSettlementRoundDialog {...props} usedRounds={undefined} />);
    expect(screen.getByRole('combobox', { name: /Lần/ })).toHaveValue('');
    // Feed lands: the smallest OPEN Lần of the key becomes the default.
    view.rerender(<DebitSettlementRoundDialog {...props} usedRounds={[usedThu(1)]} />);
    await waitFor(() => expect(screen.getByRole('combobox', { name: /Lần/ })).toHaveValue('Lần 2'));
  });
});
