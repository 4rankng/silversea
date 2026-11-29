import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Card 20261006_391 — the two customer CSV exports (the strip "Xuất Excel"
 * and the bulk bar "Xuất CSV đã chọn") downloaded with no busy feedback and
 * an unguarded await: a failed download died as an unhandled rejection. Both
 * handlers follow the FinancePage export contract (QA PASSED 06/10): busy
 * label on the button, success toast, error toast.
 */

const getCustomers = vi.hoisted(() => vi.fn());
const getAllCustomers = vi.hoisted(() => vi.fn());
const apiGet = vi.hoisted(() => vi.fn());
const downloadCSV = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());

vi.mock('../api/configClient', () => ({
  configClient: { getCustomers, getAllCustomers },
}));
vi.mock('../lib/api', () => ({
  api: { get: apiGet, post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));
vi.mock('../lib/csv', () => ({ downloadCSV }));
vi.mock('../components/shared/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../hooks/useQueries', () => ({
  useCustomerLedgerEntries: vi.fn(() => ({ data: [] })),
}));

import CustomersPage from './CustomersPage';

const customer = {
  id: 7,
  // Realistic stored shape (SIL-169): legal names live in ALL CAPS in the
  // catalog; the table renders them title-case — "Công Ty TNHH Ánh Dương".
  name: 'CÔNG TY TNHH ÁNH DƯƠNG',
  shortName: 'Ánh Dương',
  taxCode: '0101234567',
  contactPerson: 'Nguyễn Văn Bình',
  phone: '0901234567',
  creditLimit: 50000000,
  status: 'ACTIVE',
  // QA wave 8cea1a6b (metric ②): a never-posted customer anchors its idle
  // "từ dd/MM" at the creation date — the fixture account predates the window.
  createdAt: '2026-08-01T10:00:00.000Z',
  updatedAt: '2026-10-06T03:45:00.000Z',
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <CustomersPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The table row of the seeded customer. jsdom renders BOTH faces (the mobile
 * card list and the desktop table), so the title-cased name matches twice —
 * the row is the match that sits inside a <tr>. */
async function nameRow() {
  const cells = await screen.findAllByText('Công Ty TNHH Ánh Dương');
  const row = cells.map((cell) => cell.closest('tr')).find((tr) => tr !== null);
  if (!row) throw new Error('customer row not found');
  return row;
}

beforeEach(() => {
  getCustomers.mockReset().mockResolvedValue({ items: [customer], total: 1 });
  // The idle census reads the full catalog (useAllCustomers), not just the
  // paginated table rows.
  getAllCustomers.mockReset().mockResolvedValue([customer]);
  apiGet.mockReset().mockResolvedValue({ items: [] });
  downloadCSV.mockReset().mockResolvedValue(undefined);
  toast.mockReset();
});

describe('CustomersPage CSV export feedback (card 20261006_391)', () => {
  it('strip export shows a busy label while building and toasts success when ready', async () => {
    renderPage();
    const btn = await screen.findByRole('button', { name: 'Xuất Excel' });
    let resolveCsv: () => void = () => {};
    downloadCSV.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveCsv = resolve; }),
    );

    fireEvent.click(btn);
    expect(screen.getByRole('button', { name: 'Đang xuất…' })).toBeTruthy();

    resolveCsv();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Xuất Excel' })).toBeTruthy());
    expect(toast).toHaveBeenCalledWith({ kind: 'success', message: 'Đã xuất danh sách khách hàng' });
  });

  it('strip export toasts an error when the download fails', async () => {
    renderPage();
    downloadCSV.mockRejectedValueOnce(new Error('boom'));
    fireEvent.click(await screen.findByRole('button', { name: 'Xuất Excel' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith({ kind: 'error', message: 'Chưa xuất được danh sách khách hàng — vui lòng thử lại.' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Xuất Excel' })).toBeTruthy());
  });

  it('bulk-bar selected export shows a busy label and toasts success when ready', async () => {
    renderPage();
    // Row selection from the keyboard (card 20260929_207 contract): Enter on
    // the focused row toggles it, bypassing the interactive-child rule that
    // makes row clicks ambiguous in a dense table.
    fireEvent.keyDown(await nameRow(), { key: 'Enter' });
    const btn = await screen.findByRole('button', { name: 'Xuất CSV đã chọn' });
    let resolveCsv: () => void = () => {};
    downloadCSV.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveCsv = resolve; }),
    );

    fireEvent.click(btn);
    expect(screen.getByRole('button', { name: 'Đang xuất…' })).toBeTruthy();

    resolveCsv();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Xuất CSV đã chọn' })).toBeTruthy());
    expect(toast).toHaveBeenCalledWith({ kind: 'success', message: 'Đã xuất khách hàng đã chọn' });
  });

  it('bulk-bar selected export toasts an error when the download fails', async () => {
    renderPage();
    fireEvent.keyDown(await nameRow(), { key: 'Enter' });
    downloadCSV.mockRejectedValueOnce(new Error('boom'));
    fireEvent.click(await screen.findByRole('button', { name: 'Xuất CSV đã chọn' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith({ kind: 'error', message: 'Chưa xuất được danh sách đã chọn — vui lòng thử lại.' }));
  });
});

describe('CustomersPage table contract (SIL-169) + updatedAt carry (card 061026172805, FB-007)', () => {
  it('renders the 7-column verdict header and the title-cased identity', async () => {
    renderPage();
    // The verdict's column set: identity, MST, address, merged contact,
    // payment term, debt, kebab. The retired columns (Trạng thái, Cước thu /
    // trả, Cập nhật, split contact) must not come back as headers. (jsdom
    // renders both faces, so headers may also appear as mobile labels —
    // query all matches.) QA wave 8cea1a6b: the payment-term header carries
    // the full name — no abbreviated "HẠN TT".
    for (const header of ['Khách hàng', 'MST', 'Địa chỉ', 'Liên hệ', 'Hạn thanh toán', 'Còn phải thu']) {
      expect((await screen.findAllByText(header)).length).toBeGreaterThan(0);
    }
    expect(screen.queryByText('Hạn TT')).toBeNull();
    expect(screen.queryByText('Trạng thái')).toBeNull();
    expect(screen.queryByText('Cước thu / trả')).toBeNull();
    expect(screen.queryByText('Cập nhật')).toBeNull();
    // The stored ALL-CAPS name renders title-case with the abbreviation chip
    // (both the mobile card face and the table face).
    expect((await screen.findAllByText('Công Ty TNHH Ánh Dương')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Ánh Dương').length).toBeGreaterThan(0);
  });

  it('the last-updated timestamp moved into the detail drawer (FB-007 carry)', async () => {
    renderPage();
    await nameRow();
    // SIL-169 retired the Cập nhật COLUMN; the datum rides the row drawer —
    // the seeded row must still surface its formatted last-updated value.
    fireEvent.click(screen.getByRole('button', { name: 'Mở hồ sơ CÔNG TY TNHH ÁNH DƯƠNG' }));
    const drawer = await screen.findByRole('dialog', { name: 'Chi tiết Ánh Dương' });
    // formatDateTimeVN renders "HH:mm:ss D/M/YYYY" (time part is TZ-dependent;
    // 03:45Z stays on 6/10 in every VN-adjacent zone, so pin the date alone).
    expect(drawer.textContent).toContain('6/10/2026');
  });

  it('the inline header metrics render with stable testids (SIL-169 verdict a)', async () => {
    renderPage();
    await nameRow();
    // The aging projection is unavailable in this suite's mock env — the
    // overdue and risk metrics read the honest '—', never a fake 0. The idle
    // metric's ledger feed IS available (empty: the customer never posted) and
    // QA wave 8cea1a6b: a never-posted customer counts as idle anchored at
    // its creation date, so the sub line carries the "từ dd/MM" date instead
    // of the old bare fallback text.
    for (const testId of ['cus-metric-overdue', 'cus-metric-risk']) {
      const metric = screen.getByTestId(testId);
      expect(metric.textContent).toContain('—');
    }
    const idle = screen.getByTestId('cus-metric-idle30');
    expect(idle.textContent).toContain('1 KH');
    expect(idle.textContent).toContain('từ 01/08');
  });
});

// SIL-1316 (id 1622) · SIL-1344 — dòng quá hạn mang TIỀN quá hạn (K6.43) và
// phần tiền đó cộng lại đúng bằng KPI 'CÔNG NỢ QUÁ HẠN' — cùng phép tính hợp
// đồng (overdueAmount, money twin của maxOverdueDays), KHÔNG phải dải tuổi
// d30+d60+over90: QA 29/11 thấy KPI 5.5 tr (dải tuổi) mâu thuẫn dòng 86.6 tr
// (quá hạn thật) trên cùng màn hình. Fixture cố tình TÁCH HAI phép tính để
// pin đúng phép tính KPI dùng.
describe('overdue rows carry the money twin so they reconcile to the KPI (SIL-1316)', () => {
  it('shows the overdue portion beside the day count, matching the KPI measure', async () => {
    apiGet.mockReset().mockImplementation((url: string) => {
      if (String(url).includes('receivables-aging')) {
        return Promise.resolve({
          customers: [{
            customerId: 7, customerName: 'CÔNG TY TNHH ÁNH DƯƠNG', contactInfo: null,
            linkedSupplierId: null, linkedSupplierApBalance: 0,
            netBalance: 300400000, totalOutstanding: 300400000,
            aging: { current: 298400000, d30: 2000000, d60: 0, over90: 0 },
            maxOverdueDays: 36, overdueAmount: 83100000, lastPaymentDate: null, vehicleScopes: ['OWN'],
          }],
          page: 1, limit: 200, total: 1, totalPages: 1,
          totals: {
            total: 300400000, current: 298400000, d30: 2000000, d60: 0, over90: 0,
            currentCusts: 1, d30Custs: 1, d60Custs: 0, over90Custs: 0,
            overdueCount: 1, overdueAmount: 83100000, highRiskCount: 0,
          },
        });
      }
      return Promise.resolve({ items: [] });
    });
    renderPage();
    const row = await nameRow();
    // Dòng ghi đủ PHẦN quá hạn (83.1 tr) cạnh số ngày — không còn hiển thị
    // quá hạn chỉ có ngày.
    const sub = row.querySelector('.cus-debt-sub')!;
    expect(sub.textContent).toContain('quá hạn 36 ngày');
    expect(sub.textContent).toContain('83.1 tr');
    // KPI 'CÔNG NỢ QUÁ HẠN' = tổng các phần quá hạn hiển thị dưới dòng
    // (83.1 tr) — dứt khoát KHÔNG phải tổng dải tuổi (2 tr).
    expect(screen.getByTestId('cus-metric-overdue').textContent).toContain('83.1 tr');
  });
});
