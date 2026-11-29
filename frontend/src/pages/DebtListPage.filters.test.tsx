/**
 * Card 20260927_152 — the `/debt` strip rides the shared `FilterBar` band.
 *
 * The page-local search shell (`.debt-filter-search`) and its chip row are gone,
 * so these pin the BEHAVIOUR they drove — the debounced `search` param and the
 * bucket filter the `Tất cả` chip clears — through the shared slot, not the
 * markup that used to carry it.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getCustomerAging = vi.fn();
const getBlob = vi.fn();
const getPhoiPhieuReport = vi.hoisted(() => vi.fn());

vi.mock('../api/financialClient', () => ({
  financialClient: { getCustomerAging: (...args: unknown[]) => getCustomerAging(...args) },
}));

// Card 380 — the monthly production summary section fetches the phoi-phieu
// period reports; the page tests mock it so the section renders without it.
vi.mock('../api/phoiPhieuClient', () => ({
  getPhoiPhieuReport: (...args: unknown[]) => getPhoiPhieuReport(...args),
}));

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ user: { userId: 7, role: 'ACCOUNTANT' } }),
}));

vi.mock('../lib/api', () => ({
  api: { getBlob: (...args: unknown[]) => getBlob(...args) },
}));

vi.mock('../components/shared/Toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

vi.mock('../hooks/animations', () => ({
  usePageAnimations: () => ({ rootRef: { current: null } }),
  useListAnimations: () => ({ rootRef: { current: null } }),
  useCounterAnimation: () => ({ animateCounters: vi.fn() }),
}));

vi.mock('../hooks/usePrefersReducedMotion', () => ({
  usePrefersReducedMotion: () => true,
}));

import DebtListPage from './DebtListPage';

const customer = (id: number, name: string, totalOutstanding: number) => ({
  customerId: id,
  customerName: name,
  contactInfo: null,
  linkedSupplierId: null,
  linkedSupplierApBalance: 0,
  netBalance: totalOutstanding,
  totalOutstanding,
  aging: { current: totalOutstanding, d30: 0, d60: 0, over90: 0 },
  maxOverdueDays: 0,
});

const envelope = {
  customers: [customer(1, 'Công ty A', 12_000_000), customer(2, 'Công ty B', 8_000_000)],
  page: 1,
  limit: 25,
  total: 2,
  totalPages: 1,
  totals: {
    total: 0, current: 0, d30: 0, d60: 0, over90: 0,
    currentCusts: 0, d30Custs: 0, d60Custs: 0, over90Custs: 0,
    overdueCount: 0, highRiskCount: 0,
  },
};

function renderPage(entry = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <DebtListPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function lastCallParams() {
  // The card-380 summary section fetches the same endpoint with limit 500 for
  // its còn-nợ join; those calls are not the page's own paging behaviour.
  const calls = getCustomerAging.mock.calls.filter(
    (call) => (call[0] as { limit?: number } | undefined)?.limit !== 500,
  );
  return calls[calls.length - 1]?.[0] as Record<string, unknown> | undefined;
}

const summaryReportEnvelope = {
  rows: [
    { party: 'Công ty A', soLuong: 2, tongPhaiThuTra: 5_000_000, daThuTra: 1_000_000, conLai: 4_000_000 },
    { party: 'Công ty B', soLuong: 1, tongPhaiThuTra: 2_000_000, daThuTra: 0, conLai: 2_000_000 },
  ],
  grand: { party: 'TỔNG CỘNG', soLuong: 3, tongPhaiThuTra: 7_000_000, daThuTra: 1_000_000, conLai: 6_000_000 },
};

const emptyReportEnvelope = { rows: [], grand: null };

beforeEach(() => {
  getCustomerAging.mockReset().mockResolvedValue(envelope);
  getBlob.mockReset();
  getPhoiPhieuReport.mockReset().mockResolvedValue(emptyReportEnvelope);
});

describe('DebtListPage filter strip', () => {
  it('renders the shared bar: search plus the one status chip, and no secondary dropdown', async () => {
    renderPage();
    await screen.findAllByText('Công ty A');

    const bar = document.querySelector('.filter-bar.list-filter-bar') as HTMLElement;
    expect(bar).not.toBeNull();

    const input = within(bar).getByRole('textbox', { name: 'Tìm công nợ theo khách hàng' });
    expect(input.getAttribute('name')).toBe('customerDebtSearch');
    expect(input.getAttribute('placeholder')).toBe('Tìm khách hàng...');

    const chip = within(bar).getByRole('button', { name: /Tất cả/ });
    expect(chip.className).toContain('filter-chip');
    expect(chip.textContent).toContain('2');
    // This surface has no secondary criterion, so no `Bộ lọc` trigger exists.
    expect(within(bar).queryByRole('button', { name: /^Bộ lọc/ })).toBeNull();
  });

  it('sends the typed search as the debounced `search` param and returns to page 1', async () => {
    renderPage();
    await screen.findAllByText('Công ty A');

    const input = screen.getByRole('textbox', { name: 'Tìm công nợ theo khách hàng' });
    fireEvent.change(input, { target: { value: 'Công ty B' } });

    await waitFor(() => expect(lastCallParams()).toMatchObject({ search: 'Công ty B', page: 1 }));
  });

  it('clears an active bucket filter when the `Tất cả` chip is pressed', async () => {
    renderPage('/?filter=d30');
    await screen.findAllByText('Công ty A');
    expect(lastCallParams()).toMatchObject({ bucket: 'd30' });

    fireEvent.click(screen.getByRole('button', { name: /Tất cả/ }));

    await waitFor(() => expect(lastCallParams()?.bucket).toBeUndefined());
  });
});

// Card 061026221213 — the row chip and the "Quá hạn" cell must tell the SAME
// story: `maxOverdueDays` is the contractual overdue span (days past the
// effective due date), so ANY overdue span means "Nợ quá hạn" — a 22-day
// overdue customer may never read "Trong hạn" next to "22 ngày".
describe('DebtListPage hạn-status chip (card 061026221213)', () => {
  beforeEach(() => {
    getCustomerAging.mockReset().mockResolvedValue({
      ...envelope,
      customers: [
        { ...customer(1, 'Công ty A', 12_000_000), maxOverdueDays: 22 },
        { ...customer(2, 'Công ty B', 8_000_000), maxOverdueDays: 0 },
      ],
    });
    getPhoiPhieuReport.mockReset().mockResolvedValue(emptyReportEnvelope);
  });

  it('labels an overdue row "Nợ quá hạn" and an in-term row "Trong hạn"', async () => {
    renderPage();
    await screen.findAllByText('Công ty A');

    const cellFor = (name: string) => {
      const mainCell = screen.getAllByText(name)
        .map((el) => el.closest('td'))
        .find((td) => td?.dataset.label === 'Khách hàng');
      expect(mainCell).toBeDefined();
      return mainCell!.closest('tr')!;
    };

    const overdueRow = cellFor('Công ty A');
    expect(overdueRow.textContent).toContain('Nợ quá hạn');
    expect(overdueRow.querySelector('td[data-label="Quá hạn"]')!.textContent).toContain('22 ngày');

    const inTermRow = cellFor('Công ty B');
    expect(inTermRow.textContent).toContain('Trong hạn');
    expect(inTermRow.querySelector('td[data-label="Quá hạn"]')!.textContent).not.toContain('ngày');
  });
});

// Card 380 — the monthly production summary rides this page for /debt: its
// còn-nợ column must print the SAME number the ledger table prints as Tổng nợ
// for the same party (same endpoint, same field — month-close reconciliation).
describe('DebtListPage monthly production summary (card 380)', () => {
  beforeEach(() => {
    getCustomerAging.mockReset().mockResolvedValue(envelope);
    getPhoiPhieuReport.mockReset().mockImplementation((kind: string) => {
      if (kind === 'THU') return Promise.resolve(summaryReportEnvelope);
      return Promise.resolve(emptyReportEnvelope);
    });
  });

  it('renders the summary whose còn nợ equals the page Tổng nợ per party', async () => {
    renderPage();
    await screen.findAllByText('Công ty A');

    const mainCell = screen.getAllByText('Công ty A')
      .map((el) => el.closest('td'))
      .find((td) => td?.dataset.label === 'Khách hàng');
    expect(mainCell).toBeDefined();
    // SIL-469: the cell now carries a ' · status' suffix after the amount —
    // the reconciliation number is the amount span, which must equal the
    // summary's Còn nợ cell verbatim.
    const tongNo = mainCell!.closest('tr')!.querySelector('td[data-label="Tổng nợ"] .debt-list-table__amount')!.textContent;
    expect(tongNo).toBe('12.000.000 ₫');

    const summaryCell = screen.getAllByText('Công ty A')
      .map((el) => el.closest('td'))
      .find((td) => td?.dataset.label === 'Chủ xe');
    expect(summaryCell).toBeDefined();
    const conNo = summaryCell!.closest('tr')!.querySelector('td[data-label="Còn nợ"]')!.textContent;
    expect(conNo).toBe(tongNo);
  });

  it('Lập Phiếu vô hiệu kèm lý do tại chỗ trên dòng chưa nhận diện được (SIL-1281, id 1577)', async () => {
    renderPage();
    await screen.findAllByText('Công ty A');

    // The summary fixtures are ID-LESS report rows — no detail page to open —
    // so every Lập Phiếu is a disabled button naming its reason, and none is
    // a link. (Rows WITH identity + debt become /debt/:id?pay=1 links; that
    // contract is pinned in PartyMonthlyProductionSummary.test.tsx.)
    const buttons = screen.getAllByRole('button', { name: /Lập phiếu cho/ });
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
      expect(button.getAttribute('title')).toContain('Chưa lập được từ bảng tổng hợp');
    }
    expect(screen.queryByRole('link', { name: /Lập phiếu cho/ })).toBeNull();
    // The reason is on the page, not hover-only.
    expect(screen.getByText(/Chưa lập được từ bảng tổng hợp/)).toBeTruthy();
  });

  it('renders the month totals band with the VAT gap named', async () => {
    renderPage();
    await screen.findAllByText('Công ty A');

    const vatNote = screen.getByText(/Tổng hợp công nợ theo tháng/);
    expect(vatNote.textContent).toContain('Phải thu: 7.000.000 ₫');
    expect(vatNote.textContent).toContain('VAT: —');
  });
});

describe('DebtListPage bucket drill-down money (card 061026172807)', () => {
  const overdueRow = (id: number, name: string, total: number, d30Share: number) => ({
    customerId: id,
    customerName: name,
    contactInfo: null,
    linkedSupplierId: null,
    linkedSupplierApBalance: 0,
    netBalance: total,
    totalOutstanding: total,
    aging: { current: total - d30Share, d30: d30Share, d60: 0, over90: 0 },
    maxOverdueDays: 22,
  });

  it('in the Tuổi nợ 31–60 view each row shows its share of the bucket, so rows sum to the card amount', async () => {
    getCustomerAging.mockResolvedValue({
      ...envelope,
      customers: [
        overdueRow(1, 'LONG MINH', 4_219_000, 2_200_000),
        overdueRow(2, 'Biển Bạc', 1_800_000, 1_600_000),
        overdueRow(3, 'LOGCOM', 900_000, 1_000_000),
      ],
      totals: { ...envelope.totals, d30: 4_800_000, d30Custs: 3 },
    });
    renderPage('/?filter=d30');
    await screen.findAllByText('LONG MINH');
    // The share column carries the bucket's own label (desktop header + the
    // mobile card lines render both in jsdom — assert presence, not count).
    expect(screen.getAllByText('Tuổi nợ 31–60 ngày').length).toBeGreaterThan(0);
    // ...and each row shows exactly its d30 share (2.2M + 1.6M + 1.0M = 4.8M
    // = the card amount).
    expect(screen.getAllByText('2.200.000 ₫').length).toBeGreaterThan(0);
    expect(screen.getAllByText('1.600.000 ₫').length).toBeGreaterThan(0);
    expect(screen.getAllByText('1.000.000 ₫').length).toBeGreaterThan(0);
    // The customer's full outstanding stays visible beside it.
    expect(screen.getAllByText('4.219.000 ₫').length).toBeGreaterThan(0);
  });

  it('without a bucket filter the share column is absent', async () => {
    renderPage();
    await screen.findAllByText('Công ty A');
    expect(screen.queryByText('Tuổi nợ 31–60 ngày')).toBeNull();
  });
});

// SIL-1087 (K2.79, KB §7.10) — the vehicle axis rides the wire
// (trip_carrier_info.carrier_type, Xe nhà the default) and the "Bỏ xe công ty"
// tick is a server-side recomputation: toggling refetches with
// excludeOwnFleet and the row list never loses a customer.
describe('DebtListPage loại hình xe + Bỏ xe công ty (SIL-1087)', () => {
  it('renders the Loại hình xe column from the wire scopes, Xe nhà as the default', async () => {
    getCustomerAging.mockResolvedValue({
      ...envelope,
      customers: [
        { ...customer(1, 'Công ty A', 12_000_000), vehicleScopes: ['OWN'] },
        { ...customer(2, 'Công ty B', 8_000_000), vehicleScopes: ['EXTERNAL'] },
        { ...customer(3, 'Công ty C', 1_000_000), vehicleScopes: ['OWN', 'EXTERNAL'] },
        customer(4, 'Công ty D', 500_000), // legacy row without the field
      ],
    });
    renderPage();
    await screen.findAllByText('Công ty A');

    const scopeCellOf = (name: string) => {
      const cell = screen.getAllByText(name)
        .map((el) => el.closest('tr'))
        .map((tr) => tr?.querySelector('td[data-label="Loại hình xe"]'))
        .find(Boolean);
      expect(cell).toBeDefined();
      return cell!.textContent;
    };
    expect(scopeCellOf('Công ty A')).toBe('Xe nhà');
    expect(scopeCellOf('Công ty B')).toBe('Xe ngoài');
    expect(scopeCellOf('Công ty C')).toBe('Xe nhà + Xe ngoài');
    expect(scopeCellOf('Công ty D')).toBe('Xe nhà');
  });

  it('toggling Bỏ xe công ty refetches server-side with excludeOwnFleet and keeps every customer row', async () => {
    renderPage();
    await screen.findAllByText('Công ty A');
    expect(lastCallParams()?.excludeOwnFleet).toBeUndefined();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Bỏ xe công ty' }));

    await waitFor(() => expect(lastCallParams()).toMatchObject({ excludeOwnFleet: true, page: 1 }));
    // Tick ON: no customer disappears (the tick changes money, not the list).
    expect(screen.getAllByText('Công ty A').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Công ty B').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Bỏ xe công ty' }));
    // Unticking returns to the (already cached) unticked key — the fetch is a
    // cache hit, so the honest observable is the control state itself.
    const checkbox = screen.getByRole('checkbox', { name: 'Bỏ xe công ty' }) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    expect(screen.getAllByText('Công ty A').length).toBeGreaterThan(0);
  });
});
