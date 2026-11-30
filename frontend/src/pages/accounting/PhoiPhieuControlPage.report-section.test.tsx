import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getPhoiPhieuReport = vi.hoisted(() => vi.fn());
const getPhoiPhieuPartyLots = vi.hoisted(() => vi.fn());
const createPhoiPhieuVoucher = vi.hoisted(() => vi.fn());
const listPhoiPhieuStk = vi.hoisted(() => vi.fn());
vi.mock('../../api/phoiPhieuClient', () => ({ getPhoiPhieuReport, getPhoiPhieuPartyLots, createPhoiPhieuVoucher, listPhoiPhieuStk }));

import { PhoiPhieuReportSection } from './PhoiPhieuControlPage.reports';
import type { PhoiPhieuPartyLot, PhoiPhieuReportRow } from '../../api/phoiPhieuClient';
import { businessDateISO } from '../../lib/format';
import { calendarMonthRange } from '../../hooks/usePeriodRange';

const row: PhoiPhieuReportRow = { party: 'KH Alpha', tienNang: 1000, tienHa: 2000, psKhac: 0, tongPhaiThuTra: 3000, daThuTra: 1000, conLai: 2000, ghiChu: '', soLuong: 1, phaiThu: 1000, phaiTra: 0, partyShortName: null, partyId: null, partyKind: null, isOwnFleet: false };
const grand: PhoiPhieuReportRow = { party: 'TỔNG CỘNG', tienNang: 1000, tienHa: 2000, psKhac: 0, tongPhaiThuTra: 3000, daThuTra: 1000, conLai: 2000, ghiChu: '', soLuong: 1, phaiThu: 1000, phaiTra: 0, partyShortName: null, partyId: null, partyKind: null, isOwnFleet: false };

const lot = (over: Partial<PhoiPhieuPartyLot>): PhoiPhieuPartyLot => ({
  tripId: 1, shipmentId: 11, billOrBooking: 'YMLU1', containerNumber: 'CONT-1', departureDate: '2026-10-05',
  tienNang: 1000, tienHa: 500, psKhac: 0, total: 1500, daThuTra: 0, conLai: 1500,
  entries: [{ sourceId: 7, expectedVersion: 3, amount: 1500, bucket: 'nang' }],
  ...over,
});

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PhoiPhieuReportSection />
    </QueryClientProvider>,
  );
  return client;
}

beforeEach(() => {
  vi.clearAllMocks();
  getPhoiPhieuReport.mockResolvedValue({ rows: [row], grand });
  getPhoiPhieuPartyLots.mockResolvedValue({ items: [] });
  createPhoiPhieuVoucher.mockResolvedValue({ voucherId: 1, code: 'PT-1', total: 1500, entries: 1 });
  listPhoiPhieuStk.mockResolvedValue({ items: [{ id: 5, code: 'ACB', name: 'TK công ty' }] });
});

