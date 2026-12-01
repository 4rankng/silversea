/**
 * SIL-1477 (FIN-03) — "Ghi thanh toán" physicalReference must be UNIQUE per
 * payment. QA repro (comments 13713/13728, build 0a91b366): the dialog sent a
 * FIXED `NCC-<date>` for EVERY vendor payment that day, so the second
 * same-day payment 409'd ("Mã giao dịch thực tế đã được ghi nhận trên tài
 * khoản này") no matter how unique the typed receipt code was. The treasury
 * key (account × direction × physicalReference, POSTED) is real: two payments
 * from one fund in one day must carry two different references. The typed
 * "Mã biên lai *" IS the transaction reference ("đối chiếu sao kê ngân hàng /
 * phiếu chi") — the payload carries it, never a per-date constant.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { useSupplierStatementMock, useToastMock, apiMock, ApiErrorMock } = vi.hoisted(() => ({
  useSupplierStatementMock: vi.fn(),
  useToastMock: vi.fn(),
  apiMock: { get: vi.fn(), post: vi.fn(), getBlob: vi.fn() },
  ApiErrorMock: class ApiError extends Error { status = 500; },
}));

vi.mock('../hooks/useQueries', () => ({
  useSupplierStatement: useSupplierStatementMock,
}));

vi.mock('../lib/api', () => ({
  api: apiMock,
  ApiError: ApiErrorMock,
}));

vi.mock('../components/shared/Toast', () => ({
  useToast: () => ({ toast: useToastMock }),
}));

// The payment dialog's fields and footer live as Modal children — render them
// (the export/pay-seed harnesses stub the Modal empty and never see the form).
vi.mock('../components/UI', () => ({
  Modal: ({ isOpen, title, children, footer }: {
    isOpen: boolean; title: string; children?: React.ReactNode; footer?: React.ReactNode;
  }) => (isOpen ? <div role="dialog" aria-label={title}>{children}{footer}</div> : null),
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
  agingBuckets: [{ range: '0-30 ngày', amount: 38_157 }],
  totalOutstanding: 38_157,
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

async function pay(receiptCode: string) {
  renderPage('/payables/5?pay=1');
  fireEvent.change(await screen.findByLabelText(/Số tiền/), { target: { value: '38157' } });
  fireEvent.change(screen.getByLabelText(/Mã biên lai/), { target: { value: receiptCode } });
  // UuiSelectField's plain/combobox variants differ in role (house helper).
  const fundTrigger = [...document.querySelectorAll('button[aria-haspopup="listbox"], [role="combobox"]')]
    .find((node) => (node.textContent ?? '').toLowerCase().includes('quỹ chi'));
  if (!fundTrigger) throw new Error('Quỹ chi trigger not found');
  fireEvent.click(fundTrigger);
  fireEvent.click(await screen.findByRole('option', { name: 'Quỹ tiền mặt R2-F2' }));
  fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
  await waitFor(() => expect(apiMock.post).toHaveBeenCalledTimes(1));
}

beforeEach(() => {
  vi.clearAllMocks();
  useSupplierStatementMock.mockReturnValue({ data: statement, isLoading: false, isError: false });
  // The dialog's two feeds: no open expenses (allocation satisfied trivially)
  // and one fund to pick.
  apiMock.get.mockResolvedValue({ items: [], accounts: [{ id: 3, name: 'Quỹ tiền mặt R2-F2' }] });
  apiMock.post.mockResolvedValue({});
});

describe('SIL-1477 — "Ghi thanh toán" physicalReference is unique per payment', () => {
  it('carries the typed Mã biên lai as the transaction reference, never NCC-<date>', async () => {
    await pay('QA-DEC01-COMPANY-PAY-38157');
    const [, body] = apiMock.post.mock.calls[0] as [string, Record<string, unknown>];
    expect(String(apiMock.post.mock.calls[0][0])).toContain('payments/vendor');
    expect(body.physicalReference).toBe('QA-DEC01-COMPANY-PAY-38157');
    expect(body.receiptId).toBe('QA-DEC01-COMPANY-PAY-38157');
    expect(body.physicalReference).not.toBe(`NCC-${String(body.date)}`);
  });

  it('two same-day payments carry two different references (the 409 repro)', async () => {
    await pay('QA-F3-1201-PAY-38157-H2');
    const first = (apiMock.post.mock.calls[0] as [string, Record<string, unknown>])[1];
    apiMock.post.mockClear();
    await pay('QA-F3-1201-PAY-38157-H3');
    const second = (apiMock.post.mock.calls[0] as [string, Record<string, unknown>])[1];
    // Same fund, same day, same amount — only the reference separates the two
    // treasury movements, so it MUST differ per payment.
    expect(second.date).toBe(first.date);
    expect(second.physicalReference).not.toBe(first.physicalReference);
    expect(second.physicalReference).toBe('QA-F3-1201-PAY-38157-H3');
    expect(first.physicalReference).toBe('QA-F3-1201-PAY-38157-H2');
  });
});
