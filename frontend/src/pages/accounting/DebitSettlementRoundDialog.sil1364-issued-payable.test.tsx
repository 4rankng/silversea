// SIL-1364 (FIN-04, QA 29/11 build) — the Chọn Debit payable leg for an ISSUED
// LCL group. QA repro: 2 LCL bills grouped in CUS (customer freight 180.000₫),
// Gán xe nhóm in Dispatch with 'QA R12 Carrier' at 90.000₫, both orders ISSUED
// (the carrier persists on both rows — the Dispatch list shows it), lots
// locked. On the Chốt Debit popup the Phải trả tick used to read the carrier
// as blank ('Chốt phải trả yêu cầu các lô cùng một nhà xe'), the amount as
// 'Chưa xác định' and disable Chốt đợt — although both issued rows carry the
// same carrier. The board now resolves the vendor from the issued state
// (one carrier key per row), so the dialog must: name the counterparty, read
// 90.000₫ for the payable leg (180.000₫ on the thu leg — margin 90.000₫),
// enable Chốt đợt, and close with the right body. The honest-missing guard
// stays pinned for a selection that still resolves nothing.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { DebitSettlementRoundDialog } from './DebitSettlementRoundDialog';
import type { AccountingDebitBoardRow } from '../../api/accountingDebitClient';

const CARRIER = 'QA R12 Carrier';
const DAY = '2026-11-25';

const issuedGroupRow = (over: Partial<AccountingDebitBoardRow>): AccountingDebitBoardRow => ({
  shipmentId: 0,
  code: null,
  customerName: 'KH QA R12',
  customerId: 11,
  carrierKeys: ['CUST:7'],
  ngay: DAY,
  billOrBooking: 'BL-QA-R12',
  containers: [],
  phanXe: [CARRIER],
  thu: { cuocThu: null, lachHuyen: null, phuPs: null, phatSinhCus: null, tongThu: null },
  tra: { cuocTraDv: null, lachHuyenDv: null, phatSinhDv: null, tong1: null, phiRu: null },
  chiPhiNgoai: null,
  debitHiddenAt: null,
  loiNhuan: null,
  ghiChu: null,
  adjustment: { status: 'NONE', requestId: null, requestedAt: null, confirmedAt: null },
  costLockedAt: `${DAY}T00:00:00.000Z`,
  ...over,
});

// The exact post-issue board rows the QA repro produced: Lô 1 pays the group
// rate (90.000₫), the member rides at 0₫ ("nhảy tiền"), revenue rides Lô 1
// at 180.000₫.
const issuedRows: AccountingDebitBoardRow[] = [
  issuedGroupRow({
    shipmentId: 101,
    billOrBooking: 'QA-R12-LCL-A',
    thu: { cuocThu: '180000', lachHuyen: null, phuPs: null, phatSinhCus: null, tongThu: '180000' },
    tra: { cuocTraDv: '90000', lachHuyenDv: null, phatSinhDv: null, tong1: '90000', phiRu: null },
  }),
  issuedGroupRow({
    shipmentId: 102,
    billOrBooking: 'QA-R12-LCL-B',
    thu: { cuocThu: '0', lachHuyen: null, phuPs: null, phatSinhCus: null, tongThu: '0' },
    tra: { cuocTraDv: '0', lachHuyenDv: null, phatSinhDv: null, tong1: '0', phiRu: null },
  }),
];

function renderDialog(rows: AccountingDebitBoardRow[], onSubmit = vi.fn()) {
  render(
    <DebitSettlementRoundDialog
      isOpen
      rows={rows}
      defaultDateFrom={DAY}
      defaultDateTo={DAY}
      serverError={null}
      onSubmit={onSubmit}
      onClose={vi.fn()}
      isPending={false}
      usedRounds={[]}
    />,
  );
  return { onSubmit };
}

