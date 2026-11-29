import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// SIL-1281 (id 1577) — the summary table's Lập Phiếu link lands on
// /payables/:id?pay=1 (…&kind=carrier for carrier rows): the "Ghi thanh
// toán" dialog must be open on arrival, matching the /debt seeding contract.

const { useSupplierStatementMock, useToastMock } = vi.hoisted(() => ({
  useSupplierStatementMock: vi.fn(),
  useToastMock: vi.fn(),
}));

vi.mock('../hooks/useQueries', () => ({
  useSupplierStatement: useSupplierStatementMock,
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
  agingBuckets: [{ range: '0-30 ngày', amount: 18_000_000 }],
  totalOutstanding: 18_000_000,
  periodSummary: null,
};

function renderPage(entry: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/payables/:id" element={<PayableDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('PayableDetailPage — ?pay=1 seeds the payment dialog (SIL-1281, id 1577)', () => {
  beforeEach(() => {
    useSupplierStatementMock.mockReset().mockReturnValue({
      data: statement,
      isLoading: false,
      isFetching: false,
      error: null,
    });
    useToastMock.mockReset();
  });

  it('?pay=1: hộp "Ghi thanh toán" mở sẵn khi vào trang', async () => {
    renderPage('/payables/5?pay=1');
    expect(await screen.findByRole('dialog', { name: 'Ghi thanh toán' })).toBeTruthy();
  });

  it('không ?pay=1: hộp thoại đóng khi vào trang', async () => {
    renderPage('/payables/5?kind=carrier');
    await screen.findByText('NCC Nhiên liệu');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