// Card 191026160000, CR12-02 (SIL-1463 UAT restore) — "Báo cáo tháng" is the
// Báo cáo thu / trả phơi section with its own date range and BOTH directions
// stacked and always visible (the PHẢI THU / PHẢI TRẢ tab pair is gone), and
// every party row drills into the unpaid lots.
describe('Báo cáo thu / trả phơi section', () => {
  it('renders the section title, its own range, and BOTH directions stacked', async () => {
    renderSection();
    // Spec 19/10 (2.2): the heading carries the window — "… — Ngày … – …".
    // KB §10.8.4 (24/11): the house date law — DD/MM/YYYY, never the raw ISO pair.
    expect(screen.getByRole('heading', { name: /^Báo cáo thu \/ trả phơi — Ngày \d{2}\/\d{2}\/\d{4} – \d{2}\/\d{2}\/\d{4}$/ })).toBeInTheDocument();
    // CR12-02: the pre-card stacked shape is back — the Phải thu table AND
    // the two Phải trả tables (Xe nhà + Vendor) all render, no tab pair.
    expect(await screen.findAllByRole('columnheader', { name: 'Tổng' })).not.toHaveLength(0);
    expect(screen.getAllByRole('columnheader', { name: 'Phải thu' }).length).toBeGreaterThan(0);
    expect((await screen.findAllByRole('columnheader', { name: 'Phải trả' })).length).toBe(2);
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
    // Both directions fetch on mount: the stacked section reads the whole
    // window once, not one direction at a time.
    await waitFor(() => expect(getPhoiPhieuReport).toHaveBeenCalledWith('THU', expect.anything()));
    await waitFor(() => expect(getPhoiPhieuReport).toHaveBeenCalledWith('TRA', expect.anything()));
    // Default window = the current work period (SIL-1295) — the header chip's
    // range, month end included. Derive the expected bounds exactly like the
    // component does — the Vietnam business date — not a UTC `toISOString()`
    // day, which lags it by a day between 00:00 and 07:00 Vietnam time and
    // made this test red every morning.
    const today = businessDateISO();
    const monthStart = `${today.slice(0, 7)}-01`;
    const monthEnd = calendarMonthRange(Number(today.slice(0, 4)), Number(today.slice(5, 7))).to;
    expect(getPhoiPhieuReport).toHaveBeenCalledWith('THU', expect.objectContaining({ dateFrom: monthStart, dateTo: monthEnd, scope: undefined }));
    expect(getPhoiPhieuReport).toHaveBeenCalledWith('TRA', expect.objectContaining({ dateFrom: monthStart, dateTo: monthEnd, scope: undefined }));
  });

  it('CR12-02: the Phải trả area keeps the Xe nhà / Vendor split below the Phải thu table', async () => {
    renderSection();
    // The THU caption comes first; both TRA captions follow it in one stack.
    expect(await screen.findByText('Báo cáo Phải thu (theo khách hàng)')).toBeInTheDocument();
    expect(screen.getByText('Bảng 1 — Xe nhà (Silver Sea)')).toBeInTheDocument();
    expect(screen.getByText('Bảng 2 — Nhà xe ngoài (Vendor)')).toBeInTheDocument();
  });

  it('clicking the party opens the drill-down of its not-yet-paid lots', async () => {
    getPhoiPhieuPartyLots.mockResolvedValue({ items: [
      lot({}),
      lot({ tripId: 2, shipmentId: 12, billOrBooking: 'YMLU2', containerNumber: 'CONT-2', total: 700, conLai: 700, tienNang: 700, tienHa: 0, entries: [{ sourceId: 8, expectedVersion: 1, amount: 700, bucket: 'nang' }] }),
    ] });
    renderSection();
    // Both directions render now: click the party INSIDE the Phải thu table.
    const thuTable = await screen.findByRole('region', { name: 'Báo cáo Phải thu (theo khách hàng)' });
    fireEvent.click(await within(thuTable).findByRole("button", { name: "KH Alpha" }));
    expect(await screen.findByRole('dialog', { name: /Lô chưa thanh toán — KH Alpha/ })).toBeInTheDocument();
    expect(getPhoiPhieuPartyLots).toHaveBeenCalledWith('THU', 'KH Alpha', expect.objectContaining({ scope: undefined }));
    // The lot breakdown rides the summary's own families.
    expect(await screen.findByText('YMLU1')).toBeInTheDocument();
    expect(screen.getByText('YMLU2')).toBeInTheDocument();
  });

  it('clicking a party in the Phải trả table opens the drawer for THAT direction', async () => {
    renderSection();
    const vendorTable = await screen.findByRole('region', { name: 'Bảng 2 — Nhà xe ngoài (Vendor)' });
    fireEvent.click(await within(vendorTable).findByRole("button", { name: "KH Alpha" }));
    expect(await screen.findByRole('dialog', { name: /Lô chưa thanh toán — KH Alpha/ })).toBeInTheDocument();
    expect(getPhoiPhieuPartyLots).toHaveBeenCalledWith('TRA', 'KH Alpha', expect.objectContaining({ scope: undefined }));
  });

  it('CR12-02: the desktop row carries NO standalone Lô chưa thanh toán button — the party link is the one trigger', async () => {
    // The customer flagged the duplicate visible trigger (SIL-878) as layout
    // noise: the desktop cell shows ONLY the party name, whose tooltip names
    // the drill-down; the labeled button stays on the phone card (SIL-874).
    renderSection();
    const thuTable = await screen.findByRole('region', { name: 'Báo cáo Phải thu (theo khách hàng)' });
    expect(within(thuTable).queryByRole('button', { name: 'Lô chưa thanh toán' })).toBeNull();
    const partyLink = await within(thuTable).findByRole("button", { name: "KH Alpha" });
    expect(partyLink).toHaveAttribute('title', 'Bấm để xem các lô chưa thanh toán');
    fireEvent.click(partyLink);
    expect(await screen.findByRole('dialog', { name: /Lô chưa thanh toán — KH Alpha/ })).toBeInTheDocument();
  });

  it('SIL-874 retest: the mobile carrier card carries a visible Lô chưa thanh toán action opening the same drawer', async () => {
    // QA fail build 61999831 at 390/360px — the desktop table is hidden
    // (ledger-desktop) so its triggers measured 0×0 and the drawer could not
    // be opened at all. The phone card is the LedgerRecordList render of the
    // same row; its action must drill into the same party drawer.
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: /max-width:\s*640px/.test(query),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })));
    try {
      getPhoiPhieuPartyLots.mockResolvedValue({ items: [lot({})] });
      renderSection();
      const card = await screen.findByRole('article', { name: 'KH Alpha' });
      fireEvent.click(within(card).getByRole('button', { name: 'Lô chưa thanh toán' }));
      expect(await screen.findByRole('dialog', { name: /Lô chưa thanh toán — KH Alpha/ })).toBeInTheDocument();
      expect(getPhoiPhieuPartyLots).toHaveBeenCalledWith('THU', 'KH Alpha', expect.objectContaining({ scope: undefined }));
      // The TỔNG CỘNG card is a sum, not a party — no drill-down action on it.
      const grandCard = screen.getByRole('article', { name: 'TỔNG CỘNG' });
      expect(within(grandCard).queryByRole('button', { name: 'Lô chưa thanh toán' })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('the drill-down batch bar ticks rows, totals the phiếu, and issues one batch voucher', async () => {
    getPhoiPhieuPartyLots.mockResolvedValue({ items: [
      lot({}),
      lot({ tripId: 2, shipmentId: 12, billOrBooking: 'YMLU2', containerNumber: 'CONT-2', total: 700, conLai: 700, tienNang: 700, tienHa: 0, entries: [{ sourceId: 8, expectedVersion: 1, amount: 700, bucket: 'nang' }] }),
    ] });
    renderSection();
    const thuTable = await screen.findByRole('region', { name: 'Báo cáo Phải thu (theo khách hàng)' });
    fireEvent.click(await within(thuTable).findByRole("button", { name: "KH Alpha" }));
    const drawer = await screen.findByRole('dialog', { name: /Lô chưa thanh toán — KH Alpha/ });
    // Wait for the lots to land before touching the bar.
    await within(drawer).findByText('YMLU1');
    // The bar starts empty and explains the gate.
    expect(within(drawer).getByRole('region', { name: 'Thanh hành động lập phiếu hàng loạt' })).toHaveTextContent('Chưa chọn lô nào');
    // Tick one row via its selection checkbox → the bar totals THAT phiếu.
    // (react-aria has no Vietnamese strings yet: the fallback label is English.)
    fireEvent.click(within(drawer).getByRole('checkbox', { name: /Select 1|Chọn 1/ }));
    const bar = within(drawer).getByRole('region', { name: 'Thanh hành động lập phiếu hàng loạt' });
    expect(bar).toHaveTextContent('Đã chọn 1 lô');
    expect(bar).toHaveTextContent('1.500');
    // Select-all adds the second lot.
    fireEvent.click(within(drawer).getByRole('checkbox', { name: /Select All|Chọn tất cả/ }));
    expect(bar).toHaveTextContent('Đã chọn 2 lô');
    expect(bar).toHaveTextContent('2.200');
    // Without an STK the phiếu button stays dark, with a reason.
    const issue = within(bar).getByRole('button', { name: /Xác nhận lập phiếu thu \(2\)/ });
    expect(issue).toBeDisabled();
    fireEvent.click(within(bar).getByRole('button', { name: 'Tài khoản chi (STK)' }));
    fireEvent.click(await screen.findByRole('option', { name: 'ACB - TK công ty' }));
    expect(issue).toBeEnabled();
    fireEvent.click(issue);
    await waitFor(() => expect(createPhoiPhieuVoucher).toHaveBeenCalledTimes(1));
    // SIL-1030 — "ngày chi" of the phiếu form rides the request; the date is
    // today by default, so pin the fields that stay stable.
    expect(createPhoiPhieuVoucher).toHaveBeenCalledWith(expect.objectContaining({
      tripIds: [1, 2], direction: 'IN', treasuryAccountId: 5,
    }));
    // The drawer stays open and names the issued phiếu.
    expect(await screen.findByText(/Đã lập phiếu PT-1/)).toHaveTextContent('1 khoản, tổng 1.500');
  });
});