describe('DebitSettlementRoundDialog — SIL-1364 issued LCL group payable', () => {
  it('the Phải trả tick keeps the issued carrier: no same-carrier refusal, 90.000 ₫ payable, Chốt đợt enabled', async () => {
    const { onSubmit } = renderDialog(issuedRows);
    const dialog = await screen.findByRole('dialog', { name: 'Chọn Debit — chốt đợt đối soát' });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Phải trả (cho nhà xe)' }));

    // The carrier the issued rows carry is named — no blank, no refusal.
    expect(within(dialog).queryByText('Chốt phải trả yêu cầu các lô cùng một nhà xe.')).toBeNull();
    expect(within(dialog).getAllByText(CARRIER).length).toBeGreaterThan(0);
    expect(within(dialog).getByText('90.000 ₫')).toBeInTheDocument();
    expect(within(dialog).queryByText('Chưa xác định')).toBeNull();

    fireEvent.click(within(dialog).getByRole('radio', { name: '0%' }));
    const submit = within(dialog).getByRole('button', { name: 'Chốt đợt' });
    expect(submit).not.toBeDisabled();
    fireEvent.click(submit);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      shipmentIds: [101, 102],
      dateFrom: DAY,
      dateTo: DAY,
      direction: 'TRA',
      vatRate: 0,
    })));
  });

  it('the Phải thu tick of the same issued rows reads the 180.000 ₫ revenue (margin 180k − 90k = 90k)', async () => {
    renderDialog(issuedRows);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Phải thu (từ khách hàng)' }));
    expect(within(dialog).getByText('180.000 ₫')).toBeInTheDocument();
  });

  it('a selection that still resolves no nhà xe keeps the honest guard: refusal note, Chưa xác định, Chốt đợt disabled', async () => {
    const unresolved = issuedRows.map((row) => ({
      ...row,
      carrierKeys: [] as string[],
      phanXe: [] as string[],
      tra: { cuocTraDv: null, lachHuyenDv: null, phatSinhDv: null, tong1: null, phiRu: null },
    }));
    renderDialog(unresolved);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Phải trả (cho nhà xe)' }));
    expect(within(dialog).getByText('Chốt phải trả yêu cầu các lô cùng một nhà xe.')).toBeInTheDocument();
    // FIN-04 — the block NAMES the lots still missing their phân xe (the
    // settlement guard's own refusal wording), never a silent generic stop.
    expect(within(dialog).getByText('Lô QA-R12-LCL-A, QA-R12-LCL-B chưa có phân xe.')).toBeInTheDocument();
    expect(within(dialog).getByText('Chưa xác định')).toBeInTheDocument();
    // Even with every other input picked, the unresolvable carrier keeps the
    // close disabled — the guard, not a missing field.
    fireEvent.click(within(dialog).getByRole('radio', { name: '0%' }));
    expect(within(dialog).getByRole('button', { name: 'Chốt đợt' })).toBeDisabled();
  });

  it('a MIXED pair (one lot resolved, one lot missing its phân xe) never closes as "same carrier" — the missing lot is named', async () => {
    const mixed = issuedRows.map((row) => (row.shipmentId === 102
      ? {
          ...row,
          carrierKeys: [] as string[],
          phanXe: [] as string[],
          tra: { cuocTraDv: null, lachHuyenDv: null, phatSinhDv: null, tong1: null, phiRu: null },
        }
      : row));
    renderDialog(mixed);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Phải trả (cho nhà xe)' }));
    // ONE key across the selection is not enough: the unresolved lot blocks
    // and is named.
    expect(within(dialog).getByText('Chốt phải trả yêu cầu các lô cùng một nhà xe.')).toBeInTheDocument();
    expect(within(dialog).getByText('Lô QA-R12-LCL-B chưa có phân xe.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('radio', { name: '0%' }));
    expect(within(dialog).getByRole('button', { name: 'Chốt đợt' })).toBeDisabled();
  });
});
