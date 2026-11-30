import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
  assignPhoiPhieuTruckAccountantsBatch: vi.fn(),
  createPhoiPhieuVoucher: vi.fn(),
  correctPhoiPhieuRow: vi.fn(),
  updatePhoiPhieuRowAmounts: vi.fn(),
  updatePhoiPhieuMeta: vi.fn(),
  // SIL-1223 — the identity trigger opens the SAME "Chi tiết tiền đường"
  // dialog the Tiền đường column opens, so the dialog's own read endpoint is
  // part of this board's contract.
  getPhoiPhieuTienDuong: vi.fn(),
  getPhoiPhieuChiHo: vi.fn(),
  confirmPhoiPhieuTienDuong: vi.fn(),
  voidPhoiPhieuRow: vi.fn(),
}));

import PhoiPhieuControlPage from './PhoiPhieuControlPage';
import * as client from '../../api/phoiPhieuClient';
import type { PhoiPhieuRow } from '../../api/phoiPhieuClient';

/** SIL-1223 — the board had no discoverable "open the detail of this row"
 *  affordance: only a small [Xem chi tiết] button in the Tiền đường column
 *  reached the "Chi tiết tiền đường" modal.
 *
 *  Owner ruling (QA fail build 61999831, click thân dòng R3B-BILL02 → không
 *  phản hồi): the ROW BODY is the DETAIL control — a press anywhere on the row
 *  opens that row's "Chi tiết tiền đường", "như các bảng khác" (ShipmentsPage /
 *  MasterPlanGrid row-click → detail). Selection moves back to an explicit
 *  per-row ô Chọn (cột 'Chọn' quay lại, mẫu phone LedgerRecordList), so the
 *  bulk 'Lập phiếu thu/chi' keeps its partial pick and a row that cannot be
 *  issued can never join a voucher. A press on an interactive child runs THAT
 *  control and never the row's detail gesture.
 *
 *  These cases pin the ways that can go wrong: the gesture opens the WRONG
 *  row's dialog, a control's press is hijacked by the row, the ô Chọn starts
 *  opening details, or a row that cannot be issued loses its detail. */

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
  return render(
    <QueryClientProvider client={queryClient}>
      <PhoiPhieuControlPage />
    </QueryClientProvider>,
  );
}

/** The BOARD's own rows — the page also renders the phone card list and the
 *  monthly report below the board, so every query here stays scoped to the
 *  board table. */
