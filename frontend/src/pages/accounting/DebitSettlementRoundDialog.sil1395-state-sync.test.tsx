/**
 * SIL-1395 (DEB-01) — the Chọn Debit form must follow the REAL lot state:
 * - a picked lot losing its cost lock while the form is open (state changed
 *   mid-form) BLOCKS the submit outright — named lots, [Chốt đợt] disabled,
 *   no further submit possible;
 * - a 409 refusal reads INSIDE the popup with its [Làm mới] remedy (message
 *   clear + refresh button), never a silent or vanishing failure.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi, type Mock } from 'vitest';
import { ApiError } from '../../lib/api';
import type { AccountingDebitBoardRow } from '../../api/accountingDebitClient';
import { DebitSettlementRoundDialog } from './DebitSettlementRoundDialog';

const RATES = { cuocThu: '1000000', lachHuyen: '90000', phuPs: '200000', phatSinhCus: '500000', tongThu: '1790000' };
const CARRIER_RATES = { cuocTraDv: '400000', lachHuyenDv: '50000', phatSinhDv: '30000', tong1: '480000', phiRu: '150000' };

const row = (over: Partial<AccountingDebitBoardRow> = {}): AccountingDebitBoardRow => ({
  shipmentId: 1,
  code: 'SHP-26-0001',
  customerName: 'KH A',
  customerId: 11,
  carrierKeys: ['OWN'],
  ngay: '2026-10-05',
  billOrBooking: 'BL-1',
  containers: ['ABCZ1234567 · 40HC'],
  phanXe: ['Nhà xe A'],
  thu: { ...RATES },
  tra: { ...CARRIER_RATES },
  chiPhiNgoai: null,
  debitHiddenAt: null,
  loiNhuan: '1160000',
  ghiChu: null,
  adjustment: { status: 'NONE', requestId: null, requestedAt: null, confirmedAt: null },
  costLockedAt: '2026-09-24T00:00:00.000Z',
  ...over,
});

function renderDialog(props: {
  rows: AccountingDebitBoardRow[];
  onSubmit?: Mock;
  onRefresh?: Mock;
}) {
  const onSubmit = props.onSubmit ?? vi.fn().mockResolvedValue(undefined);
  const onRefresh = props.onRefresh ?? vi.fn();
  const view = render(
    <DebitSettlementRoundDialog
      isOpen
      rows={props.rows}
      defaultDateFrom=""
      defaultDateTo=""
      serverError={null}
      onSubmit={onSubmit}
      onRefresh={onRefresh}
      onClose={vi.fn()}
      isPending={false}
      usedRounds={[]}
    />,
  );
  return { ...view, onSubmit, onRefresh };
}

async function armSubmit() {
  await screen.findByRole('dialog', { name: 'Chọn Debit — chốt đợt đối soát' });
  fireEvent.click(screen.getByRole('radio', { name: 'Phải thu (từ khách hàng)' }));
  fireEvent.click(screen.getByRole('radio', { name: '0%' }));
  return screen.getByRole('button', { name: 'Chốt đợt' });
}

describe('SIL-1395 (DEB-01) — availability follows the real lot state', () => {
  it('blocks the submit when a picked lot loses its lock while the form is open', async () => {
    const locked = row();
    const { rerender, onSubmit, onRefresh } = renderDialog({ rows: [locked] });
    const submit = await armSubmit();
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    expect(onSubmit).toHaveBeenCalledTimes(1);

    // The state change reaches the form LIVE (board refetch → new rows prop):
    // the action reads as blocked and no further submit is possible.
    rerender(
      <DebitSettlementRoundDialog
        isOpen
        rows={[{ ...locked, costLockedAt: null }]}
        defaultDateFrom=""
        defaultDateTo=""
        serverError={null}
        onSubmit={onSubmit}
        onRefresh={onRefresh}
        onClose={vi.fn()}
        isPending={false}
      />,
    );
    const blocked = await screen.findByRole('alert');
    expect(blocked.textContent).toContain('BL-1');
    expect(blocked.textContent).toContain('không thể chốt đợt');
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(onSubmit).toHaveBeenCalledTimes(1);

    // The named remedy: [Làm mới] re-derives availability from real state.
    fireEvent.click(within(blocked).getByRole('button', { name: 'Làm mới' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('keeps the submit armed while every picked lot stays locked', async () => {
    const { onSubmit } = renderDialog({ rows: [row()] });
    const submit = await armSubmit();
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
  });
});

describe('SIL-1395 (DEB-01) — a 409 refusal carries its message + [Làm mới]', () => {
  it('surfaces the server message inside the popup with a working refresh', async () => {
    const conflict = new ApiError(
      409,
      { error: 'Lô hàng đã khóa chi phí. Cần Quản trị, Giám đốc hoặc Kế toán mở khóa (kèm lý do) để chỉnh sửa chi phí.' },
      'Lô hàng đã khóa chi phí. Cần Quản trị, Giám đốc hoặc Kế toán mở khóa (kèm lý do) để chỉnh sửa chi phí.',
    );
    const onSubmit = vi.fn().mockRejectedValue(conflict);
    const { onRefresh } = renderDialog({ rows: [row()], onSubmit });
    const submit = await armSubmit();
    fireEvent.click(submit);

    const refusal = await screen.findByText(/Lô hàng đã khóa chi phí/);
    expect(refusal).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Làm mới' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    // The refresh clears the stale refusal so the form re-derives from state.
    await waitFor(() => expect(screen.queryByText(/Lô hàng đã khóa chi phí/)).toBeNull());
  });
});
