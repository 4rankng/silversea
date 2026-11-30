/**
 * SIL-1413 (id 1813) supersession 2026-11-29 — /accounting/phoi-phieu 'an cot
 * all-empty' (the register's hide rule "tự ẩn cột nào toàn —"): the pure-'—'
 * value columns (Thông số container / Địa điểm nâng / hạ / Ghi chú vận tải /
 * Ghi chú lái xe) hide by default while EVERY rendered row leaves them blank
 * and return by themselves the moment one row carries a value — a DISPLAY
 * rule through useHiddenColumns/autoHideWhenEmpty only (data and column
 * definitions never change; an explicit Ẩn/Hiện choice still wins). The red
 * Phơi-chưa-được-nhận warning IS data for Ghi chú vận tải (its slot never
 * dies with an overdue trip), 'Ghi chú chi phí OPS' keeps its contractually
 * pinned house-dash slot (PhoiPhieuControlPage.test.tsx), and the label-face
 * columns (Thông tin xe / Ngày hẹn / Tiền đường / Trạng thái) never read a
 * bare '—' as their whole face and never take part.
 */
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../api/phoiPhieuClient', () => ({
  updatePhoiPhieuAccountantNote: vi.fn(),
  listPhoiPhieuRows: vi.fn(),
  listPhoiPhieuStk: vi.fn(),
  listPhoiPhieuTruckAssignments: vi.fn(),
  getPhoiPhieuReport: vi.fn(),
  getPhoiPhieuPartyLots: vi.fn(),
  correctPhoiPhieuRow: vi.fn(),
  updatePhoiPhieuRowAmounts: vi.fn(),
}));

import PhoiPhieuControlPage from './PhoiPhieuControlPage';
import * as client from '../../api/phoiPhieuClient';

const emptyNoteRow = {
  tripId: 41,
  tripCode: 'TRP-1413',
  shipmentId: 9,
  shipmentCode: 'S1413',
  billOrBooking: 'BILL-1413',
  customerName: 'Khách 1413',
  routeName: 'Tuyến 1413',
  containerNumber: null,
  containerTypeLabel: null,
  cargoWeightKg: 12000,
  containerPayloadKg: null,
  liftSite: null,
  dropSite: null,
  plateNumber: '51C-1413',
  driverName: 'Lái xe 1413',
  departureDate: null,
  transportDate: null,
  tripStatus: 'IN_TRANSIT',
  chiHoThu: 0,
  chiHoTra: 0,
  tienDuong: null,
  eligibleIn: 0,
  eligibleOut: 0,
  cusDispatchNotes: [] as string[],
  opsRecoveryNotes: ['Đã bao gồm trong đơn giá trọn gói'],
  driverNote: null,
  confirmable: true,
  openSources: [] as unknown[],
};

function renderRows(rows: Array<Record<string, unknown>>) {
  vi.mocked(client.listPhoiPhieuRows).mockResolvedValue({ items: rows } as never);
  vi.mocked(client.listPhoiPhieuStk).mockResolvedValue({ items: [] });
  vi.mocked(client.listPhoiPhieuTruckAssignments).mockResolvedValue({ assignments: [], unassignedTrucks: [], accountants: [] });
  vi.mocked(client.getPhoiPhieuReport).mockResolvedValue({
    rows: [],
    grand: { party: '', tienNang: 0, tienHa: 0, psKhac: 0, tongPhaiThuTra: 0, daThuTra: 0, conLai: 0, ghiChu: '', soLuong: 0, phaiThu: 0, phaiTra: 0, partyShortName: null, partyId: null, partyKind: null, isOwnFleet: false },
  } as never);
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PhoiPhieuControlPage />
    </QueryClientProvider>,
  );
}

