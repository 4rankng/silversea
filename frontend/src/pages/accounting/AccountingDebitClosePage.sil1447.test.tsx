import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { listBoard, confirmReq, withdrawReq, listRounds, reconcileUndo } = vi.hoisted(() => ({
  listBoard: vi.fn(),
  confirmReq: vi.fn(),
  withdrawReq: vi.fn(),
  listRounds: vi.fn(),
  reconcileUndo: vi.fn(),
}));

vi.mock('../../api/accountingDebitClient', () => ({
  listAccountingDebitBoard: listBoard,
  confirmRateAdjustments: confirmReq,
  withdrawRateAdjustments: withdrawReq,
  listSettlementRounds: listRounds,
  createSettlementRound: vi.fn(),
  setDebitExternalCost: vi.fn(),
  setDebitRateOverrides: vi.fn(),
  reconcileAndHideDebitLots: vi.fn(),
  unreconcileDebitLots: reconcileUndo,
  DEBIT_SETTLEMENT_ROUNDS_KEY: ['accounting-debit-settlement-rounds'],
}));

import AccountingDebitClosePage from './AccountingDebitClosePage';
import type { AccountingDebitBoardRow } from '../../api/accountingDebitClient';

// SIL-1447 (id 1920) — 'Xác nhận đối soát' chỉ báo thành công khi đã lưu
// thật; 'Hoàn tác' hiện đúng hành động của selection (hoặc giải thích rõ);
// xác nhận đối soát CÓ đường hoàn tác (lô đã ẩn quay về bảng làm việc).
const RATES = {
  cuocThu: '1000000', lachHuyen: '90000', phuPs: '200000', phatSinhCus: '500000', tongThu: '1790000',
};
const CARRIER_RATES = { cuocTraDv: '400000', lachHuyenDv: '50000', phatSinhDv: '30000', tong1: '480000', phiRu: '150000' };

function row(over: Partial<AccountingDebitBoardRow> = {}): AccountingDebitBoardRow {
  return {
    shipmentId: 1,
    code: 'SHP-26-0001',
    customerName: 'KH A',
    customerId: 11,
    carrierKeys: ['OWN'],
    ngay: '2026-09-25',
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
  };
}

function boardWith(rows: AccountingDebitBoardRow[]) {
  listBoard.mockResolvedValue({ items: rows, total: rows.length });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/accounting/chot-debit']}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AccountingDebitClosePage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

async function selectFirstRow() {
  const first = document.querySelector('.debit-board tbody tr') as HTMLElement;
  fireEvent.click(first.querySelector('input[type="checkbox"]') as HTMLElement);
}

describe('AccountingDebitClosePage SIL-1447 — honest confirm + real undo', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    listRounds.mockResolvedValue({ items: [] });
  });

  it('LỖI 1 — a plain-row selection gets no fake "Đã xác nhận đối soát"; the button routes to the real save', async () => {
    boardWith([row()]);
    renderPage();
    await screen.findByText('BL-1');
    await selectFirstRow();

    const xacNhanBtn = screen.getByRole('button', { name: /^Xác nhận đối soát/ });
    expect(xacNhanBtn).toBeDisabled();
    expect(xacNhanBtn.getAttribute('title')).toContain('Lưu & Xác nhận đối soát');
    expect(confirmReq).not.toHaveBeenCalled();
    expect(screen.queryByText(/Đã xác nhận đối soát cho/)).toBeNull();
  });

  it('LỖI 3 — Hoàn tác brings a hidden lot back to the working board (the reconcile now has an undo)', async () => {
    boardWith([row({ debitHiddenAt: '2026-11-29T09:00:00.000Z' })]);
    reconcileUndo.mockResolvedValue({ unhidden: [1] });
    renderPage();
    await screen.findByText('BL-1');
    await selectFirstRow();

    const hoanTacBtn = screen.getByRole('button', { name: 'Hoàn tác' });
    expect(hoanTacBtn).toBeEnabled();
    expect(hoanTacBtn.getAttribute('title')).toContain('đưa các lô đã ẩn về bảng làm việc');
    fireEvent.click(hoanTacBtn);

    await waitFor(() => expect(reconcileUndo.mock.calls[0]?.[0]).toEqual([1]));
    expect(await screen.findByText('Đã hoàn tác xác nhận đối soát, đưa 1 lô về bảng làm việc.')).toBeTruthy();
    expect(withdrawReq).not.toHaveBeenCalled();
  });

  it('mixed selection: Hoàn tác withdraws the adjustment request AND un-hides the lot', async () => {
    boardWith([row({
      debitHiddenAt: '2026-11-29T09:00:00.000Z',
      adjustment: { status: 'CONFIRMED', requestId: 77, requestedAt: null, confirmedAt: null },
    })]);
    withdrawReq.mockResolvedValue({ withdrawn: 1 });
    reconcileUndo.mockResolvedValue({ unhidden: [1] });
    renderPage();
    await screen.findByText('BL-1');
    await selectFirstRow();

    const hoanTacBtn = screen.getByRole('button', { name: 'Hoàn tác' });
    expect(hoanTacBtn.getAttribute('title')).toContain('rút yêu cầu điều chỉnh và đưa các lô đã ẩn');
    fireEvent.click(hoanTacBtn);

    await waitFor(() => expect(withdrawReq.mock.calls[0]?.[0]).toEqual([77]));
    await waitFor(() => expect(reconcileUndo.mock.calls[0]?.[0]).toEqual([1]));
  });

  it('LỖI 2 — Hoàn tác explains what is undoable when the selection has none', async () => {
    boardWith([row()]);
    renderPage();
    await screen.findByText('BL-1');
    await selectFirstRow();

    const hoanTacBtn = screen.getByRole('button', { name: 'Hoàn tác' });
    expect(hoanTacBtn).toBeDisabled();
    const title = hoanTacBtn.getAttribute('title') ?? '';
    expect(title).toContain('không có gì để hoàn tác');
    expect(title).toContain('Hiện dòng đã ẩn');
    expect(withdrawReq).not.toHaveBeenCalled();
    expect(reconcileUndo).not.toHaveBeenCalled();
  });
});
