/**
 * SIL-1511 (LCL-03) — tariff identity regression with the QA two-same-name
 * fixture. Repro (board 2060): Admin picked the 'KCN ĐÔNG VĂN, HÀ NAM'
 * option; the saved tariff's grid row rendered 'KCN Đồng Văn, Ninh Bình' and
 * the CUS quote looked up 'khách hàng #76, tuyến #9' — the operator could
 * not verify the route mapping. Pins:
 *   1. picker options carry the identity label law and two same-name routes
 *      (Hà Nam vs Ninh Bình) stay distinguishable;
 *   2. saving a tariff binds the PICKED route-id (route A) — never a
 *      same-name sibling by label/name/position;
 *   3. the saved row renders the SAME identity in the grid (picker survives
 *      save/reload as the same route id);
 *   4. labels that normalize equal disambiguate explicitly via the full name.
 * The quote half of the chain (same id-keying) is pinned in
 * backend/src/tests/unit/sil1511-tariff-route-identity.test.ts.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { PricingTable } from '@tingting/shared';

type Column = { header: string; render: (pt: PricingTable) => ReactNode };
let lastRenderForm: ((p: Record<string, unknown>) => ReactNode) | null = null;
let lastColumns: Column[] = [];

const catalogs = vi.hoisted(() => ({
  customers: [{ id: 7, name: 'Khách QA UI 1128', shortName: 'QA UI 1128' }],
  routes: [
    // The QA pair — two 'KCN Đồng Văn' routes, Hà Nam vs Ninh Bình.
    { id: 9, name: 'KCN Đồng Văn, Hà Nam', shortName: 'KCN ĐÔNG VĂN, HÀ NAM', code: 'KCN Đồng Văn' },
    { id: 10, name: 'KCN Đồng Văn, Ninh Bình', shortName: 'KCN ĐÔNG VĂN, NINH BÌNH', code: 'KCN Đồng Văn' },
    // A label-collision pair for the disambiguation law.
    { id: 11, name: 'KCN Quế Võ, Bắc Ninh', shortName: 'KCN QUẾ VÕ' },
    { id: 12, name: 'KCN Quế Võ, Nam Sơn, Bắc Ninh', shortName: 'KCN QUẾ VÕ' },
  ],
}));

vi.mock('../../components/config/CrudTable', async () => {
  // vi.mock factories are hoisted ABOVE the import list, so a static React
  // import is not yet initialized when this factory runs — the dynamic
  // import is the only way to reach React.createElement here (same pattern
  // as PricingTablesConfigPage.carrier-price.test.tsx).
  const React = await import('react');
  return {
    CrudTable: (props: { renderForm: (p: Record<string, unknown>) => ReactNode; columns: Column[] }) => {
      lastRenderForm = props.renderForm;
      lastColumns = props.columns;
      return React.createElement('div', { 'data-testid': 'crud-table' });
    },
  };
});

vi.mock('../../hooks/animations', () => ({
  usePageAnimations: () => ({ rootRef: { current: null } }),
}));

vi.mock('../../hooks/useCatalogQueries', () => ({
  useAllCustomers: () => ({ data: catalogs.customers, isError: false, isLoading: false, refetch: vi.fn() }),
  useRoutesDropdown: () => ({ data: catalogs.routes, isError: false, isLoading: false, refetch: vi.fn() }),
  useContainerTypes: () => ({ data: [], isError: false, isLoading: false, refetch: vi.fn() }),
  useVehicleSizeClasses: () => ({ data: [], isError: false, isLoading: false, refetch: vi.fn() }),
}));

import PricingTablesConfigPage from './PricingTablesConfigPage';

const row = (routeId: number): PricingTable => ({
  id: routeId, customerId: 7, routeId, price: '281731', carrierPrice: null,
  containerTypeId: null, rateKey: '15T', vehicleSizeClassId: null,
  effectiveDate: '2026-12-01', createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z', deletedAt: null,
});

function renderPageAndForm(formProps: Record<string, unknown> = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PricingTablesConfigPage />
    </QueryClientProvider>,
  );
  if (!lastRenderForm) throw new Error('renderForm not captured');
  render(
    <QueryClientProvider client={new QueryClient()}>
      {lastRenderForm({ saving: false, onCancel: vi.fn(), ...formProps }) as ReactNode}
    </QueryClientProvider>,
  );
}

/** The picker trigger is a select button below the searchable threshold and
 *  a combobox above it (UuiSelectField auto-search) — resolve either. */
function pickerTrigger(name: RegExp): HTMLElement {
  const trigger = screen.queryByRole('button', { name })
    ?? screen.queryByRole('combobox', { name });
  if (!trigger) throw new Error(`picker trigger ${name} not found`);
  return trigger;
}

describe('SIL-1511 — picker/save/grid dùng cùng identity tuyến (fixture 2 tuyến trùng tên)', () => {
  it('hai tuyến cùng tên "KCN Đồng Văn" phân biệt được trong picker', async () => {
    renderPageAndForm();
    fireEvent.click(pickerTrigger(/Tuyến đường/));
    expect(await screen.findByRole('option', { name: 'KCN ĐÔNG VĂN, HÀ NAM' })).toBeTruthy();
    expect(await screen.findByRole('option', { name: 'KCN ĐÔNG VĂN, NINH BÌNH' })).toBeTruthy();
  });

  it('lưu bảng giá mang ĐÚNG route-id của mục đã chọn (route A), không dính tuyến cùng tên', async () => {
    const onSave = vi.fn();
    renderPageAndForm({ onSave });
    fireEvent.click(pickerTrigger(/Khách hàng/));
    fireEvent.click(await screen.findByRole('option', { name: 'QA UI 1128' }));
    fireEvent.click(pickerTrigger(/Tuyến đường/));
    fireEvent.click(await screen.findByRole('option', { name: 'KCN ĐÔNG VĂN, HÀ NAM' }));
    // The searchable route picker is itself an input — the money fields are
    // the plain (non-combobox) inputs, price first.
    const priceInput = Array.from(document.querySelectorAll('[data-config-form] input'))
      .filter((el) => el.getAttribute('role') !== 'combobox')[0] as HTMLInputElement;
    fireEvent.change(priceInput, { target: { value: '281731' } });
    fireEvent.click(screen.getByRole('button', { name: /Thêm/ }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ customerId: 7, routeId: 9, price: 281731 }));
  });

  it('dòng đã lưu render CÙNG identity với picker (save/reload giữ nguyên route-id)', () => {
    renderPageAndForm();
    const column = lastColumns.find((c) => c.header === 'Tuyến đường')!;
    render(<span data-testid="cell-a">{column.render(row(9))}</span>);
    render(<span data-testid="cell-b">{column.render(row(10))}</span>);
    expect(screen.getByTestId('cell-a').textContent).toBe('KCN ĐÔNG VĂN, HÀ NAM');
    expect(screen.getByTestId('cell-b').textContent).toBe('KCN ĐÔNG VĂN, NINH BÌNH');
  });

  it('label chuẩn hóa bằng nhau → phân biệt tường minh bằng tên đầy đủ (tên mang tỉnh)', async () => {
    renderPageAndForm();
    fireEvent.click(pickerTrigger(/Tuyến đường/));
    expect(await screen.findByRole('option', { name: 'KCN Quế Võ, Bắc Ninh' })).toBeTruthy();
    expect(await screen.findByRole('option', { name: 'KCN Quế Võ, Nam Sơn, Bắc Ninh' })).toBeTruthy();
  });
});
