import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../api/phoiPhieuClient', () => ({
  updatePhoiPhieuAccountantNote: vi.fn(),
  listPhoiPhieuRows: vi.fn(),
  listPhoiPhieuStk: vi.fn(),
  listPhoiPhieuTruckAssignments: vi.fn(),
  getPhoiPhieuReport: vi.fn(),
  getPhoiPhieuPartyLots: vi.fn(),
  assignPhoiPhieuTruckAccountant: vi.fn(),
  createPhoiPhieuVoucher: vi.fn(),
  correctPhoiPhieuRow: vi.fn(),
  updatePhoiPhieuRowAmounts: vi.fn(),
  // SIL-1223 — the row body opens the row's "Chi tiết tiền đường" now, so the
  // dialog's read endpoint is part of this board's interaction contract.
  getPhoiPhieuTienDuong: vi.fn(),
  getPhoiPhieuChiHo: vi.fn(),
  confirmPhoiPhieuTienDuong: vi.fn(),
  voidPhoiPhieuRow: vi.fn(),
  updatePhoiPhieuMeta: vi.fn(),
}));

import PhoiPhieuControlPage from './PhoiPhieuControlPage';
import * as client from '../../api/phoiPhieuClient';
import type { PhoiPhieuRow } from '../../api/phoiPhieuClient';
import { qk } from '../../api/keys';

/** SIL-1223 (owner ruling) — the row body opens the row's detail; the pick
 *  for the bulk phiếu lives in the per-row ô Chọn (cột 'Chọn' quay lại,
 *  mẫu phone LedgerRecordList). These cases pin the selection half of that
 *  contract, so a later refactor cannot quietly take the pick away (or let a
 *  body press / a row button queue a voucher). */

const row = (over: Partial<PhoiPhieuRow>): PhoiPhieuRow => ({
  tripId: 1,
  tripCode: 'TRP-1',
  shipmentId: 11,
  shipmentCode: 'SHP-1',
  billOrBooking: null,
  customerName: 'KH A',
  routeName: 'Tuyến A',
  containerNumber: 'CONT-1',
  containerTypeLabel: "40'HC",
  cargoWeightKg: 1000,
  // Card 20260928_172 — the type's rated capacity, distinct from cargo weight.
  containerPayloadKg: 26500,
  liftSite: 'Lạch Huyện',
  dropSite: 'Cát Hải',
  plateNumber: '60C-1',
  driverName: 'Tài xế A',
  departureDate: '2026-09-29',
  transportDate: '2026-09-29',
  tripStatus: 'IN_TRANSIT',
  chiHoThu: 100,
  chiHoTra: 0,
  tienDuong: 50,
  eligibleIn: 0,
  eligibleOut: 1,
  cusDispatchNotes: [],
  driverNote: null,
  confirmable: true,
  openSources: [],
  ...over,
});

function renderBoard(items: PhoiPhieuRow[]) {
  vi.mocked(client.listPhoiPhieuRows).mockResolvedValue({ items });
  vi.mocked(client.listPhoiPhieuStk).mockResolvedValue({ items: [] });
  vi.mocked(client.listPhoiPhieuTruckAssignments).mockResolvedValue({ assignments: [], unassignedTrucks: [], accountants: [] });
  vi.mocked(client.getPhoiPhieuReport).mockResolvedValue({ rows: [], grand: { party: '', tienNang: 0, tienHa: 0, psKhac: 0, tongPhaiThuTra: 0, daThuTra: 0, conLai: 0, ghiChu: '', soLuong: 0, phaiThu: 0, phaiTra: 0, partyShortName: null, partyId: null, partyKind: null, isOwnFleet: false } });
  vi.mocked(client.getPhoiPhieuTienDuong).mockImplementation(async (tripId: number) => ({
    tripId,
    tripCode: null,
    rows: [],
    totals: { total: 0, confirmed: 0 },
    normAllowance: null,
  }));
  vi.mocked(client.getPhoiPhieuChiHo).mockImplementation(async (tripId: number) => ({
    tripId,
    tripCode: null,
    shipmentId: 0,
    ngayLayPhoi: null,
    trangThaiLay: null,
    rows: [],
    totals: { thu: 0, tra: 0 },
  }));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { ...render(
    <QueryClientProvider client={queryClient}>
      <PhoiPhieuControlPage />
    </QueryClientProvider>,
  ), queryClient };
}