// SIL-916 (KB §6.1/§6.2) — the report carries BOTH "Lập phiếu thu" and
// "Lập phiếu chi": the accountant raises a voucher in either direction
// straight from the report. Each button opens the unpaid-lots worklist for
// the WHOLE window (every party) in the direction it names; CR12-02 — the
// stacked tables below never flip, both directions stay visible.
describe('SIL-916 — Lập phiếu thu / Lập phiếu chi ở Báo cáo thu / trả phơi', () => {
  it('offers both directions and opens the batch worklist for the one it names', async () => {
    getPhoiPhieuPartyLots.mockResolvedValue({ items: [
      lot({ tripId: 1, party: 'KH Alpha' }),
      lot({ tripId: 2, shipmentId: 12, billOrBooking: 'YMLU2', containerNumber: 'CONT-2', total: 700, conLai: 700, tienNang: 700, tienHa: 0, party: 'KH Beta', entries: [{ sourceId: 8, expectedVersion: 1, amount: 700, bucket: 'nang' }] }),
    ] });
    renderSection();
    // The visible label is the KB's "Lập phiếu thu" / "Lập phiếu chi"; the
    // accessible name adds the section, because the board strip above carries
    // its own "Lập phiếu chi" (a different action on a different scope).
    expect(screen.getByRole('button', { name: 'Lập phiếu thu — báo cáo thu / trả phơi' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Lập phiếu chi — báo cáo thu / trả phơi' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Lập phiếu thu — báo cáo thu / trả phơi' }));
    const drawer = await screen.findByRole('dialog', { name: /Lô chưa thanh toán — tất cả đối tác/ });
    // The worklist crosses parties, so every row names whose money it is.
    expect(await within(drawer).findByRole('columnheader', { name: 'Đối tác' })).toBeTruthy();
    expect(within(drawer).getByText('KH Alpha')).toBeTruthy();
    expect(within(drawer).getByText('KH Beta')).toBeTruthy();
    // The batch read asks for NO party — every party in the window.
    await waitFor(() => expect(getPhoiPhieuPartyLots).toHaveBeenCalledWith('THU', null, expect.objectContaining({ scope: undefined })));
  });

  it('CR12-02: opens the batch worklist for its direction and the stacked tables stay up', async () => {
    renderSection();
    await screen.findByRole('columnheader', { name: 'Phải thu' });
    fireEvent.click(screen.getByRole('button', { name: 'Lập phiếu chi — báo cáo thu / trả phơi' }));
    // The worklist runs TRA over the whole window…
    await waitFor(() => expect(getPhoiPhieuPartyLots).toHaveBeenCalledWith('TRA', null, expect.objectContaining({ scope: undefined })));
    // …while the stacked board keeps BOTH directions visible (nothing flips).
    expect(screen.getAllByRole('columnheader', { name: 'Phải thu' }).length).toBeGreaterThan(0);
    expect((await screen.findAllByRole('columnheader', { name: 'Phải trả' })).length).toBe(2);
  });

  it('keeps the per-party drill-down: clicking a party still opens ITS drawer', async () => {
    getPhoiPhieuPartyLots.mockResolvedValue({ items: [lot({ tripId: 1, party: 'KH Alpha' })] });
    renderSection();
    const thuTable = await screen.findByRole('region', { name: 'Báo cáo Phải thu (theo khách hàng)' });
    fireEvent.click(await within(thuTable).findByRole("button", { name: "KH Alpha" }));
    const drawer = await screen.findByRole('dialog', { name: /Lô chưa thanh toán — KH Alpha/ });
    // The per-party drawer knows its party from its title — no party column.
    expect(within(drawer).queryByRole('columnheader', { name: 'Đối tác' })).toBeNull();
    await waitFor(() => expect(getPhoiPhieuPartyLots).toHaveBeenCalledWith('THU', 'KH Alpha', expect.objectContaining({ scope: undefined })));
  });
});
