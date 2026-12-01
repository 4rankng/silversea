import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  useCustomerStatementMock,
  useSupplierStatementMock,
  apiGetMock,
  apiPostMock,
  toastMock,
  refetchMock,
  randomUuidMock,
} = vi.hoisted(() => ({
  useCustomerStatementMock: vi.fn(),
  useSupplierStatementMock: vi.fn(),
  apiGetMock: vi.fn(),
  apiPostMock: vi.fn(),
  toastMock: vi.fn(),
  refetchMock: vi.fn(),
  randomUuidMock: vi.fn(),
}));

vi.mock('../hooks/useQueries', () => ({
  useCustomerStatement: useCustomerStatementMock,
  useSupplierStatement: useSupplierStatementMock,
}));

vi.mock('../lib/api', () => ({
  api: {
    get: apiGetMock,
    post: apiPostMock,
    getBlob: vi.fn(),
  },
  // expenseAccountingClient (the Quỹ thu catalog) re-exports this from the
  // same module — a factory mock must declare every named export it uses.
  fileCommandFingerprint: vi.fn(),
}));

vi.mock('../components/shared/Toast', () => ({
  useToast: () => ({ toast: toastMock }),
}));

vi.mock('../hooks/animations', () => ({
  usePageAnimations: () => ({ rootRef: { current: null } }),
}));

vi.mock('../hooks/useBackShortcut', () => ({
  useBackShortcut: vi.fn(),
}));

vi.mock('../hooks/useMediaQuery', () => ({
  useMediaQuery: () => false,
}));

vi.mock('../components/UI', () => ({
  // Mirrors the real Modal's Enter-to-confirm shortcut (useConfirmShortcuts)
  // so the submit path that bypasses the disabled button stays reachable.
  Modal: ({ isOpen, title, children, footer, onConfirm }: {
    isOpen: boolean;
    title: string;
    children: React.ReactNode;
    footer: React.ReactNode;
    onConfirm?: () => void;
  }) => {
    React.useEffect(() => {
      if (!isOpen || !onConfirm) return;
      const handler = (e: KeyboardEvent) => {
        if (e.key !== 'Enter' || e.shiftKey) return;
        const target = e.target as HTMLElement | null;
        if (target && ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(target.tagName)) {
          if (target.tagName === 'BUTTON') return;
          e.preventDefault();
          onConfirm();
        }
      };
      window.addEventListener('keydown', handler);
      return () => window.removeEventListener('keydown', handler);
    }, [isOpen, onConfirm]);
    return isOpen ? (
      <div role="dialog" aria-label={title}>
        <div>{children}</div>
        <div>{footer}</div>
      </div>
    ) : null;
  },
}));

vi.mock('../components/shared/Breadcrumbs', () => ({
  Breadcrumbs: () => null,
}));