async function boardRows(container: HTMLElement, count: number) {
  await waitFor(() => expect(container.querySelectorAll('.ppc-board tbody tr')).toHaveLength(count));
  return [...container.querySelectorAll('.ppc-board tbody tr')] as HTMLTableRowElement[];
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('SIL-1223 — the identity cell opens the row detail (phơi phiếu board)', () => {
  it('opens the "Chi tiết tiền đường" dialog of THAT row when the bill/booking is clicked', async () => {
    const { container } = renderBoard([
      row({ tripId: 1, billOrBooking: 'BILL-1223-A' }),
      row({ tripId: 2, billOrBooking: 'BILL-1223-B' }),
    ]);
    const rows = await boardRows(container, 2);

    const trigger = within(rows[1]).getByRole('button', { name: 'Xem chi tiết tiền đường BILL-1223-B' });
    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog', { name: 'Chi tiết tiền đường' });
    // The dialog belongs to the CLICKED row: it reads that trip and names
    // that bill — never the neighbour's.
    await waitFor(() => expect(client.getPhoiPhieuTienDuong).toHaveBeenCalledWith(2));
    expect(client.getPhoiPhieuTienDuong).not.toHaveBeenCalledWith(1);
    expect(within(dialog).getByText('Chi tiết tiền đường BILL-1223-B')).toBeInTheDocument();
  });

  it('does NOT toggle the row selection — the press runs the trigger, not the row', async () => {
    const { container } = renderBoard([row({ tripId: 1, billOrBooking: 'BILL-1223-A' })]);
    const rows = await boardRows(container, 1);
    const picked = rows[0];
    expect(picked).toHaveAttribute('aria-selected', 'false');

    fireEvent.click(within(picked).getByRole('button', { name: 'Xem chi tiết tiền đường BILL-1223-A' }));
    await screen.findByRole('dialog', { name: 'Chi tiết tiền đường' });

    // Card 20260929_207 — a press that lands on a control never toggles the
    // row: the row stays unpicked while its detail is open.
    expect(picked).not.toHaveAttribute('data-selected');
    expect(picked).toHaveAttribute('aria-selected', 'false');
  });

  it('the ROW BODY opens the row detail and never picks the row (owner ruling)', async () => {
    const { container } = renderBoard([row({ tripId: 1, billOrBooking: 'BILL-1223-A' })]);
    const rows = await boardRows(container, 1);
    const pressed = rows[0];

    // The customer cell is plain text — a press there is the row's own detail
    // gesture now (QA repro: click thân dòng phải mở chi tiết).
    fireEvent.click(within(pressed).getByText('KH A'));
    const dialog = await screen.findByRole('dialog', { name: 'Chi tiết tiền đường' });
    await waitFor(() => expect(client.getPhoiPhieuTienDuong).toHaveBeenCalledWith(1));
    expect(within(dialog).getByText('Chi tiết tiền đường BILL-1223-A')).toBeInTheDocument();

    // The detail gesture is not a pick: the row stays unpicked.
    expect(pressed).not.toHaveAttribute('data-selected');
  });

  it('the ô Chọn is the pick — and a press there never opens the detail', async () => {
    const { container } = renderBoard([row({ tripId: 1, billOrBooking: 'BILL-1223-A' })]);
    const rows = await boardRows(container, 1);
    const picked = rows[0];

    const checkbox = within(picked).getByRole('checkbox', { name: 'Chọn BILL-1223-A' });
    fireEvent.click(checkbox);
    expect(picked).toHaveAttribute('data-selected', 'true');
    expect(picked).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(client.getPhoiPhieuTienDuong).not.toHaveBeenCalled();

    // …and the same press unpicks it again.
    fireEvent.click(checkbox);
    expect(picked).not.toHaveAttribute('data-selected');
    expect(picked).toHaveAttribute('aria-selected', 'false');
  });

  it('opens the detail of the CLICKED row from the body — never the neighbour\'s', async () => {
    const { container } = renderBoard([
      row({ tripId: 1, billOrBooking: 'BILL-1223-A' }),
      row({ tripId: 2, billOrBooking: 'BILL-1223-B' }),
    ]);
    const rows = await boardRows(container, 2);

    fireEvent.click(within(rows[1]).getByText('KH A'));

    const dialog = await screen.findByRole('dialog', { name: 'Chi tiết tiền đường' });
    await waitFor(() => expect(client.getPhoiPhieuTienDuong).toHaveBeenCalledWith(2));
    expect(client.getPhoiPhieuTienDuong).not.toHaveBeenCalledWith(1);
    expect(within(dialog).getByText('Chi tiết tiền đường BILL-1223-B')).toBeInTheDocument();
  });

  it('a row that cannot be issued still opens the detail from its body — the QA repro gesture', async () => {
    const { container } = renderBoard([row({ tripId: 3, billOrBooking: 'BILL-1223-C', confirmable: false })]);
    const rows = await boardRows(container, 1);
    const locked = rows[0];

    expect(locked).toHaveClass('ppc-row--locked');
    // Never pickable — the ô Chọn is disabled.
    expect(within(locked).getByRole('checkbox', { name: 'Chọn BILL-1223-C' })).toBeDisabled();

    fireEvent.click(within(locked).getByText('KH A'));
    await screen.findByRole('dialog', { name: 'Chi tiết tiền đường' });
    await waitFor(() => expect(client.getPhoiPhieuTienDuong).toHaveBeenCalledWith(3));
    expect(locked).not.toHaveAttribute('data-selected');
  });

  it('keyboard: Enter on the focused row opens the detail', async () => {
    const { container } = renderBoard([row({ tripId: 1, billOrBooking: 'BILL-1223-A' })]);
    const rows = await boardRows(container, 1);

    fireEvent.keyDown(rows[0], { key: 'Enter' });
    await screen.findByRole('dialog', { name: 'Chi tiết tiền đường' });
    await waitFor(() => expect(client.getPhoiPhieuTienDuong).toHaveBeenCalledWith(1));
  });

  it('a press on the row\'s own button runs THAT control and never the row\'s detail gesture', async () => {
    // SIL-1413 D3: the hoadon column (carrying the Chi-tiết-chi-hộ button)
    // hides while every row lacks chi-hộ lines — the row carries one so the
    // column (and its button) renders.
    const { container } = renderBoard([row({ tripId: 1, billOrBooking: 'BILL-1223-A', chiHoRows: [{ entryId: 31, sourceId: 41, version: 1, feeName: 'Phí nâng', invoiceNumber: 'HD-1223', confirmed: false }] } as Partial<PhoiPhieuRow>)]);
    const rows = await boardRows(container, 1);

    fireEvent.click(within(rows[0]).getByRole('button', { name: /Chi tiết chi hộ/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Chi tiết chi hộ' });
    expect(within(dialog).getByText(/Chi tiết chi hộ/)).toBeInTheDocument();
    // The row's detail gesture must not fire alongside the button's own
    // action — exactly one dialog, and it is the button's.
    expect(screen.queryByRole('dialog', { name: 'Chi tiết tiền đường' })).toBeNull();
    expect(client.getPhoiPhieuTienDuong).not.toHaveBeenCalled();
  });

  it('keeps the Tiền đường column\'s [Xem chi tiết] opening the same dialog for that row', async () => {
    const { container } = renderBoard([
      row({ tripId: 1, billOrBooking: 'BILL-1223-A' }),
      row({ tripId: 2, billOrBooking: 'BILL-1223-B' }),
    ]);
    const rows = await boardRows(container, 2);

    // Exactly ONE button carries the 'Xem chi tiết' name — the identity
    // trigger is named for the detail it opens ('Xem chi tiết tiền đường …').
    expect(within(rows[0]).getAllByRole('button', { name: 'Xem chi tiết' })).toHaveLength(1);
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Xem chi tiết' }));

    const dialog = await screen.findByRole('dialog', { name: 'Chi tiết tiền đường' });
    await waitFor(() => expect(client.getPhoiPhieuTienDuong).toHaveBeenCalledWith(1));
    expect(within(dialog).getByText('Chi tiết tiền đường BILL-1223-A')).toBeInTheDocument();
  });

  it('keeps the no-bill fallback as plain text — no trigger without an identity', async () => {
    const { container } = renderBoard([row({ tripId: 3, billOrBooking: null })]);
    const rows = await boardRows(container, 1);

    const fallback = within(rows[0]).getByText('Chưa có số Bill/Booking');
    expect(fallback.tagName).toBe('TD');
    expect(within(rows[0]).queryByRole('button', { name: /Xem chi tiết tiền đường/ })).toBeNull();
  });

  it('keeps the identity token inside the trigger — the SIL-875 identity law is untouched', async () => {
    const { container } = renderBoard([row({ tripId: 1, billOrBooking: 'BILL-1223-A' })]);
    const rows = await boardRows(container, 1);

    const trigger = within(rows[0]).getByRole('button', { name: 'Xem chi tiết tiền đường BILL-1223-A' });
    expect(trigger.querySelector('.ppc-identity')).toHaveTextContent('BILL-1223-A');
  });

  it('adds no padding and no border to the identity column — the SIL-879 width law holds', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/pages/accounting/PhoiPhieuControlPage.css'), 'utf8');
    const trigger = css.match(/\.ppc-board \.ppc-identity-open\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(trigger).not.toBe('');
    // A trigger that widened the cell would break the 116px identity floor
    // (SIL-875 ladder) — the reset keeps the column's width budget intact.
    expect(trigger).toContain('padding: 0');
    expect(trigger).toContain('border: 0');
    expect(trigger).toContain('font: inherit');
    expect(trigger).not.toMatch(/(?:min-)?height\s*:/);
  });
});
