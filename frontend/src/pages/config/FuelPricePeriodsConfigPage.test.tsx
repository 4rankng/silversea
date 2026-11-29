import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi, beforeEach } from 'vitest';

const { listFuelApprovalsMock, decideFuelApprovalsMock } = vi.hoisted(() => ({
  listFuelApprovalsMock: vi.fn(),
  decideFuelApprovalsMock: vi.fn(),
}));

vi.mock('../../api/quotationClient', () => ({
  quotationClient: {
    listFuelApprovals: listFuelApprovalsMock,
    decideFuelApprovals: decideFuelApprovalsMock,
  },
}));

let lastRenderForm: ((p: Record<string, unknown>) => ReactNode) | null = null;
type ListColumn = { header: string; render: (r: Record<string, unknown>) => ReactNode };
let lastColumns: ListColumn[] = [];

vi.mock('../../components/config/CrudTable', async () => {
  const React = await import('react');
  return {
    CrudTable: (props: { renderForm: (p: Record<string, unknown>) => ReactNode; columns: ListColumn[] }) => {
      lastRenderForm = props.renderForm;
      lastColumns = props.columns;
      return React.createElement('div', { 'data-testid': 'crud-table' });
    },
  };
});

vi.mock('../../hooks/animations', () => ({
  usePageAnimations: () => ({ rootRef: { current: null } }),
}));

// The quotation-approval inbox is an accountant surface (2026-09-27 sweep: the
// list route is Casbin-closed for CUS, whose nav still admits this page to
// ENTER fuel prices). Default the harness to ACCOUNTANT so the inbox renders;
// the CUS case below pins that it is gated off.
let currentRole = 'ACCOUNTANT';
vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { role: currentRole, capabilities: [] } }),
}));

import FuelPricePeriodsConfigPage from './FuelPricePeriodsConfigPage';

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <FuelPricePeriodsConfigPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderForm(props: Record<string, unknown> = {}) {
  if (!lastRenderForm) throw new Error('renderForm not captured');
  return render(
    <div data-testid="form-host">
      {lastRenderForm({ saving: false, onSave: vi.fn(), onCancel: vi.fn(), ...props }) as ReactNode}
    </div>,
  );
}

const SAVE = 'Thêm';

function fillFuelForm(host: HTMLElement, date: string, price: string, note: string) {
  fireEvent.change(within(host).getByLabelText('Ngày hiệu lực'), { target: { value: date } });
  // SIL-1413 (id 1813) supersession 2026-11-29: ₫ là ký hiệu VND duy nhất
  fireEvent.change(within(host).getByLabelText('Giá dầu mới (₫/lít)'), { target: { value: price } });
  fireEvent.change(within(host).getByLabelText('Ghi chú (tùy chọn)'), { target: { value: note } });
}

