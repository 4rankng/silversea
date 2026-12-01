/**
 * SIL-1481 (EXP-01) — nút "Xuất sao kê" trên AP detail NCC phải ra file HOẶC
 * lỗi rõ. Repro QA 01/12: bấm Xuất sao kê — không download, không preview,
 * không tab mới, không lỗi (cả NCC đã trả lẫn chưa trả).
 *
 * Luật sau fix:
 *  - kỳ lọc của trang đi kèm request → file là SAO KÊ KỲ của đúng dải đang xem;
 *  - Excel: anchor nằm trong DOM + revoke trễ → tệp thực sự tải xuống;
 *  - PDF: popup bị chặn → báo lỗi rõ, không im lặng;
 *  - tệp rỗng / lỗi mạng → toast lỗi rõ.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { useSupplierStatementMock, useToastMock, getBlobMock } = vi.hoisted(() => ({
  useSupplierStatementMock: vi.fn(),
  useToastMock: vi.fn(),
  getBlobMock: vi.fn(),
}));

vi.mock('../hooks/useQueries', () => ({
  useSupplierStatement: useSupplierStatementMock,
}));

vi.mock('../lib/api', () => ({
  api: { getBlob: getBlobMock },
  ApiError: class ApiError extends Error { status = 500; },
}));

vi.mock('../components/shared/Toast', () => ({
  useToast: () => ({ toast: useToastMock }),
}));

vi.mock('../components/UI', () => ({
  Modal: ({ isOpen, title }: { isOpen: boolean; title: string }) =>
    isOpen ? <div role="dialog" aria-label={title} /> : null,
  useConfirm: () => ({ confirm: vi.fn(), dialog: null }),
}));

vi.mock('../hooks/animations', () => ({
  usePageAnimations: () => ({ rootRef: { current: null } }),
}));

vi.mock('../hooks/useBackShortcut', () => ({ useBackShortcut: vi.fn() }));

vi.mock('../hooks/useMediaQuery', () => ({ useMediaQuery: () => false }));

vi.mock('../components/billing/BillingDocumentsPanel', () => ({
  default: () => null,
}));

import PayableDetailPage from './PayableDetailPage';

const statement = {
  supplier: { id: 5, name: 'NCC Nhiên liệu', phone: null },
  ledgerRows: [],
  agingBuckets: [{ range: '0-30 ngày', amount: 48_263 }],
  totalOutstanding: 48_263,
  periodSummary: null,
};

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/payables/5']}>
        <Routes>
          <Route path="/payables/:id" element={<PayableDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openExportMenu() {
  fireEvent.click(await screen.findByRole('button', { name: /Xuất sao kê/ }));
}

beforeEach(() => {
  useSupplierStatementMock.mockReset().mockReturnValue({
    data: statement,
    isLoading: false,
    isFetching: false,
    error: null,
  });
  useToastMock.mockReset();
  getBlobMock.mockReset();
  window.URL.createObjectURL = vi.fn(() => 'blob:mock-statement');
  window.URL.revokeObjectURL = vi.fn();
});

describe('PayableDetailPage — nút Xuất sao kê ra file hoặc lỗi rõ (SIL-1481)', () => {
  it('Excel: gọi export kèm kỳ lọc của trang, anchor tải xuống, báo thành công', async () => {
    getBlobMock.mockResolvedValue(new Blob(['xlsx-bytes']));
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderPage();
    await openExportMenu();
    fireEvent.click(screen.getByRole('button', { name: /Excel/ }));

    await waitFor(() => expect(getBlobMock).toHaveBeenCalledTimes(1));
    const url = getBlobMock.mock.calls[0][0] as string;
    expect(url).toMatch(/\/ledger\/suppliers\/5\/statement\/export\?format=xlsx/);
    // Kỳ lọc của trang (mặc định tháng hiện tại) đi kèm — file là sao kê KỲ.
    expect(url).toMatch(/&dateFrom=\d{4}-\d{2}-\d{2}/);
    expect(url).toMatch(/&dateTo=\d{4}-\d{2}-\d{2}/);
    await waitFor(() => expect(anchorClick).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(useToastMock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'success', message: expect.stringMatching(/tệp Excel đang tải xuống/) }),
    ));
    anchorClick.mockRestore();
  });

  it('PDF: mở tab xem/để in và báo thành công', async () => {
    getBlobMock.mockResolvedValue(new Blob(['<html>'], { type: 'text/html' }));
    const open = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    renderPage();
    await openExportMenu();
    fireEvent.click(screen.getByRole('button', { name: /PDF/ }));

    await waitFor(() => expect(open).toHaveBeenCalledWith('blob:mock-statement', '_blank'));
    await waitFor(() => expect(useToastMock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'success', message: expect.stringMatching(/mở bản sao kê để in/) }),
    ));
    open.mockRestore();
  });

  it('popup bị chặn: báo lỗi rõ — không im lặng', async () => {
    getBlobMock.mockResolvedValue(new Blob(['<html>'], { type: 'text/html' }));
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    renderPage();
    await openExportMenu();
    fireEvent.click(screen.getByRole('button', { name: /PDF/ }));

    await waitFor(() => expect(useToastMock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'error', message: expect.stringMatching(/chặn cửa sổ/) }),
    ));
    open.mockRestore();
  });

  it('tệp rỗng: báo lỗi rõ thay vì tải tệp trống', async () => {
    getBlobMock.mockResolvedValue(new Blob([]));
    renderPage();
    await openExportMenu();
    fireEvent.click(screen.getByRole('button', { name: /Excel/ }));

    await waitFor(() => expect(useToastMock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'error', message: expect.stringMatching(/tệp sao kê trống/) }),
    ));
  });

  it('máy chủ lỗi: toast lỗi rõ (không im lặng)', async () => {
    getBlobMock.mockRejectedValue(new Error('boom'));
    renderPage();
    await openExportMenu();
    fireEvent.click(screen.getByRole('button', { name: /Excel/ }));

    await waitFor(() => expect(useToastMock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'error' }),
    ));
  });
});
