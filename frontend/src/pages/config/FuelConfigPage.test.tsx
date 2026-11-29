import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import FuelConfigPage from './FuelConfigPage';

const { query, save, history } = vi.hoisted(() => ({ query: { data: null as null | Record<string, string>, isLoading: false, isError: false, refetch: vi.fn() }, save: vi.fn(), history: vi.fn() }));
vi.mock('../../hooks/useCatalogQueries', () => ({ useFuelConfig: () => query, useSaveFuelConfig: () => ({ mutateAsync: save }) }));
vi.mock('../../api/configClient', () => ({ configClient: { getFuelPriceHistory: history } }));
vi.mock('../../hooks/animations', () => ({ usePageAnimations: () => ({ rootRef: { current: null } }) }));

function screenTree() {
  return <QueryClientProvider client={new QueryClient()}><MemoryRouter><FuelConfigPage /></MemoryRouter></QueryClientProvider>;
}
function fillRequired() {
  fireEvent.change(screen.getByLabelText('Định mức có tải (lít/100km)'), { target: { value: '35' } });
  fireEvent.change(screen.getByLabelText('Định mức xe không (lít/100km)'), { target: { value: '22' } });
  // SIL-1413 (id 1813) supersession 2026-11-29: ₫ là ký hiệu VND duy nhất
  fireEvent.change(screen.getByLabelText('Đơn giá nhiên liệu hiện hành (₫/lít)'), { target: { value: '23000' } });
}

beforeEach(() => {
  vi.clearAllMocks();
  query.data = null; query.isLoading = false; query.isError = false;
  history.mockResolvedValue([]);
});

describe('initial and conflicting fuel configuration', () => {
  it('saves a genuine initial configuration without a missing-version token', async () => {
    save.mockResolvedValue({});
    render(screenTree());
    fillRequired();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0]).not.toHaveProperty('expectedUpdatedAt');
    expect(save.mock.calls[0][0]).toMatchObject({ loadedNorm: 35, emptyNorm: 22, unitPrice: 23000 });
  });

  it('keeps the edited draft when the authoritative version refreshes after conflict', async () => {
    query.data = { loadedNorm: '30', emptyNorm: '20', unitPrice: '20000', updatedAt: '2026-09-01T00:00:00Z' };
    save.mockRejectedValue(Object.assign(new Error('conflict'), { status: 409 }));
    const ui = render(screenTree());
    fireEvent.change(screen.getByLabelText('Định mức có tải (lít/100km)'), { target: { value: '35' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await screen.findByText(/Giữ nguyên các giá trị bạn nhập/);
    query.data = { ...query.data, loadedNorm: '40', updatedAt: '2026-09-02T00:00:00Z' };
    ui.rerender(screenTree());
    expect((screen.getByLabelText('Định mức có tải (lít/100km)') as HTMLInputElement).value).toBe('35');
    expect(save.mock.calls[0][0].expectedUpdatedAt).toBe('2026-09-01T00:00:00Z');
    save.mockResolvedValue({});
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1][0]).toMatchObject({ loadedNorm: 35, expectedUpdatedAt: '2026-09-02T00:00:00Z' });
  });

  it('does not turn a failed config read into an empty first-save form', () => {
    query.isError = true;
    render(screenTree());
    expect(screen.getByRole('button', { name: 'Lưu cấu hình' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Tải lại cấu hình' })).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
  });
});

describe('fuel price history table', () => {
  it('renders a real table on the --table adoption, with the changer display name', async () => {
    history.mockResolvedValue([
      { id: 1, unitPrice: '17842.593', effectiveDate: '2026-09-01T00:00:00Z', changedBy: 3, changedByName: 'Nguyễn Văn A', note: 'Cấu hình ban đầu' },
      { id: 2, unitPrice: '18200', effectiveDate: '2026-09-20T00:00:00Z', changedBy: null, changedByName: null, note: null },
    ]);
    render(screenTree());
    const historyPanel = await screen.findByText('Lịch sử giá nhiên liệu');
    const table = historyPanel.closest('.panel, [class*=panel]')?.parentElement?.querySelector('table') ?? document.querySelector('.record-table');
    expect(table).toBeTruthy();
    // The wrap declares the table-mode adoption: a 4-column ledger stays a
    // table on desktop instead of misclassifying into the phone card band.
    expect(table!.closest('.record-table-wrap')!.className).toContain('record-table-wrap--table');
    const headers = Array.from(table!.querySelectorAll('thead th')).map((th) => th.textContent?.trim());
    expect(headers).toEqual(['Ngày hiệu lực', 'Đơn giá (₫/lít)', 'Người thay đổi', 'Ghi chú']);
    // Card 20261002_290: the name column shows the RESOLVED display name —
    // the internal changedBy id never renders (§2), and an unresolved row
    // reads the house dash without ever exposing the id.
    const nameCells = Array.from(table!.querySelectorAll('tbody td[data-label="Người thay đổi"]')).map(td => td.textContent?.trim());
    expect(nameCells).toEqual(['Nguyễn Văn A', '—']);
  });
});