describe('FuelPricePeriodsConfigPage — TC-CUOC-002 fuel price entry', () => {
  beforeEach(() => {
    listFuelApprovalsMock.mockReset();
    decideFuelApprovalsMock.mockReset();
    listFuelApprovalsMock.mockResolvedValue({ items: [], total: 0 });
    decideFuelApprovalsMock.mockResolvedValue({ updated: [] });
  });

  it('renders the CrudTable surface', () => {
    renderPage();
    expect(screen.getByTestId('crud-table')).toBeTruthy();
  });

  // Card 20261004_333 — a failed pending-approvals fetch must surface the
  // error with retry, not render as "no pending work".
  it('shows the fetch-error state with retry instead of silence when the pending query fails', async () => {
    listFuelApprovalsMock.mockRejectedValue(new Error('500'));
    renderPage();
    expect(await screen.findByText('Không thể tải danh sách chờ xác nhận cập nhật báo giá', undefined, { timeout: 3000 })).toBeVisible();

    listFuelApprovalsMock.mockResolvedValue({ items: [], total: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await waitFor(() => expect(screen.queryByText('Không thể tải danh sách chờ xác nhận cập nhật báo giá')).not.toBeInTheDocument());
    expect(listFuelApprovalsMock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps the pending banner hidden without any error copy when the query succeeded empty', async () => {
    renderPage();
    await waitFor(() => expect(listFuelApprovalsMock).toHaveBeenCalled());
    expect(screen.queryByText('Không thể tải danh sách chờ xác nhận cập nhật báo giá')).not.toBeInTheDocument();
    expect(screen.queryByText('Không còn dòng chờ xác nhận.')).not.toBeInTheDocument();
  });

  it('blocks save when date/price empty or price is not positive', () => {
    renderPage();
    const onSave = vi.fn();
    const host = renderForm({ onSave });

    fireEvent.click(screen.getByText(SAVE));
    expect(onSave).not.toHaveBeenCalled();

    fillFuelForm(host.container as HTMLElement, '', '0', '');
    fireEvent.click(screen.getByText(SAVE));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('sends { effectiveFrom, unitPrice number, priceBasis, sourceNote } on save', async () => {
    renderPage();
    const onSave = vi.fn();
    const host = renderForm({ onSave });

    fillFuelForm(host.container as HTMLElement, '10/09/2026', '21740', 'Petrolimex 18/7');
    // SIL-1037 (K5.21/K5.23): cơ sở giá phải được ghi rõ — chọn "Chưa VAT".
    fireEvent.click(screen.getByRole('button', { name: /Cơ sở giá/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Chưa VAT' }));
    fireEvent.click(screen.getByText(SAVE));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({
      effectiveFrom: '2026-09-10',
      unitPrice: 21740,
      priceBasis: 'PRE_VAT',
      sourceNote: 'Petrolimex 18/7',
    });
  });

  it('SIL-1037: blocks save until cơ sở giá is chosen — date+price alone never saves', () => {
    renderPage();
    const onSave = vi.fn();
    const host = renderForm({ onSave });

    fillFuelForm(host.container as HTMLElement, '10/09/2026', '21740', '');
    fireEvent.click(screen.getByText(SAVE));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('SIL-1037: the list shows the recorded basis — Chưa VAT / Đã quy đổi / — for legacy rows', () => {
    renderPage();
    const basis = lastColumns.find((c) => c.header === 'Cơ sở giá');
    expect(basis).toBeTruthy();
    render(<span>{basis!.render({ priceBasis: 'PRE_VAT' } as Record<string, unknown>)}</span>);
    render(<span>{basis!.render({ priceBasis: 'CONVERTED' } as Record<string, unknown>)}</span>);
    render(<span>{basis!.render({ priceBasis: null } as Record<string, unknown>)}</span>);
    expect(screen.getByText('Chưa VAT')).toBeTruthy();
    expect(screen.getByText('Đã quy đổi')).toBeTruthy();
    expect(screen.getByText('—')).toBeTruthy();
  });

  it('SIL-1040 (K5.24): sau khi tạo kỳ giá mới, danh sách khách bị ảnh hưởng HIỆN lên với Đồng ý / Không / Để sau', async () => {
    // Lần tải đầu: chưa có dòng chờ. Sau khi tạo kỳ mới (spawn phía server):
    // 1 dòng chờ — alert phải refetch và tự mở danh sách ngay trong phiên.
    listFuelApprovalsMock
      .mockResolvedValueOnce({ items: [], total: 0 })
      .mockResolvedValue({
        items: [{
          id: 11, fuelPricePeriodId: 3, customerId: 1, quotationId: 1, status: 'PENDING',
          customerName: 'LONG MINH', quotationName: 'QA4B-TEST', quotationEffectiveDate: '2026-11-26',
          periodUnitPrice: '26500.00', periodEffectiveFrom: '2026-12-15', decidedAt: null,
        }],
        total: 1,
      });
    renderPage();
    await waitFor(() => expect(listFuelApprovalsMock).toHaveBeenCalled());

    const onSave = vi.fn();
    const host = renderForm({ onSave });
    fillFuelForm(host.container as HTMLElement, '15/12/2026', '26500', 'QA4B wave4 test source');
    fireEvent.click(screen.getByRole('button', { name: /Cơ sở giá/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Chưa VAT' }));
    fireEvent.click(screen.getByText(SAVE));
    await waitFor(() => expect(onSave).toHaveBeenCalled());

    // Danh sách khách bị ảnh hưởng tự mở — đủ 3 lựa chọn Đồng ý / Không / Để sau.
    const drawer = await screen.findByRole('dialog', { name: 'Đồng ý cập nhật báo giá' });
    expect(within(drawer).getByText('LONG MINH')).toBeTruthy();
    expect(within(drawer).getAllByRole('button', { name: 'Đồng ý' }).length).toBeGreaterThanOrEqual(1);
    expect(within(drawer).getAllByRole('button', { name: 'Không' }).length).toBeGreaterThanOrEqual(1);
    expect(within(drawer).getByRole('button', { name: 'Để sau' })).toBeTruthy();
  });

  it('card 20260922_61: pending banner surfaces the count and the drawer batch-list decides', async () => {
    listFuelApprovalsMock.mockResolvedValue({
      items: [
        { id: 11, fuelPricePeriodId: 3, customerId: 1, quotationId: 1, status: 'PENDING',
          customerName: 'LONG MINH', quotationName: 'Mẫu báo giá 1', quotationEffectiveDate: '2026-01-01',
          periodUnitPrice: '30000.00', periodEffectiveFrom: '2026-09-03', decidedAt: null },
        { id: 12, fuelPricePeriodId: 3, customerId: 2, quotationId: 2, status: 'PENDING',
          customerName: 'LOGCOM', quotationName: 'Mẫu báo giá 2', quotationEffectiveDate: '2026-02-01',
          periodUnitPrice: '30000.00', periodEffectiveFrom: '2026-09-03', decidedAt: null },
      ],
      total: 2,
    });
    renderPage();

    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toContain('ĐỒNG Ý CẬP NHẬT BÁO GIÁ');
    expect(banner.textContent).toContain('2');
    fireEvent.click(within(banner).getByRole('button', { name: 'Xem danh sách chờ' }));

    const drawer = await screen.findByRole('dialog', { name: 'Đồng ý cập nhật báo giá' });
    // Card 20260929_207: the select-all is a button with a scope-stating label
    // now, not a header checkbox — same intent, same ids reaching the call.
    fireEvent.click(within(drawer).getByRole('button', { name: /Chọn tất cả \(2\)/ }));
    await waitFor(() => expect(within(drawer).getByRole('button', { name: 'Đồng ý (2)' })).toBeEnabled());
    fireEvent.click(within(drawer).getByRole('button', { name: 'Đồng ý (2)' }));
    await waitFor(() => expect(decideFuelApprovalsMock).toHaveBeenCalledWith([11, 12], 'AGREED'));

    // Per-row path: a single row decides with only its own id.
    fireEvent.click(within(drawer).getAllByRole('button', { name: 'Không' })[0]);
    await waitFor(() => expect(decideFuelApprovalsMock).toHaveBeenCalledWith([11], 'DECLINED'));
  });

  it('card 20260922_61: no pending rows — no banner', async () => {
    listFuelApprovalsMock.mockResolvedValue({ items: [], total: 0 });
    renderPage();
    await waitFor(() => expect(listFuelApprovalsMock).toHaveBeenCalled());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not request the accountant approval inbox for a role the server refuses', async () => {
    // CUS may ENTER fuel prices here (docx §5-1) but the approval list route is
    // Casbin-closed to them: firing it produced a 403 on every visit
    // (2026-09-27 role sweep, /config/fuel-price-periods).
    currentRole = 'CUS';
    try {
      renderPage();
      expect(screen.getByTestId('crud-table')).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
      expect(listFuelApprovalsMock).not.toHaveBeenCalled();
    } finally {
      currentRole = 'ACCOUNTANT';
    }
  });
});
