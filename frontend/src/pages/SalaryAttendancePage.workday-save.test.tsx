/**
 * Chấm công — lưu ngày công phải trung thực.
 *
 * Click chuyển ngày sang "Nghỉ riêng" phải thu lý do (luật bắt buộc), lưu
 * kèm lý do, và chỉ báo "Đã lưu" khi máy chủ chấp nhận; bị từ chối (kể cả
 * từ chối mềm HTTP 200) phải thông báo lỗi, không được bịa "Đã lưu".
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  updateCalls: [] as Array<Array<{ date: string; status: string | null; note: string | null }>>,
  updateResponse: {
    results: [{ date: '2026-11-25', action: 'upserted' }],
    salary: null,
  } as { results: Array<{ date: string; action: string; reason?: string }>; salary: unknown },
  toasts: [] as Array<{ kind: string; message: string }>,
}));

vi.mock('../hooks/useSalaryQueries', () => ({
  useSalaryList: () => ({
    data: { year: 2026, month: 11, items: [{ id: 1, name: 'QA R12 Pair Driver', code: 'X-1', baseSalary: null, status: 'ACTIVE', salary: null, salaryMode: 'PER_TRIP' }] },
    isLoading: false,
  }),
  useDriverSalary: () => ({ data: null, isLoading: true }),
  useDriverWorkDays: () => ({
    data: { period: { start: '2026-11-01', end: '2026-11-30', label: 'Tháng 11/2026' }, workDays: [] },
    isLoading: false,
  }),
  useUpdateWorkDays: () => ({
    mutateAsync: async (items: Array<{ date: string; status: string | null; note: string | null }>) => {
      h.updateCalls.push(items);
      return h.updateResponse;
    },
    isPending: false,
  }),
  useConfirmSalary: () => ({ mutate: vi.fn(), isPending: false }),
  useUnconfirmSalary: () => ({ mutate: vi.fn(), isPending: false }),
  useSalaryPeriodOverview: () => ({ data: undefined, isLoading: false }),
  useCloseSalaryPeriod: () => ({ mutate: vi.fn(), isPending: false }),
  useReopenSalaryPeriod: () => ({ mutate: vi.fn(), isPending: false }),
  useIssueSalaryPeriod: () => ({ mutate: vi.fn(), isPending: false }),
  usePostSalaryPeriod: () => ({ mutate: vi.fn(), isPending: false }),
  useRequestPostCloseAdjustment: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { role: 'ACCOUNTANT' } }) }));
vi.mock('../hooks/useMonth', () => ({
  useMonth: () => ({ month: 11, year: 2026, goPrev: vi.fn(), goNext: vi.fn() }),
}));
vi.mock('../hooks/animations', () => ({ usePageAnimations: () => ({ rootRef: { current: null } }) }));
vi.mock('../hooks/useBackShortcut', () => ({ useBackShortcut: () => {} }));
vi.mock('../hooks/useCatalogQueries', () => ({ useSalaryPeriod: () => ({ data: undefined }) }));
vi.mock('../components/shared/Toast', () => ({
  useToast: () => ({ toast: (o: { kind: string; message: string }) => h.toasts.push(o) }),
}));
vi.mock('../hooks/useFinancialQueries', () => ({
  usePostDriverPayout: () => ({ mutate: vi.fn(), isPending: false, error: null }),
}));
vi.mock('../api/expenseAccountingClient', () => ({
  expenseAccountingClient: { catalog: vi.fn().mockResolvedValue({ accounts: [] }) },
}));

import SalaryAttendancePage from './SalaryAttendancePage';

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SalaryAttendancePage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  h.updateCalls.length = 0;
  h.toasts.length = 0;
  h.updateResponse = { results: [{ date: '2026-11-25', action: 'upserted' }], salary: null };
});

describe('SIL-1449 — click ngày Chờ việc sang Nghỉ riêng', () => {
  it('mở hộp lý do trước khi lưu, chưa gọi API, chưa báo "Đã lưu"', async () => {
    renderPage();
    const cell = await screen.findByRole('button', { name: '25/11/2026 — Chờ việc' });
    fireEvent.click(cell);
    const dialog = await screen.findByRole('dialog', { name: 'Nghỉ riêng — 25/11/2026' });
    expect(dialog.querySelector('.modal__title')?.textContent).toBe('Nghỉ riêng — 25/11/2026');
    expect(h.updateCalls).toHaveLength(0);
    expect(h.toasts.filter(t => t.message.startsWith('Đã lưu'))).toHaveLength(0);
  });

  it('thiếu lý do thì báo lỗi, không lưu', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '25/11/2026 — Chờ việc' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu ngày công' }));
    // Modal entrance sets inline opacity:0 on .modal then fades 0→1 (180ms,
    // rAF-driven). jest-dom's toBeVisible walks ancestors, so an assertion
    // racing the first frame reads opacity:'0' → flaky "not visible".
    // Wait for the entrance to settle; the error must still be VISIBLE.
    const errorEl = await screen.findByText('Nhập lý do nghỉ riêng.');
    await waitFor(() => expect(errorEl).toBeVisible());
    expect(h.updateCalls).toHaveLength(0);
  });

  it('có lý do thì lưu đúng payload kèm ghi chú và báo "Đã lưu: Nghỉ riêng"', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '25/11/2026 — Chờ việc' }));
    fireEvent.change(screen.getByLabelText(/Lý do nghỉ riêng/), { target: { value: 'Việc gia đình' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu ngày công' }));
    await waitFor(() => expect(h.updateCalls).toHaveLength(1));
    expect(h.updateCalls[0]).toEqual([
      { date: '2026-11-25', status: 'PERSONAL_LEAVE', note: 'Việc gia đình' },
    ]);
    await waitFor(() =>
      expect(h.toasts).toContainEqual({ kind: 'success', message: 'Đã lưu: Nghỉ riêng' }),
    );
  });

  it('máy chủ từ chối mềm (HTTP 200 + rejected) thì báo lỗi, không bịa "Đã lưu"', async () => {
    h.updateResponse = {
      results: [{ date: '2026-11-25', action: 'rejected', reason: 'PERSONAL_LEAVE requires note' }],
      salary: null,
    };
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '25/11/2026 — Chờ việc' }));
    fireEvent.change(screen.getByLabelText(/Lý do nghỉ riêng/), { target: { value: 'Việc gia đình' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu ngày công' }));
    await waitFor(() => expect(h.updateCalls).toHaveLength(1));
    await waitFor(() =>
      expect(h.toasts).toContainEqual({
        kind: 'error',
        message: 'Không lưu được: ngày nghỉ riêng cần có lý do.',
      }),
    );
    expect(h.toasts.filter(t => t.message.startsWith('Đã lưu'))).toHaveLength(0);
  });
});
