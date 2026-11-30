import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const updatePhoiPhieuAccountantNote = vi.hoisted(() => vi.fn());
/** Role the stubbed auth hands to the page for the next render. */
const actingRole = vi.hoisted(() => ({ value: 'ACCOUNTANT' }));

vi.mock('../../api/phoiPhieuClient', () => ({
  listPhoiPhieuRows: vi.fn(),
  listPhoiPhieuStk: vi.fn(),
  listPhoiPhieuTruckAssignments: vi.fn(),
  getPhoiPhieuReport: vi.fn(),
  getPhoiPhieuPartyLots: vi.fn(),
  correctPhoiPhieuRow: vi.fn(),
  updatePhoiPhieuRowAmounts: vi.fn(),
  updatePhoiPhieuAccountantNote,
}));

// CR12-03 (SIL-1464) — the edit affordance follows the SERVER's gate
// (PHOI_PHIEU_ROLES = ADMIN/MANAGER/ACCOUNTANT). The page reads the role
// through useAuth, stubbed here so both sides of the gate are testable.
vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { userId: 7, role: actingRole.value } }),
}));

import PhoiPhieuControlPage from './PhoiPhieuControlPage';
import * as client from '../../api/phoiPhieuClient';

const row = {
  tripId: 71,
  tripCode: 'TRP-71',
  shipmentId: 31,
  shipmentCode: 'S71',
  billOrBooking: 'BILL-71',
  customerName: 'Khách 71',
  routeName: 'Tuyến 71',
  containerNumber: 'CONT71',
  containerTypeLabel: '40DC',
  cargoWeightKg: 12000,
  containerPayloadKg: 26000,
  liftSite: 'Cảng A',
  dropSite: 'Cảng B',
  plateNumber: '51C-071',
  driverName: 'Lái xe 71',
  departureDate: '2026-11-29',
  tripStatus: 'IN_TRANSIT',
  chiHoThu: 0,
  chiHoTra: 0,
  tienDuong: null,
  eligibleIn: 0,
  eligibleOut: 0,
  cusDispatchNotes: ['Giao ca ngày 12/12'],
  opsRecoveryNotes: [],
  driverNote: null,
  confirmable: false,
  openSources: [],
  accountantNote: 'Chờ bổ sung hóa đơn nâng hạ' as string | null,
};

function mockRows(accountantNote: string | null) {
  vi.mocked(client.listPhoiPhieuRows).mockResolvedValue({ items: [{ ...row, accountantNote }] });
  vi.mocked(client.listPhoiPhieuStk).mockResolvedValue({ items: [] });
  vi.mocked(client.listPhoiPhieuTruckAssignments).mockResolvedValue({ assignments: [], unassignedTrucks: [], accountants: [] });
  vi.mocked(client.getPhoiPhieuReport).mockResolvedValue({ rows: [], grand: { party: '', tienNang: 0, tienHa: 0, psKhac: 0, tongPhaiThuTra: 0, daThuTra: 0, conLai: 0, ghiChu: '', soLuong: 0, phaiThu: 0, phaiTra: 0, partyShortName: null, partyId: null, partyKind: null, isOwnFleet: false } });
}

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PhoiPhieuControlPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  actingRole.value = 'ACCOUNTANT';
  updatePhoiPhieuAccountantNote.mockResolvedValue({ tripId: row.tripId, accountantNote: 'Đã đối chiếu nâng hạ', updatedAt: '2026-11-30T00:00:00.000Z' });
});

