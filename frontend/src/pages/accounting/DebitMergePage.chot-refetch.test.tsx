/**
 * SIL-1325 (K6.64) — the Chọn Debit chain on /accounting/ghep-bo-debit:
 *
 *  1. [Chốt đợt] success keeps the selection ("Đã chọn N lô" stays,
 *     [Xuất Debit Note] stays armed) — the next step of the chain
 *     Khóa lô → Chọn Debit → Xuất runs on exactly the ticked lots; the old
 *     clear forced a re-tick after every chốt.
 *  2. The đợt list (settlement-rounds) is refetched IN THIS SESSION right
 *     after the chốt (no reload) and the preview's picker preselects the
 *     just-created đợt (initialRoundId) — opening [Xuất Debit Note] right
 *     after chốt pulls the NEW đợt's preview without any manual pick.
 *  3. The Chọn Debit popup's Lần default is the smallest lần NOT yet used
 *     for the (tháng, chiều) — Lần 1 đã dùng cho tháng đó → hộp mặc định
 *     Lần 2, không còn mặc định mù Lần 1 rồi ăn 400 duplicate-lần.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DebitMergeItem } from '@tingting/shared';

const { listMergeBoard, listRounds, createRound, roundPreview, roundVariance, getBootstrap } = vi.hoisted(() => ({
  listMergeBoard: vi.fn(),
  listRounds: vi.fn(),
  createRound: vi.fn(),
  roundPreview: vi.fn(),
  roundVariance: vi.fn(),
  getBootstrap: vi.fn(),
}));

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { userId: 9, role: 'ACCOUNTANT' } }),
}));

vi.mock('../../api/accountingDebitClient', () => ({
  listSettlementRounds: listRounds,
  createSettlementRound: createRound,
  getDebitNoteRoundPreview: roundPreview,
  getDebitRoundVariance: roundVariance,
  reconcileDebitRound: vi.fn(),
  DEBIT_SETTLEMENT_ROUNDS_KEY: ['accounting-debit-settlement-rounds'],
}));
vi.mock('../../api/shipmentDebit', () => ({
  listDebitMergeBoard: listMergeBoard,
  debitMergeKeys: {
    all: ['accounting-debit-merge'] as const,
    board: (team: boolean) => ['accounting-debit-merge', 'board', team] as const,
  },
  createDebitNoteBatch: vi.fn(),
  lockShipmentCost: vi.fn(),
  unlockShipmentCost: vi.fn(),
  listPendingShipmentCostAdjustRequests: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../api/tripClient', () => ({
  tripClient: { getBootstrap },
}));

import { DebitMergePage } from './DebitMergePage';
import { ToastProvider } from '../../components/shared/Toast';
import { businessDateISO } from '../../lib/format';
import { calendarMonthRange } from '../../hooks/usePeriodRange';

const vnToday = businessDateISO();
const periodWindow = calendarMonthRange(Number(vnToday.slice(0, 4)), Number(vnToday.slice(5, 7)));
const monthKey = periodWindow.from.slice(0, 7);

const row = (shipmentId: number, bill: string): DebitMergeItem => ({
  shipmentId,
  code: `SHP-26-${shipmentId}`,
  customerId: 11,
  customerName: 'Long Minh',
  factoryName: null,
  routeName: 'Hải Phòng → Bắc Ninh',
  deliveryDate: periodWindow.from,
  billOrBookNumber: bill,
  creatorName: null,
  creatorCode: null,
  containers: [],
  revenue: { cuoc: '1200000', lachHuyen: null, phuPhi: '320000', phatSinh: null, tong: '1520000' },
  chiHo: { csht: [], lift: [], drop: [], other: [] },
  noInvoice: { gnFee: null, gnPaid: null, psFee: null, psPaid: null, fees: [] },
  control: { tongTc: '1520000', lockStatus: 'LOCKED', lockedAt: '2026-11-20T00:00:00.000Z' },
});

const roundRow = (id: number, roundNo: number) => ({
  id,
  customerId: 11,
  customerName: 'Long Minh',
  direction: 'THU' as const,
  carrierKey: 'MIXED',
  carrierLabel: null,
  periodKey: monthKey,
  roundNo,
  dateFrom: periodWindow.from,
  dateTo: periodWindow.to,
  amount: '1520000',
  vatRate: 0,
  vatAmount: 0,
  totalAmount: 1520000,
  ghiChu: null,
  lotCount: 1,
  createdAt: '2026-11-20T00:00:00.000Z',
});

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/accounting/ghep-bo-debit']}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ToastProvider>
          <DebitMergePage />
        </ToastProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  listMergeBoard.mockResolvedValue({ items: [row(151190, 'BL-CHOT-1')], total: 1 });
  getBootstrap.mockResolvedValue({ customers: [], trucks: [] });
  roundPreview.mockImplementation((roundId: number) => Promise.resolve({
    round: { id: roundId, roundNo: roundId === 6 ? 2 : 1, periodKey: monthKey, direction: 'THU' as const, vatRate: 0, customerName: 'Long Minh' },
    items: [{ shipmentId: 151190, billOrBooking: 'BL-CHOT-1', customerName: 'Long Minh', billingTruckNo: null, net: 1520000, costLockedAt: '2026-11-20T00:00:00.000Z' }],
    totals: { net: 1520000, tax: 0, gross: 1520000 },
  }));
  roundVariance.mockResolvedValue({
    round: { id: 6, roundNo: 2, periodKey: monthKey, direction: 'THU', vatRate: 0, closedAmount: 1520000, closedVat: 0, closedGross: 1520000 },
    items: [{ shipmentId: 151190, billOrBooking: 'BL-CHOT-1', exportNet: 1520000, closedNet: 1520000, diff: 0, exportVat: 0, closedVat: 0, mismatch: false }],
    totals: { exportNet: 1520000, closedTotal: 1520000, varianceNet: 0 },
    mismatchCount: 0,
    reconciled: true,
    closedBasis: 'CHOT_RECORDED',
    history: [],
  });
});

describe('DebitMergePage — SIL-1325 chốt → refetch rounds → preselect, giữ lựa chọn', () => {
  it('a fresh open defaults Lần to the smallest UNUSED lần of the seeded month (Lần 1 đã dùng → Lần 2)', async () => {
    listRounds.mockResolvedValue({ items: [roundRow(5, 1)] });
    renderPage();

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Chọn lô BL-CHOT-1' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Chọn Debit' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Chọn Debit — chốt đợt đối soát' });
    // The trigger reads the default label — next unused, not a blind Lần 1.
    const lanTrigger = within(dialog).getByRole('combobox', { name: /Lần/ });
    expect(lanTrigger).toHaveValue('Lần 2');
  });

  it('chốt keeps the selection, refetches settlement-rounds in-session, and the preview preselects the new đợt', async () => {
    listRounds.mockResolvedValueOnce({ items: [] });
    const created = roundRow(6, 2);
    createRound.mockResolvedValue(created);
    // After the chốt the refetch lands WITH the new đợt.
    listRounds.mockResolvedValue({ items: [created] });
    renderPage();

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Chọn lô BL-CHOT-1' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Chọn Debit' })[0]!);
    const dialog = await screen.findByRole('dialog', { name: 'Chọn Debit — chốt đợt đối soát' });
    fireEvent.click(within(dialog).getByLabelText('Phải thu (từ khách hàng)'));
    fireEvent.click(within(dialog).getByLabelText('0%'));
    const chotButton = within(dialog).getByRole('button', { name: 'Chốt đợt' });
    await waitFor(() => expect(chotButton).not.toBeDisabled());
    fireEvent.click(chotButton);

    // The chốt POST carries the round the popup assembled.
    await waitFor(() => expect(createRound).toHaveBeenCalledTimes(1));
    // K6.64 — the đợt list is refetched IN SESSION (second listSettlementRounds
    // call) and the toolbar still names the ticked lot: no forced re-tick
    // (the bulkbar renders twice — toolbar band + bottom band).
    await waitFor(() => expect(listRounds.mock.calls.length).toBeGreaterThanOrEqual(2));
    const bulkCounts = await screen.findAllByText('Đã chọn 1 lô');
    expect(bulkCounts.length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Đã chốt đợt Chọn Debit.')).toBeTruthy();

    // Straight to export: the preview opens with the NEW đợt preselected —
    // the preview query runs for round 6 with NO manual pick.
    fireEvent.click(screen.getAllByRole('button', { name: 'Xuất Debit Note' })[0]!);
    const preview = await screen.findByRole('dialog', { name: 'Xem trước Debit Note' });
    await waitFor(() => expect(roundPreview).toHaveBeenCalledWith(6));
    const picker = within(preview).getByRole('button', { name: /Đợt chốt \(Lần · Tháng · Năm\)/ });
    await waitFor(() => expect(picker).toHaveTextContent('Lần 2'));
  });
});