const bodyRows = (container: HTMLElement) =>
  [...container.querySelectorAll('.ppc-board tbody tr')] as HTMLTableRowElement[];

/** The pick gesture: the row's ô Chọn (SIL-1223 — the row body is the detail
 *  gesture now, it never picks). */
function pickRow(row: HTMLTableRowElement) {
  fireEvent.click(within(row).getByRole('checkbox'));
}

/** The BOARD's voucher action (the strip). The report section below carries its
 *  own "Lập phiếu thu" / "Lập phiếu chi" buttons (SIL-916), so the name is no
 *  longer unique on the page — scope the board's queries to its own action
 *  group. */
const boardAction = (container: HTMLElement, name: string | RegExp) =>
  within(container.querySelector('.ppc-actions') as HTMLElement).getByRole('button', { name });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('SIL-1223 — the ô Chọn carries the pick, the row body carries the detail', () => {
  it('PHOI10 keeps concise disabled direction actions while retaining scope guidance and selected eligible counts', { timeout: 15000 }, async () => {
    const { container } = renderBoard([row({ eligibleIn: 1, eligibleOut: 1 })]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    const noSelection = boardAction(container, 'Lập phiếu chi');
    expect(noSelection).toBeDisabled();
    expect(noSelection).toHaveAttribute('title', 'Chọn ít nhất một dòng đã đối chiếu để lập phiếu');
    expect(screen.getByText('Bấm vào một dòng để xem chi tiết · dùng ô Chọn để chọn dòng lập phiếu · 1 dòng trong kết quả · 1 dòng lập được phiếu')).toBeInTheDocument();
    pickRow(bodyRows(container)[0]);
    expect(boardAction(container, 'Lập phiếu chi (1 khoản)')).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ chọn dòng trang này' }));
    expect(noSelection).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Loại phiếu/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Phiếu thu' }, { timeout: 10_000 }));
    expect(boardAction(container, 'Lập phiếu thu')).toBeDisabled();
    pickRow(bodyRows(container)[0]);
    expect(boardAction(container, 'Lập phiếu thu (1 khoản)')).toBeEnabled();
    expect(client.createPhoiPhieuVoucher).not.toHaveBeenCalled();
  });
  it('PHOI09 renders a distinct labelled carrier fact and honest missing driver while preserving row selection', async () => {
    const { container } = renderBoard([row({ carrierName: 'Gaya Container Lines', driverName: null })]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    const first = bodyRows(container)[0];
    expect(within(first).getByText('Nhà vận tải: Gaya Container Lines')).toBeInTheDocument();
    expect(within(first).getByText('Lái xe: Chưa có lái xe')).toBeInTheDocument();
    pickRow(first);
    expect(first).toHaveAttribute('aria-selected', 'true');
    expect(client.createPhoiPhieuVoucher).not.toHaveBeenCalled();
  });
  it('PHOI06 renders factory separately from the customer and route, with honest missing copy', async () => {
    const { container } = renderBoard([row({ factoryName: 'Nhà máy A' }), row({ tripId: 2, factoryName: null })]);
    // Ticket 18/11 Task 3.1c — cột 2 in the three VALUES only, no prefixes.
    // Row 1 alone carries the factory; 'KH A' renders in both rows, so the
    // readiness signal is the unique factory value.
    await screen.findByText('Nhà máy A', undefined, { timeout: 10_000 });
    expect(screen.getByRole('columnheader', { name: 'Khách hàng / Nhà máy / Tuyến' })).toBeInTheDocument();
    const cells = bodyRows(container).map(row => within(row).getByText('KH A').closest('td')!);
    expect(cells[0]).toHaveTextContent('Nhà máy A');
    expect(cells[0]).toHaveTextContent('Tuyến A');
    expect(cells[0]).not.toHaveTextContent('Khách hàng:');
    expect(cells[0]).not.toHaveTextContent('Nhà máy:');
    expect(cells[1]).toHaveTextContent('Chưa có nhà máy');
  });

  it('PHOI05 confirmation-scope change clears payment selection and sends the exact read filter', async () => {
    const { container } = renderBoard([row({ tripId: 1 })]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    pickRow(bodyRows(container)[0]);
    expect(boardAction(container, /Lập phiếu chi \(1 khoản\)/)).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: /Đối chiếu chi hộ/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Chưa đối chiếu' }, { timeout: 10_000 }));
    await waitFor(() => expect(client.listPhoiPhieuRows).toHaveBeenLastCalledWith(expect.objectContaining({ confirmation: 'UNCONFIRMED' })));
    expect(boardAction(container, /Lập phiếu chi/)).toBeDisabled();
    expect(client.createPhoiPhieuVoucher).not.toHaveBeenCalled();
  });
  it('PHOI04 displays the schedule date and names missing schedule without departure fallback', async () => {
    const { container } = renderBoard([row({ tripId: 1, transportDate: '2026-10-01' }), row({ tripId: 2, transportDate: null })]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    expect(within(bodyRows(container)[0]).getByText('01/10/2026')).toBeInTheDocument();
    expect(within(bodyRows(container)[0]).queryByText('29/09/2026')).not.toBeInTheDocument();
    expect(within(bodyRows(container)[1]).getByText('Chưa có ngày hẹn')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Ngày hẹn' })).toBeInTheDocument();
  });

  it('the ô Chọn column carries the pick — enabled on voucher candidates only', async () => {
    const { container } = renderBoard([row({ tripId: 1 }), row({ tripId: 2, confirmable: false })]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    const [pickable, locked] = bodyRows(container);
    expect(within(pickable).getByRole('checkbox', { name: 'Chọn Chưa có số Bill/Booking' })).toBeEnabled();
    expect(within(locked).getByRole('checkbox', { name: 'Chọn Chưa có số Bill/Booking' })).toBeDisabled();
  });

  it('the ô Chọn picks and unpicks; the row body opens the detail instead of picking', async () => {
    const { container } = renderBoard([row({ tripId: 1, tripCode: 'TRP-1' })]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    const [first] = bodyRows(container);

    expect(first).not.toHaveAttribute('data-selected');
    pickRow(first);
    expect(first).toHaveAttribute('data-selected', 'true');
    expect(first).toHaveAttribute('aria-selected', 'true');

    pickRow(first);
    expect(first).not.toHaveAttribute('data-selected');

    // The row body is the detail gesture now (owner ruling) — it must never
    // pick the row.
    fireEvent.click(within(first).getByText('Chưa có số Bill/Booking'));
    expect(first).not.toHaveAttribute('data-selected');
    await screen.findByRole('dialog', { name: 'Chi tiết tiền đường' });
  });

  // A row cell carries buttons. Clicking one must run THAT control and leave
  // the selection alone — otherwise one tap both opens the detail and picks a
  // row for a voucher the accountant never chose.
  it('does not pick the row when the press lands on the row’s own button', async () => {
    const { container } = renderBoard([row({ tripId: 1, tripCode: 'TRP-1' })]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    const [first] = bodyRows(container);

    fireEvent.click(within(first).getByRole('button', { name: /Xem chi tiết/ }));
    expect(first).not.toHaveAttribute('data-selected');
  });

  it('a row that cannot be issued is never picked — but its body still opens the detail', async () => {
    const { container } = renderBoard([row({ tripId: 1, tripCode: 'TRP-1', confirmable: false })]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    const [first] = bodyRows(container);

    expect(first).toHaveClass('ppc-row--locked');
    expect(within(first).getByRole('checkbox')).toBeDisabled();

    // The QA repro gesture (click thân dòng R3B-BILL02): the body press must
    // open the detail even though the row can never join a voucher.
    fireEvent.click(within(first).getByText('Chưa có số Bill/Booking'));
    await screen.findByRole('dialog', { name: 'Chi tiết tiền đường' });
    expect(first).not.toHaveAttribute('data-selected');
  });

  it('toggles every pickable row from the toolbar button, and only those', async () => {
    const { container } = renderBoard([
      row({ tripId: 1, tripCode: 'TRP-1' }),
      row({ tripId: 2, tripCode: 'TRP-2' }),
      row({ tripId: 3, tripCode: 'TRP-3', confirmable: false }),
    ]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    const selectAll = screen.getByRole('button', { name: /Chọn cả trang này/ });
    fireEvent.click(selectAll);

    const rows = bodyRows(container);
    expect(rows[0]).toHaveAttribute('data-selected', 'true');
    expect(rows[1]).toHaveAttribute('data-selected', 'true');
    expect(rows[2]).not.toHaveAttribute('data-selected');
    expect(screen.getByText('Đã chọn 2 dòng')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Bỏ chọn dòng trang này/ }));
    expect(bodyRows(container)[0]).not.toHaveAttribute('data-selected');
  });

  it('PHOI03 clears hidden selection during a filter query and does not resurrect it on return', async () => {
    const { container } = renderBoard([row({ tripId: 1 })]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    pickRow(bodyRows(container)[0]);
    expect(boardAction(container, /Lập phiếu chi \(1 khoản\)/)).toBeEnabled();
    let resolveFiltered!: (value: { items: PhoiPhieuRow[] }) => void;
    vi.mocked(client.listPhoiPhieuRows).mockReturnValueOnce(new Promise(resolve => { resolveFiltered = resolve; }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Tìm kiếm' }), { target: { value: 'không khớp' } });
    await waitFor(() => expect(resolveFiltered).toBeDefined());
    expect(boardAction(container, /Lập phiếu chi/)).toBeDisabled();
    fireEvent.click(boardAction(container, /Lập phiếu chi/));
    expect(client.createPhoiPhieuVoucher).not.toHaveBeenCalled();
    resolveFiltered({ items: [] });
    await waitFor(() => expect(bodyRows(container)).toHaveLength(0));
    fireEvent.change(screen.getByRole('textbox', { name: 'Tìm kiếm' }), { target: { value: '' } });
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    expect(bodyRows(container)[0]).not.toHaveAttribute('data-selected');
    expect(boardAction(container, /Lập phiếu chi/)).toBeDisabled();
    expect(client.createPhoiPhieuVoucher).not.toHaveBeenCalled();
  });

  it('PHOI03 excludes a refreshed nonconfirmable row from count, action and payment request', async () => {
    const { container, queryClient } = renderBoard([row({ tripId: 1 })]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    pickRow(bodyRows(container)[0]);
    expect(boardAction(container, /Lập phiếu chi \(1 khoản\)/)).toBeEnabled();
    vi.mocked(client.listPhoiPhieuRows).mockResolvedValueOnce({ items: [row({ tripId: 1, confirmable: false })] });
    await act(async () => { await queryClient.invalidateQueries({ queryKey: qk.phoiPhieu.rowsAll }); });
    await waitFor(() => expect(bodyRows(container)[0]).toHaveClass('ppc-row--locked'));
    expect(screen.queryByText('Đã chọn 1 dòng')).not.toBeInTheDocument();
    const issue = boardAction(container, /Lập phiếu chi/);
    expect(issue).toBeDisabled();
    fireEvent.click(issue);
    expect(client.createPhoiPhieuVoucher).not.toHaveBeenCalled();
  });

  it('PHOI03 prevents payment while a selected result refresh has failed', async () => {
    const { container, queryClient } = renderBoard([row({ tripId: 1 })]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    pickRow(bodyRows(container)[0]);
    vi.mocked(client.listPhoiPhieuRows).mockRejectedValueOnce(new Error('Unavailable'));
    await act(async () => { await queryClient.invalidateQueries({ queryKey: qk.phoiPhieu.rowsAll }); });
    expect(await screen.findByRole('alert', undefined, { timeout: 10_000 })).toHaveTextContent('Không tải được bảng kiểm soát');
    const issue = boardAction(container, /Lập phiếu chi/);
    expect(issue).toBeDisabled();
    fireEvent.click(issue);
    expect(client.createPhoiPhieuVoucher).not.toHaveBeenCalled();
  });
});

describe('register board — column mini-filters, phoi state, grouping', () => {
  it('mini-filter on Khách hàng narrows by a diacritic-folded match; Bỏ lọc restores every row', async () => {
    const { container } = renderBoard([
      row({ tripId: 1, customerName: 'KH Bình', plateNumber: '51A-1', containerNumber: 'C-1' }),
      row({ tripId: 2, customerName: 'KH An', plateNumber: '51A-1', containerNumber: 'C-2' }),
      row({ tripId: 3, customerName: 'Đại lý Hậu Nghĩa', plateNumber: '99Z-9', containerNumber: 'C-3' }),
    ]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    // The header keeps its label as the accessible name — the trigger rides it.
    expect(screen.getByRole('columnheader', { name: 'Khách hàng / Nhà máy / Tuyến' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Khách hàng / Nhà máy / Tuyến' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Lọc Khách hàng / Nhà máy / Tuyến' }), { target: { value: 'kh binh' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lọc' }));
    const narrowed = bodyRows(container);
    expect(narrowed).toHaveLength(1);
    expect(narrowed[0]).toHaveTextContent('KH Bình');

    fireEvent.click(screen.getByRole('button', { name: 'Khách hàng / Nhà máy / Tuyến' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ lọc' }));
    expect(bodyRows(container)).toHaveLength(3);
  });

  it('mini-filter on Thông tin xe matches plate (case-folded) and carrier, and never re-sorts the grouped rows', async () => {
    const { container } = renderBoard([
      row({ tripId: 1, customerName: 'KH A', plateNumber: '51A-1', containerNumber: 'C-2', carrierName: 'Xe nhà' }),
      row({ tripId: 2, customerName: 'KH B', plateNumber: '51A-1', containerNumber: 'C-1', carrierName: 'Gaya Container Lines' }),
      row({ tripId: 3, customerName: 'KH C', plateNumber: '99Z-9', containerNumber: 'C-3', carrierName: 'Xe nhà' }),
    ]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    fireEvent.click(screen.getByRole('button', { name: 'Thông tin xe' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Lọc Thông tin xe' }), { target: { value: '51a' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lọc' }));
    const narrowed = bodyRows(container);
    expect(narrowed).toHaveLength(2);
    // The server's grouped order (same plate consecutive) survives the filter.
    expect(narrowed[0]).toHaveTextContent('51A-1');
    expect(narrowed[1]).toHaveTextContent('51A-1');
    expect(narrowed[1]).toHaveTextContent('Gaya Container Lines');

    // A carrier needle finds the carrier row through the same column filter.
    fireEvent.click(screen.getByRole('button', { name: 'Thông tin xe' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Lọc Thông tin xe' }), { target: { value: 'gaya' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lọc' }));
    expect(bodyRows(container)).toHaveLength(1);
    expect(bodyRows(container)[0]).toHaveTextContent('Gaya Container Lines');
  });

  it('renders the phoi take state and date on the register row', async () => {
    const { container } = renderBoard([
      row({ tripId: 1, phoiTakenDate: '2026-09-23', phoiTakeStatus: 'Đã nhận, chờ đối chiếu' }),
      row({ tripId: 2 }),
    ]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    const [taken, notTaken] = bodyRows(container);
    expect(within(taken).getByText('Phơi: Đã nhận phơi · Đã nhận, chờ đối chiếu')).toBeInTheDocument();
    expect(within(taken).getByText('Nhận phơi: 23/09/2026')).toBeInTheDocument();
    expect(within(notTaken).getByText('Phơi: Chưa nhận phơi')).toBeInTheDocument();
    expect(within(notTaken).queryByText(/Nhận phơi:/)).toBeNull();
  });

  it('a column filter narrowed to nothing offers Bỏ lọc cột and never pays a hidden pick', async () => {
    const { container } = renderBoard([
      row({ tripId: 1, customerName: 'KH A' }),
      row({ tripId: 2, customerName: 'KH B' }),
    ]);
    await screen.findAllByText('Chưa có số Bill/Booking', undefined, { timeout: 10_000 });
    pickRow(bodyRows(container)[0]);
    expect(boardAction(container, /Lập phiếu chi \(1 khoản\)/)).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Khách hàng / Nhà máy / Tuyến' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Lọc Khách hàng / Nhà máy / Tuyến' }), { target: { value: 'zzz-khong-khop' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lọc' }));
    expect(bodyRows(container)).toHaveLength(0);
    expect(screen.getByText('Không có dòng nào khớp bộ lọc cột.')).toBeInTheDocument();
    // The pick the narrowed view no longer shows must never reach a voucher.
    expect(boardAction(container, /Lập phiếu chi/)).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Bỏ lọc cột' }));
    expect(bodyRows(container)).toHaveLength(2);
    expect(boardAction(container, /Lập phiếu chi/)).toBeDisabled();
    expect(client.createPhoiPhieuVoucher).not.toHaveBeenCalled();
  });
});