// CR12-03 (SIL-1464) — Ghi chú kế toán stands DIRECTLY after TRẠNG THÁI and
// carries the accountant's OWN note: separate data from the composed Ghi chú
// and Ghi chú vận tải, saved through PUT /phoi-phieu/:tripId/accountant-note.
describe('PhoiPhieuControlPage — cột Ghi chú kế toán (CR12-03)', () => {
  it('renders the column right next to TRẠNG THÁI, always visible', async () => {
    mockRows(row.accountantNote);
    const { container } = renderPage();
    await screen.findByText('BILL-71');
    // Scope to the board table — the phone record list renders its own
    // table on the same page.
    const headerCells = [...container.querySelectorAll('table.ppc-board thead th')].map((th) => th.textContent);
    const statusIndex = headerCells.indexOf('Trạng thái');
    expect(statusIndex).toBeGreaterThan(-1);
    expect(headerCells[statusIndex + 1]).toBe('Ghi chú kế toán');
    // autoHideWhenEmpty: false — even a fully empty column keeps its header
    // (the input affordance must exist).
    expect(headerCells).toContain('Ghi chú kế toán');
  });

  it('an ACCOUNTANT edits inline and the save persists after the refetch', async () => {
    // First read carries the old note; the refetch after the save carries the
    // saved one — the refetch IS the persistence proof and the input re-syncs.
    vi.mocked(client.listPhoiPhieuRows)
      .mockResolvedValueOnce({ items: [{ ...row, accountantNote: 'Chờ bổ sung hóa đơn nâng hạ' }] })
      .mockResolvedValue({ items: [{ ...row, accountantNote: 'Đã đối chiếu nâng hạ' }] });
    vi.mocked(client.listPhoiPhieuStk).mockResolvedValue({ items: [] });
    vi.mocked(client.listPhoiPhieuTruckAssignments).mockResolvedValue({ assignments: [], unassignedTrucks: [], accountants: [] });
    vi.mocked(client.getPhoiPhieuReport).mockResolvedValue({ rows: [], grand: { party: '', tienNang: 0, tienHa: 0, psKhac: 0, tongPhaiThuTra: 0, daThuTra: 0, conLai: 0, ghiChu: '', soLuong: 0, phaiThu: 0, phaiTra: 0, partyShortName: null, partyId: null, partyKind: null, isOwnFleet: false } });
    renderPage();
    const input = await screen.findByLabelText('Ghi chú kế toán BILL-71') as HTMLInputElement;
    expect(input.value).toBe('Chờ bổ sung hóa đơn nâng hạ');
    fireEvent.change(input, { target: { value: 'Đã đối chiếu nâng hạ' } });
    // jsdom fires blur only from a focused element — the Enter handler
    // commits through `blur()`.
    input.focus();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(updatePhoiPhieuAccountantNote).toHaveBeenCalledTimes(1));
    // Same endpoint contract as the client fn: trip, trimmed note, and the
    // idempotency key every material write carries.
    expect(updatePhoiPhieuAccountantNote).toHaveBeenCalledWith(71, { note: 'Đã đối chiếu nâng hạ' }, expect.any(String));
    await waitFor(() => expect(vi.mocked(client.listPhoiPhieuRows).mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(await screen.findByDisplayValue('Đã đối chiếu nâng hạ')).toBeInTheDocument();
  });

  it('the dispatch note column is unaffected by the accountant note and its save', async () => {
    mockRows(row.accountantNote);
    const { container } = renderPage();
    await screen.findByText('BILL-71');
    // The composed Ghi chú and Ghi chú vận tải cells keep their own data.
    expect(screen.getByText('Giao ca ngày 12/12')).toBeInTheDocument();
    const noteCells = container.querySelectorAll('td.ppc-col--ghichu');
    expect([...noteCells].some((cell) => cell.textContent === 'Giao ca ngày 12/12')).toBe(true);
    // Saving the accountant note never rewrites the dispatch note: the refetch
    // replays the SAME cusDispatchNotes and the cell still shows them.
    const input = screen.getByLabelText('Ghi chú kế toán BILL-71');
    fireEvent.change(input, { target: { value: 'Đã đối chiếu nâng hạ' } });
    fireEvent.blur(input);
    await waitFor(() => expect(vi.mocked(client.listPhoiPhieuRows).mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(screen.getByText('Giao ca ngày 12/12')).toBeInTheDocument();
  });

  it('a read-only role (DRIVER) sees plain text and no input', async () => {
    actingRole.value = 'DRIVER';
    mockRows(row.accountantNote);
    const { container } = renderPage();
    await screen.findByText('BILL-71');
    expect(container.querySelector('table.ppc-board input[aria-label="Ghi chú kế toán BILL-71"]')).toBeNull();
    const headerCells = [...container.querySelectorAll('table.ppc-board thead th')].map((th) => th.textContent);
    const statusIndex = headerCells.indexOf('Trạng thái');
    const boardCells = container.querySelectorAll('table.ppc-board tbody td');
    // The note cell sits DIRECTLY after the Trạng thái cell.
    expect(boardCells[statusIndex + 1]?.textContent).toContain('Chờ bổ sung hóa đơn nâng hạ');
  });

  it('a failed save surfaces the error on the board status line and keeps the draft', async () => {
    mockRows(row.accountantNote);
    updatePhoiPhieuAccountantNote.mockRejectedValue(new Error('Không lưu được ghi chú kế toán.'));
    renderPage();
    const input = await screen.findByLabelText('Ghi chú kế toán BILL-71') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Ghi chú bị từ chối' } });
    fireEvent.blur(input);
    // The board carries several role="status" surfaces (the selection hints);
    // the save error lands on the message line among them.
    await waitFor(() => expect(
      screen.getAllByRole('status').some((el) => el.textContent?.includes('Không lưu được ghi chú kế toán.')),
    ).toBe(true));
    // The draft survives the failed save — the accountant retypes nothing.
    expect((screen.getByLabelText('Ghi chú kế toán BILL-71') as HTMLInputElement).value).toBe('Ghi chú bị từ chối');
    expect(vi.mocked(client.listPhoiPhieuRows).mock.calls.length).toBe(1);
  });
});
