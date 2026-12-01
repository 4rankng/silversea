/**
 * SIL-1463 QA retest (build 0a91b366) — the report window froze at mount:
 * the topbar month chip never refetched the report ("The month switcher
 * ('Tháng 11/2026') also never refetches the report — Bảng 1 figures
 * identical in both views") and the drill drawer queried December while the
 * November range was on screen ("it queries December … and ignores the
 * November range"). The window now follows the page: a month-chip period
 * change re-seeds it, the board's date filter re-seeds it when set, and the
 * drawer queries the SAME window the report prints.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getPhoiPhieuReport = vi.hoisted(() => vi.fn());
const getPhoiPhieuPartyLots = vi.hoisted(() => vi.fn());
const createPhoiPhieuVoucher = vi.hoisted(() => vi.fn());
const listPhoiPhieuStk = vi.hoisted(() => vi.fn());
vi.mock('../../api/phoiPhieuClient', () => ({ getPhoiPhieuReport, getPhoiPhieuPartyLots, createPhoiPhieuVoucher, listPhoiPhieuStk }));

const usePeriodRangeMock = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/usePeriodRange', () => ({ usePeriodRange: usePeriodRangeMock }));

import { PhoiPhieuReportSection } from './PhoiPhieuControlPage.reports';
import type { PhoiPhieuPartyLot, PhoiPhieuReportRow } from '../../api/phoiPhieuClient';

const row: PhoiPhieuReportRow = { party: 'KH Alpha', tienNang: 1000, tienHa: 2000, psKhac: 0, tongPhaiThuTra: 3000, daThuTra: 1000, conLai: 2000, ghiChu: '', soLuong: 1, phaiThu: 1000, phaiTra: 0, partyShortName: null, partyId: null, partyKind: null, isOwnFleet: false };
const grand: PhoiPhieuReportRow = { ...row, party: 'TỔNG CỘNG' };

const lot: PhoiPhieuPartyLot = {
  tripId: 1, shipmentId: 11, billOrBooking: 'YMLU1', containerNumber: 'CONT-1', departureDate: '2026-11-05',
  tienNang: 1000, tienHa: 500, psKhac: 0, total: 1500, daThuTra: 0, conLai: 1500,
  entries: [{ sourceId: 7, expectedVersion: 3, amount: 1500, bucket: 'nang' }],
};

function tree(client: QueryClient, props: { boardDateFrom?: string; boardDateTo?: string } = {}) {
  return (
    <QueryClientProvider client={client}>
      <PhoiPhieuReportSection {...props} />
    </QueryClientProvider>
  );
}

function makeClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

beforeEach(() => {
  vi.clearAllMocks();
  usePeriodRangeMock.mockReturnValue({ from: '2026-12-01', to: '2026-12-31' });
  getPhoiPhieuReport.mockResolvedValue({ rows: [row], grand });
  getPhoiPhieuPartyLots.mockResolvedValue({ items: [lot] });
  createPhoiPhieuVoucher.mockResolvedValue({ voucherId: 1, code: 'PT-1', total: 1500, entries: 1 });
  listPhoiPhieuStk.mockResolvedValue({ items: [{ id: 5, code: 'ACB', name: 'TK công ty' }] });
});

describe('SIL-1463 — the report window follows the page (no mount freeze)', () => {
  it('a month-chip window change refetches the report at the new range', async () => {
    const client = makeClient();
    const { rerender } = render(tree(client));
    await waitFor(() => expect(getPhoiPhieuReport).toHaveBeenCalledWith('TRA', expect.objectContaining({ dateFrom: '2026-12-01', dateTo: '2026-12-31' })));
    // The topbar month chip ("Đổi tháng cho toàn bộ báo cáo") moves the
    // Kỳ làm việc period — Bảng 1 / Bảng 2 must refetch, never stay frozen.
    usePeriodRangeMock.mockReturnValue({ from: '2026-11-01', to: '2026-11-30' });
    rerender(tree(client));
    await waitFor(() => expect(getPhoiPhieuReport).toHaveBeenCalledWith('TRA', expect.objectContaining({ dateFrom: '2026-11-01', dateTo: '2026-11-30' })));
    expect(getPhoiPhieuReport).toHaveBeenCalledWith('THU', expect.objectContaining({ dateFrom: '2026-11-01', dateTo: '2026-11-30' }));
    // The printed window follows too — the drawer's subtitle reads it.
    expect(screen.getByRole('heading', { name: /^Báo cáo thu \/ trả phơi — Ngày 01\/11\/2026 – 30\/11\/2026$/ })).toBeInTheDocument();
  });

  it("the board's date window drives the report AND the drill drawer when set", async () => {
    render(tree(makeClient(), { boardDateFrom: '2026-11-01', boardDateTo: '2026-11-30' }));
    // The report fetches the November board window, not the December period
    // default the month chip carries.
    await waitFor(() => expect(getPhoiPhieuReport).toHaveBeenCalledWith('THU', expect.objectContaining({ dateFrom: '2026-11-01', dateTo: '2026-11-30' })));
    expect(getPhoiPhieuReport).toHaveBeenCalledWith('TRA', expect.objectContaining({ dateFrom: '2026-11-01', dateTo: '2026-11-30' }));
    // The QA repro path: with the November range on screen, the "Lô chưa
    // thanh toán" drawer must query November (9 unpaid lots), never December
    // (0 items — the empty state QA hit).
    fireEvent.click(await screen.findByRole('button', { name: 'KH Alpha' }));
    await waitFor(() => expect(getPhoiPhieuPartyLots).toHaveBeenCalledWith('THU', 'KH Alpha', expect.objectContaining({ dateFrom: '2026-11-01', dateTo: '2026-11-30' })));
    expect(screen.getByText('Phải thu · 2026-11-01 → 2026-11-30')).toBeInTheDocument();
  });
});