describe('PhoiPhieuControlPage — SIL-1413 (id 1813) all-empty value columns hide themselves', () => {
  it("hides the pure-'—' columns while every rendered row leaves them blank", async () => {
    const { container } = renderRows([emptyNoteRow]);
    await screen.findByText(/BILL-1413/);
    // Board headers only — the report section below carries its own 'Ghi chú'.
    const boardHeaders = [...container.querySelectorAll('.ppc-board thead th')].map((th) => th.textContent?.trim());
    for (const label of ['Thông số container', 'Địa điểm nâng / hạ', 'Ghi chú vận tải', 'Ghi chú lái xe', 'Ghi chú']) {
      expect(boardHeaders, label).not.toContain(label);
    }
    // D3 retest 29/11 (#12678): the chi-hộ fee column hides with the same law
    // while no rendered row carries a fee line (QA measured its 186px empty
    // face still on the board).
    expect(boardHeaders).not.toContain('Chi phí phát sinh / Số HĐ');
    // The pinned OPS-note slot and the label-face columns keep their slots.
    expect(boardHeaders).toContain('Ghi chú chi phí OPS');
    expect(boardHeaders).toContain('Ngày hẹn');
    expect(boardHeaders).toContain('Thông tin xe');
  });

  it("brings a column back by itself the moment one row carries its value", async () => {
    const { container } = renderRows([{
      ...emptyNoteRow,
      containerNumber: 'CONT1413',
      containerTypeLabel: "20'DC",
      containerPayloadKg: 26000,
      liftSite: 'Cảng A',
      dropSite: 'Cảng B',
      cusDispatchNotes: ['Giao giờ hành chính'],
      driverNote: 'Chạy ca đêm',
      chiHoRows: [{ entryId: 1, sourceId: 1, version: 1, sourceKind: 'OPS', feeName: 'Phí nâng', invoiceNumber: 'HD-1413', confirmed: true }],
    }]);
    await screen.findByText(/BILL-1413/);
    const boardHeaders = [...container.querySelectorAll('.ppc-board thead th')].map((th) => th.textContent?.trim());
    for (const label of ['Thông số container', 'Địa điểm nâng / hạ', 'Ghi chú vận tải', 'Ghi chú lái xe', 'Chi phí phát sinh / Số HĐ']) {
      expect(boardHeaders, label).toContain(label);
    }
  });

  it('the empty fee column hides even against a stored SHOW choice (D3 strict — the register route)', async () => {
    localStorage.setItem('phoi-phieu-hidden-cols', '[]');
    const { container } = renderRows([emptyNoteRow]);
    await screen.findByText(/BILL-1413/);
    const boardHeaders = [...container.querySelectorAll('.ppc-board thead th')].map((th) => th.textContent?.trim());
    expect(boardHeaders).not.toContain('Chi phí phát sinh / Số HĐ');
    localStorage.removeItem('phoi-phieu-hidden-cols');
  });
});

describe('PhoiPhieuControlPage — SIL-1413 (id 1813) source law', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/pages/accounting/PhoiPhieuControlPage.tsx'), 'utf8');

  it("the hide rule flags exactly the pure-'—' leaves (the OPS slot stays unpinned)", () => {
    for (const entry of [
      "{ key: 'thongso', label: 'Thông số container', autoHideWhenEmpty: true }",
      "{ key: 'diadiem', label: 'Địa điểm nâng / hạ', autoHideWhenEmpty: true }",
      "{ key: 'ghichu-vantai', label: 'Ghi chú vận tải', autoHideWhenEmpty: true }",
      "{ key: 'ghichu-lai-xe', label: 'Ghi chú lái xe', autoHideWhenEmpty: true }",
    ]) {
      expect(source, entry).toContain(entry);
    }
    expect(source, 'the pinned OPS slot never auto-hides').toContain("{ key: 'ghichu-ops', label: 'Ghi chú chi phí OPS' }");
  });

  it('hasData counts the overdue warning as data for Ghi chú vận tải (its slot never dies)', () => {
    expect(source).toMatch(/case 'ghichu-vantai': return visibleRows\.some\(\(row\) => Boolean\(phoiNotReceivedMessage\(row\)\)/);
  });

  it('the rendered ladder still maps the colgroup from renderedColKeys (SIL-875 law kept)', () => {
    expect(source).toMatch(/renderedColKeys\.map\(\(key\) => <col key=\{key\} className=\{ppcColClass\(key\)\} \/>\)/);
  });
});