vi.mock('../components/shared/Tooltip', () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('../components/AssetIcon', () => ({
  default: () => null,
}));

vi.mock('../components/billing/BillingDocumentsPanel', () => ({
  default: () => null,
}));

import DebtDetailPage from './DebtDetailPage';
const statement = {
  customer: {
    id: 7,
    name: 'Công ty Minh Hải',
    contactInfo: '0909123456',
    isCarrier: false,
    debitNoteMode: 'MONTHLY',
  },
  ledgerRows: [],
  agingBuckets: [
    { range: '0-30 ngày', amount: 1_500_000 },
    { range: '31-60 ngày', amount: 0 },
    { range: '61-90 ngày', amount: 0 },
    { range: 'Trên 90 ngày', amount: 0 },
  ],
  totalOutstanding: 1_500_000,
  unpaidTrips: [
    {
      tripId: 11,
      date: '2026-07-20',
      issueTimestamp: '2026-07-20T08:00:00.000Z',
      outstanding: 1_500_000,
      note: 'Hải Phòng - Hà Nội',
      originalDueDate: '2026-07-25',
      processingDueDate: '2026-07-25',
      dueDateAdjusted: false,
    },
  ],
};

function renderPage(entry = '/debt/7') {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/debt/:id" element={<DebtDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('DebtDetailPage payment flow', () => {
  beforeEach(() => {
    useCustomerStatementMock.mockReset();
    useSupplierStatementMock.mockReset();
    apiGetMock.mockReset();
    apiPostMock.mockReset();
    toastMock.mockReset();
    refetchMock.mockReset();
    randomUuidMock.mockReset();
    let uuidCounter = 0;
    randomUuidMock.mockImplementation(() => {
      uuidCounter += 1;
      return `retry-key-${uuidCounter}`;
    });
    vi.stubGlobal('crypto', { randomUUID: randomUuidMock });

    useCustomerStatementMock.mockImplementation((_id: string | undefined, range?: unknown) => (
      range
        ? { data: statement, isFetching: false, refetch: refetchMock }
        : { data: statement, isLoading: false, error: null }
    ));
    useSupplierStatementMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      isPlaceholderData: false,
      isError: false,
      refetch: vi.fn(),
    });
    apiGetMock.mockResolvedValue([]);
  });

  // Card 20260930_237: the amount-only submit + retry-key + overpayment-copy
  // chain measured 5.3s at the full-run flake point; explicit 15s contract
  // matching the house drawer-interaction deadline.
  it('SIL-1281 (id 1577): ?pay=1 mở sẵn hộp thoại Ghi nhận thanh toán khi vào trang (link Lập Phiếu từ bảng tổng hợp)', async () => {
    renderPage('/debt/7?pay=1');
    // The dialog is up WITHOUT clicking "Ghi nhận thanh toán" — the summary
    // table's Lập Phiếu link lands here ready to record the phiếu thu.
    expect(await screen.findByRole('dialog', { name: 'Ghi nhận thanh toán — Công ty Minh Hải' })).toBeTruthy();
  });

  it('submits amount-only with a stable retry key, does not cap overpayment, and shows allocated/unapplied copy', { timeout: 15000 }, async () => {
    apiPostMock
      .mockRejectedValueOnce(new Error('Mạng chập chờn, vui lòng thử lại.'))
      .mockResolvedValueOnce({
        replayed: false,
        result: {
          id: 91,
          receiptId: 'PT-20260727-01',
          customerId: 7,
          receivedAmount: 2_000_000,
          allocations: [
            {
              tripId: 11,
              amount: 1_500_000,
              processingDueDate: '2026-07-25',
              issueTimestamp: '2026-07-20T08:00:00.000Z',
            },
          ],
          allocatedTotal: 1_500_000,
          unappliedAmount: 500_000,
          allocationMethod: 'OLDEST_DUE',
          createdAt: '2026-07-27T09:00:00.000Z',
        },
      });

    renderPage();

    fireEvent.click(screen.getAllByRole('button', { name: 'Ghi nhận thanh toán' })[0]);
    fireEvent.change(screen.getByLabelText(/Số tiền nhận/), { target: { value: '2000000' } });
    fireEvent.change(screen.getByLabelText(/Mã biên lai/), { target: { value: 'PT-20260727-01' } });

    fireEvent.click(screen.getByRole('button', { name: 'Ghi nhận' }));
    await waitFor(() => expect(screen.getByText(/Mạng chập chờn/)).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Ghi nhận' }));

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(2));
    expect(apiPostMock).toHaveBeenNthCalledWith(
      1,
      '/payments/receive',
      {
        customerId: 7,
        receiptId: 'PT-20260727-01',
        amount: 2_000_000,
      },
      {
        headers: { 'Idempotency-Key': 'retry-key-4' },
      },
    );
    expect(apiPostMock).toHaveBeenNthCalledWith(
      2,
      '/payments/receive',
      {
        customerId: 7,
        receiptId: 'PT-20260727-01',
        amount: 2_000_000,
      },
      {
        headers: { 'Idempotency-Key': 'retry-key-4' },
      },
    );

    await waitFor(() =>
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'success',
        message: expect.stringContaining('còn 500.000'),
      })),
    );
    expect(refetchMock).toHaveBeenCalled();
  });

  it('rotates the retry key when the user edits the amount after a failed submit', async () => {
    apiPostMock
      .mockRejectedValueOnce(new Error('Mạng chập chờn, vui lòng thử lại.'))
      .mockResolvedValueOnce({
        replayed: false,
        result: {
          id: 92,
          receiptId: 'PT-20260727-02',
          customerId: 7,
          receivedAmount: 2_500_000,
          allocations: [
            {
              tripId: 11,
              amount: 1_500_000,
              processingDueDate: '2026-07-25',
              issueTimestamp: '2026-07-20T08:00:00.000Z',
            },
          ],
          allocatedTotal: 1_500_000,
          unappliedAmount: 1_000_000,
          allocationMethod: 'OLDEST_DUE',
          createdAt: '2026-07-27T09:05:00.000Z',
        },
      });

    renderPage();

    fireEvent.click(screen.getAllByRole('button', { name: 'Ghi nhận thanh toán' })[0]);
    fireEvent.change(screen.getByLabelText(/Số tiền nhận/), { target: { value: '2000000' } });
    fireEvent.change(screen.getByLabelText(/Mã biên lai/), { target: { value: 'PT-20260727-02' } });

    fireEvent.click(screen.getByRole('button', { name: 'Ghi nhận' }));
    await waitFor(() => expect(screen.getByText(/Mạng chập chờn/)).toBeTruthy());

    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Số tiền nhận/), { target: { value: '2500000' } });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ghi nhận' }));

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(2));
    expect(apiPostMock).toHaveBeenNthCalledWith(
      1,
      '/payments/receive',
      {
        customerId: 7,
        receiptId: 'PT-20260727-02',
        amount: 2_000_000,
      },
      {
        headers: { 'Idempotency-Key': 'retry-key-4' },
      },
    );
    expect(apiPostMock).toHaveBeenNthCalledWith(
      2,
      '/payments/receive',
      {
        customerId: 7,
        receiptId: 'PT-20260727-02',
        amount: 2_500_000,
      },
      {
        headers: { 'Idempotency-Key': 'retry-key-5' },
      },
    );
  });

  // Card 111026105600 (FB-048): an invalid amount must paint the red invalid
  // boundary on the offending input, not only raise the pink banner.
  it('marks the amount input invalid when the amount is not a positive number', async () => {
    renderPage();

    fireEvent.click(screen.getAllByRole('button', { name: 'Ghi nhận thanh toán' })[0]);
    const amountInput = screen.getByLabelText(/Số tiền nhận/);
    expect(amountInput).not.toHaveAttribute('aria-invalid', 'true');

    fireEvent.change(amountInput, { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText(/Mã biên lai/), { target: { value: 'TEST' } });

    fireEvent.click(screen.getByRole('button', { name: 'Ghi nhận' }));

    // AC-1 + AC-2: red boundary on the field AND the banner still raised.
    await waitFor(() => expect(amountInput).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getByText('Số tiền không hợp lệ.')).toBeTruthy();
    expect(apiPostMock).not.toHaveBeenCalled();

    // AC-3: correcting the draft clears the invalid state.
    fireEvent.change(amountInput, { target: { value: '1500000' } });
    expect(amountInput).not.toHaveAttribute('aria-invalid', 'true');
  });

  // AC-4: the invalid boundary must land on the field that actually failed.
  // The submit button is disabled while the receipt is blank, but the Modal's
  // Enter shortcut calls submitPayment directly — that is the reachable path.
  it('marks the receipt input — not the amount — when the receipt code is missing', async () => {
    renderPage();

    fireEvent.click(screen.getAllByRole('button', { name: 'Ghi nhận thanh toán' })[0]);
    const amountInput = screen.getByLabelText(/Số tiền nhận/);
    const receiptInput = screen.getByLabelText(/Mã biên lai/);
    fireEvent.change(amountInput, { target: { value: '1500000' } });

    fireEvent.keyDown(receiptInput, { key: 'Enter', code: 'Enter' });

    await waitFor(() => expect(screen.getByText('Mã biên lai là bắt buộc.')).toBeTruthy());
    expect(receiptInput).toHaveAttribute('aria-invalid', 'true');
    expect(amountInput).not.toHaveAttribute('aria-invalid', 'true');
    expect(apiPostMock).not.toHaveBeenCalled();
  });

  it('renders the credit strip from authoritative exposure fields instead of the statement balance', () => {
    const creditAwareStatement = {
      ...statement,
      customer: {
        ...statement.customer,
        creditLimit: '100000000',
        creditWarningThreshold: '0.8',
      },
      totalOutstanding: 70_000_000,
      approvedUncollected: 20_000_000,
      totalExposure: 90_000_000,
      utilization: 0.9,
      availableCapacity: 10_000_000,
    };

    useCustomerStatementMock.mockImplementation((_id: string | undefined, range?: unknown) => (
      range
        ? { data: creditAwareStatement, isFetching: false, refetch: refetchMock }
        : { data: creditAwareStatement, isLoading: false, error: null }
    ));

    renderPage();

    const creditStrip = screen.getByLabelText('Hạn mức công nợ');
    expect(within(creditStrip).getByText('Tổng dư nợ kiểm hạn')).toBeTruthy();
    expect(within(creditStrip).getByText('Đã ghi nhận, chưa thu')).toBeTruthy();
    expect(within(creditStrip).getByText('Tỷ lệ sử dụng')).toBeTruthy();
    expect(within(creditStrip).getByText('Hạn mức còn lại')).toBeTruthy();
    // Card 071026141540: the money idiom is spaced at the unit (house law FB-034).
    expect(within(creditStrip).getByText('100.000.000 ₫')).toBeTruthy();
    expect(within(creditStrip).getByText('90.000.000 ₫')).toBeTruthy();
    expect(within(creditStrip).getByText('20.000.000 ₫')).toBeTruthy();
    expect(within(creditStrip).getByText('90%')).toBeTruthy();
    expect(within(creditStrip).getByText('10.000.000 ₫')).toBeTruthy();
    expect(within(creditStrip).queryByText('Dư nợ hiện tại')).toBeNull();
  });

  // SIL-1247 — "Ghi nhận thanh toán xong hộp thoại lỗi — không thấy bảng phân bổ":
  // sau khi ghi nhận, hộp thoại hiện bảng phân bổ (tiền vào khoản nào, còn lại
  // bao nhiêu chưa phân bổ) thay vì đóng ngay; result thiếu khóa allocations
  // (deploy skew) không được sập hộp thoại bằng 'n.allocations is undefined'.
  it('SIL-1247: sau khi ghi nhận, hộp thoại hiện bảng phân bổ + phần chưa phân bổ', async () => {
    apiPostMock.mockResolvedValueOnce({
      replayed: false,
      result: {
        id: 93,
        receiptId: 'PT-20260727-03',
        customerId: 7,
        receivedAmount: 2_000_000,
        allocations: [
          { tripId: 11, amount: 1_500_000, processingDueDate: '2026-07-25', issueTimestamp: '2026-07-20T08:00:00.000Z' },
        ],
        allocatedTotal: 1_500_000,
        unappliedAmount: 500_000,
        allocationMethod: 'OLDEST_DUE',
        createdAt: '2026-07-27T09:00:00.000Z',
      },
    });

    renderPage();
    fireEvent.click(screen.getAllByRole('button', { name: 'Ghi nhận thanh toán' })[0]);
    fireEvent.change(screen.getByLabelText(/Số tiền nhận/), { target: { value: '2000000' } });
    fireEvent.change(screen.getByLabelText(/Mã biên lai/), { target: { value: 'PT-20260727-03' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ghi nhận' }));

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByText(/Đã ghi nhận phiếu thu/)).toBeTruthy());
    // Bảng phân bổ: dòng khoản nợ mang tên chuyến + số tiền vào đúng khoản.
    expect(within(dialog).getByText('Hải Phòng - Hà Nội')).toBeTruthy();
    expect(within(dialog).getAllByText(/1\.500\.000/).length).toBeGreaterThan(0);
    expect(within(dialog).getByText(/Còn lại chưa phân bổ/)).toHaveTextContent(/500\.000 ₫/);
    expect(within(dialog).getByRole('button', { name: /Đóng/ })).toBeTruthy();
  });

  it('SIL-1247: result thiếu khóa allocations (deploy skew) — không sập, bảng rỗng, không hiện băng lỗi', async () => {
    apiPostMock.mockResolvedValueOnce({
      replayed: false,
      result: {
        id: 94,
        receiptId: 'PT-20260727-04',
        customerId: 7,
        receivedAmount: 500_000,
        allocatedTotal: 0,
        unappliedAmount: 500_000,
        allocationMethod: 'OLDEST_DUE',
        createdAt: '2026-07-27T09:30:00.000Z',
      },
    });

    renderPage();
    fireEvent.click(screen.getAllByRole('button', { name: 'Ghi nhận thanh toán' })[0]);
    fireEvent.change(screen.getByLabelText(/Số tiền nhận/), { target: { value: '500000' } });
    fireEvent.change(screen.getByLabelText(/Mã biên lai/), { target: { value: 'PT-20260727-04' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ghi nhận' }));

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByText(/Đã ghi nhận phiếu thu/)).toBeTruthy());
    expect(within(dialog).queryByText(/allocations is undefined/)).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/Đã xảy ra lỗi|Lỗi khi ghi nhận/)).not.toBeInTheDocument();
    expect(within(dialog).getByText(/Còn lại chưa phân bổ/)).toBeTruthy();
  });

  it('SIL-1445 (id 1918): resubmitting the receipt already on file shows "đã được ghi nhận trước đó" and points at the old receipt', { timeout: 15000 }, async () => {
    apiPostMock.mockResolvedValue({
      result: {
        id: 91,
        receiptId: 'QA-AUD/00862',
        customerId: 7,
        receivedAmount: 17_863,
        allocatedTotal: 0,
        unappliedAmount: 17_863,
        refundedAmount: 0,
        allocations: [],
        version: 1,
        allocationMethod: 'OLDEST_DUE',
        createdAt: '2026-11-29T09:00:00.000Z',
      },
      replayed: true,
    });

    renderPage('/debt/7?pay=1');
    const dialog = await screen.findByRole('dialog', { name: 'Ghi nhận thanh toán — Công ty Minh Hải' });
    fireEvent.change(within(dialog).getByLabelText(/Số tiền nhận/), { target: { value: '17863' } });
    fireEvent.change(within(dialog).getByLabelText(/Mã biên lai/), { target: { value: 'QA-AUD/00862' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ghi nhận' }));

    await waitFor(() => expect(apiPostMock).toHaveBeenCalled());
    // "trả kết quả đã ghi nhận và chỉ rõ phiếu cũ": the panel names the receipt
    // already on file with its record date instead of claiming a new record.
    expect(await within(dialog).findByText(/đã được ghi nhận trước đó \(ngày 29\/11\/2026\)/)).toBeTruthy();
    expect(within(dialog).getByText('QA-AUD/00862')).toBeTruthy();
  });

  // ── Round 2 — QA fail #12878 repro (fixture QA-AUD/00863, 17.863 ₫ → 20.000 ₫) ──

  it('SIL-1445 R2-a/R2-d (QA #12878): gửi lại y hệt QA-AUD/00863 (17.863 ₫) — trạng thái REPLAY nêu mã + ngày cũ, phân biệt trạng thái ghi nhận thường', { timeout: 15000 }, async () => {
    apiPostMock.mockResolvedValue({
      replayed: true,
      result: {
        id: 91,
        receiptId: 'QA-AUD/00863',
        customerId: 7,
        receivedAmount: 17_863,
        allocatedTotal: 17_863,
        unappliedAmount: 0,
        refundedAmount: 0,
        allocations: [
          { tripId: 11, amount: 17_863, processingDueDate: '2026-07-25', issueTimestamp: '2026-07-20T08:00:00.000Z' },
        ],
        version: 1,
        allocationMethod: 'OLDEST_DUE',
        createdAt: '2026-11-29T09:00:00.000Z',
      },
    });

    renderPage('/debt/7?pay=1');
    const dialog = await screen.findByRole('dialog', { name: 'Ghi nhận thanh toán — Công ty Minh Hải' });
    fireEvent.change(within(dialog).getByLabelText(/Số tiền nhận/), { target: { value: '17863' } });
    fireEvent.change(within(dialog).getByLabelText(/Mã biên lai/), { target: { value: 'QA-AUD/00863' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ghi nhận' }));

    await waitFor(() => expect(apiPostMock).toHaveBeenCalled());
    // The re-typed identical submission goes out as the same business content.
    expect(apiPostMock).toHaveBeenCalledWith(
      '/payments/receive',
      { customerId: 7, receiptId: 'QA-AUD/00863', amount: 17863 },
      expect.anything(),
    );
    // REPLAY state "chỉ rõ phiếu cũ": old code AND its record date…
    expect(await within(dialog).findByText(/đã được ghi nhận trước đó \(ngày 29\/11\/2026\)/)).toBeTruthy();
    expect(within(dialog).getByText('QA-AUD/00863')).toBeTruthy();
    // …and is DISTINCT from the normal recorded state.
    expect(within(dialog).queryByText(/Đã ghi nhận phiếu thu/)).toBeNull();
    // Toast copy follows the replay wording (info, not success).
    expect(toastMock).toHaveBeenCalledWith({
      kind: 'info',
      message: expect.stringContaining('QA-AUD/00863 đã được ghi nhận trước đó'),
    });
  });

  it('SIL-1445 R2-b/R2-d (QA #12878): cùng mã khác số tiền (20.000 ₫) — 409 nêu phiếu cũ + Đối chiếu với phiếu cũ + giữ nguyên mã, guidance hộp thoại nhất quán', { timeout: 15000 }, async () => {
    // Byte-for-byte the copy paymentReceiptConflictMessage produces for the
    // QA pair (old receipt 17.863 ₫ recorded 29/11/2026).
    const conflictMessage = 'Mã biên lai QA-AUD/00863 đã được ghi nhận trước đó với nội dung khác (khách hàng #7, số tiền 17.863 ₫, ngày 29/11/2026). Đối chiếu với phiếu cũ trước khi xử lý; cùng một khoản thu giữ nguyên mã đang có.';
    apiPostMock.mockRejectedValue(new Error(conflictMessage));

    renderPage('/debt/7?pay=1');
    const dialog = await screen.findByRole('dialog', { name: 'Ghi nhận thanh toán — Công ty Minh Hải' });
    // Guidance must agree with the server behavior: keep the code, never mint
    // a new one — the QA contradiction ("giữ nguyên mã" vs "dùng mã mới").
    expect(within(dialog).getByText(/Giữ nguyên mã và nội dung nếu bạn chỉ đang gửi lại cùng một phiếu thu/)).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/mã (biên lai )?mới/i);

    fireEvent.change(within(dialog).getByLabelText(/Số tiền nhận/), { target: { value: '20000' } });
    fireEvent.change(within(dialog).getByLabelText(/Mã biên lai/), { target: { value: 'QA-AUD/00863' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ghi nhận' }));

    const alert = await within(dialog).findByRole('alert');
    // Conflict state names the old receipt (mã, khách, số tiền, ngày)…
    expect(alert.textContent).toContain('QA-AUD/00863');
    expect(alert.textContent).toContain('khách hàng #7');
    expect(alert.textContent).toContain('17.863');
    expect(alert.textContent).toContain('29/11/2026');
    // …offers the compare action + keep-code guidance…
    expect(alert.textContent).toContain('Đối chiếu với phiếu cũ');
    expect(alert.textContent).toContain('giữ nguyên mã đang có');
    // …and never tells the accountant to mint a new code.
    expect(alert.textContent).not.toMatch(/mã (biên lai )?mới/i);
    expect(alert.textContent).not.toMatch(/dùng mã/i);
    // No re-record on conflict: exactly one POST, dialog stays editable.
    expect(apiPostMock).toHaveBeenCalledTimes(1);
  });

  // FIN 09 (SIL-1488) — Quỹ thu: with a fund chosen the receipt carries the
  // treasury triple (SIL-1477 shape) so the money lands on Sổ quỹ; the hint
  // names where the receipt posts before saving.
  it('FIN 09: chọn Quỹ thu — phiếu thu mang bộ treasury triple; hint nêu nơi tiền ghi', { timeout: 15000 }, async () => {
    apiGetMock.mockImplementation((url: string) =>
      (String(url).includes('expense-accounting')
        ? Promise.resolve({ accounts: [{ id: 3, name: 'Quỹ tiền mặt Công ty' }] })
        : Promise.resolve([])));
    apiPostMock.mockResolvedValueOnce({
      replayed: false,
      result: {
        id: 95,
        receiptId: 'QA-DEC01/001231',
        customerId: 7,
        receivedAmount: 1_231,
        allocations: [
          { tripId: 11, amount: 1_231, processingDueDate: '2026-07-25', issueTimestamp: '2026-07-20T08:00:00.000Z' },
        ],
        allocatedTotal: 1_231,
        unappliedAmount: 0,
        allocationMethod: 'OLDEST_DUE',
        createdAt: '2026-12-01T09:00:00.000Z',
      },
    });

    renderPage('/debt/7?pay=1');
    const dialog = await screen.findByRole('dialog', { name: 'Ghi nhận thanh toán — Công ty Minh Hải' });
    // Pre-save truth: the form names where the money posts (Sổ quỹ) and what
    // happens without a fund.
    expect(within(dialog).getByText(/Chọn quỹ thu để ghi tiền vào Sổ quỹ/)).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText(/Số tiền nhận/), { target: { value: '1231' } });
    fireEvent.change(within(dialog).getByLabelText(/Mã biên lai/), { target: { value: 'QA-DEC01/001231' } });
    // UuiSelectField's plain/combobox variants differ in role (house helper).
    const fundTrigger = [...document.querySelectorAll('button[aria-haspopup="listbox"], [role="combobox"]')]
      .find((node) => (node.textContent ?? '').toLowerCase().includes('quỹ thu'));
    if (!fundTrigger) throw new Error('Quỹ thu trigger not found');
    fireEvent.click(fundTrigger);
    fireEvent.click(await screen.findByRole('option', { name: 'Quỹ tiền mặt Công ty' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ghi nhận' }));

    await waitFor(() => expect(apiPostMock).toHaveBeenCalledTimes(1));
    const [path, body] = apiPostMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(path).toBe('/payments/receive');
    expect(body).toMatchObject({
      customerId: 7,
      receiptId: 'QA-DEC01/001231',
      amount: 1_231,
      treasuryAccountId: 3,
    });
    expect(String(body.valueDate)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // The receipt code is the physical transaction reference (unique per
    // receipt — the SIL-1477 fixed shape, never a per-day constant).
    expect(body.physicalReference).toBe('QA-DEC01/001231');
  });
});
