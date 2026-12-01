import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi, beforeEach } from 'vitest';

const apiPut = vi.hoisted(() => vi.fn());
const apiGet = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({
  api: { put: apiPut, get: apiGet },
}));

import { BaseSalaryEditModal } from './base-salary-edit-modal';

const DRIVER_UPDATED_AT = '2026-09-14T10:00:00.000Z';

function renderModal(overrides: Partial<Parameters<typeof BaseSalaryEditModal>[0]> = {}) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <BaseSalaryEditModal
        isOpen
        onClose={() => {}}
        driverId={39}
        driverName="Trần Văn Lái"
        currentBaseSalary={8_000_000}
        year={2026}
        month={9}
        {...overrides}
      />
    </QueryClientProvider>,
  );
}

async function renderReady(overrides: Partial<Parameters<typeof BaseSalaryEditModal>[0]> = {}) {
  renderModal(overrides);
  // Wait for the version token to load — Lưu stays disabled until then.
  await waitFor(() => expect(screen.getByRole('button', { name: /Lưu/ })).toBeEnabled());
}

describe('BaseSalaryEditModal', () => {
  beforeEach(() => {
    apiPut.mockClear();
    apiGet.mockClear();
    apiPut.mockResolvedValue({});
    apiGet.mockResolvedValue({ id: 39, updatedAt: DRIVER_UPDATED_AT, baseSalary: '8000000', salaryMode: 'PER_TRIP' });
  });

  it('opens with the driver pre-selected and the current amount seeded', () => {
    renderModal();
    expect(screen.getByText(/Trần Văn Lái/)).toBeTruthy();
    const input = screen.getByDisplayValue('8000000');
    expect(input).toBeTruthy();
  });

  // FB-103 (ticket 171026215600) — QA R21 không tìm thấy chỗ chọn chế độ lương:
  // select "Hình thức lương" sống ngay trong dialog này, seeded từ driver row.
  it('FB-103 — renders the salary-mode select seeded from the driver row', async () => {
    apiGet.mockResolvedValue({ id: 39, updatedAt: DRIVER_UPDATED_AT, baseSalary: '8000000', salaryMode: 'FLAT_MONTHLY' });
    await renderReady();
    const modeTrigger = screen.getByRole('button', { name: /Hình thức lương/ });
    expect(modeTrigger.textContent).toContain('Lương theo tháng (trốn vé)');
  });

  it('FB-103 — saves the chosen salary mode with the same row write', async () => {
    apiGet.mockResolvedValue({ id: 39, updatedAt: DRIVER_UPDATED_AT, baseSalary: '8000000', salaryMode: 'PER_TRIP' });
    const onClose = vi.fn();
    await renderReady({ onClose });
    fireEvent.click(screen.getByRole('button', { name: /Hình thức lương/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lương theo tháng (trốn vé)' }));
    fireEvent.click(screen.getByRole('button', { name: /Lưu/ }));

    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
    expect(apiPut).toHaveBeenCalledWith('/drivers/39', expect.objectContaining({ salaryMode: 'FLAT_MONTHLY' }), { expectedUpdatedAt: DRIVER_UPDATED_AT });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('renders an effective-date input defaulting to first of next month', () => {
    renderModal();
    const dateInput = screen.getByLabelText('Ngày hiệu lực') as HTMLInputElement;
    expect(dateInput).toBeTruthy();
    expect(dateInput.type).toBe('text');
    const expectedDate = new Date();
    const firstOfNext = new Date(expectedDate.getFullYear(), expectedDate.getMonth() + 1, 1);
    const expected = `${String(firstOfNext.getDate()).padStart(2, '0')}/${String(firstOfNext.getMonth() + 1).padStart(2, '0')}/${firstOfNext.getFullYear()}`;
    expect(dateInput.value).toBe(expected);
  });

  it('rejects empty and negative amounts — the Lưu button disables', async () => {
    await renderReady();
    const input = screen.getByDisplayValue('8000000');
    const save = screen.getByRole('button', { name: /Lưu/ });

    fireEvent.change(input, { target: { value: '-1000' } });
    expect(save).toBeDisabled();

    fireEvent.change(input, { target: { value: '' } });
    expect(save).toBeDisabled();

    fireEvent.change(input, { target: { value: '0' } });
    expect(save).toBeEnabled();
  });

  it('keeps Lưu disabled until the version token loads', async () => {
    apiGet.mockReturnValue(new Promise(() => {})); // fetch never settles
    renderModal();
    fireEvent.change(screen.getByDisplayValue('8000000'), { target: { value: '9500000' } });
    expect(screen.getByRole('button', { name: /Lưu/ })).toBeDisabled();
  });

  it('saves through the drivers catalog with the parsed amount and the loaded row token', async () => {
    const onClose = vi.fn();
    await renderReady({ onClose });
    fireEvent.change(screen.getByDisplayValue('8000000'), { target: { value: '9500000' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu/ }));

    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
    const expectedDate = new Date();
    // Local-field ISO build — toISOString on local midnight slips a day in +07.
    // Roll over via Date(y, m+1, 1) so December (m=11) wraps to next January
    // instead of producing an invalid month-13 string.
    const firstOfNextDate = new Date(expectedDate.getFullYear(), expectedDate.getMonth() + 1, 1);
    const firstOfNext = `${firstOfNextDate.getFullYear()}-${String(firstOfNextDate.getMonth() + 1).padStart(2, '0')}-01`;
    expect(apiPut).toHaveBeenCalledWith('/drivers/39', { baseSalary: 9_500_000, salaryEffectiveDate: firstOfNext, salaryMode: 'PER_TRIP' }, { expectedUpdatedAt: DRIVER_UPDATED_AT });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('on a version conflict, surfaces the API reason, refreshes the token, and keeps the amount', async () => {
    const onClose = vi.fn();
    apiPut.mockRejectedValueOnce({ status: 428, message: 'Dữ liệu đã được người khác cập nhật. Vui lòng tải lại trước khi lưu.' });
    apiGet.mockResolvedValue({ id: 39, updatedAt: '2026-09-14T11:30:00.000Z', baseSalary: '9000000' });
    await renderReady({ onClose });
    fireEvent.change(screen.getByDisplayValue('8000000'), { target: { value: '9500000' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu/ }));

    // Card 367 law: the backend's precise 4xx reason renders verbatim; the
    // recovery explanation is the fallback for refusals with no business reason.
    await waitFor(() => expect(screen.getByText('Dữ liệu đã được người khác cập nhật. Vui lòng tải lại trước khi lưu.')).toBeTruthy());
    // The typed amount survives for the retry.
    expect(screen.getByDisplayValue('9500000')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    // Retry with the refreshed token goes through.
    fireEvent.click(screen.getByRole('button', { name: /Lưu/ }));
    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(2));
    expect(apiPut).toHaveBeenLastCalledWith('/drivers/39', { baseSalary: 9_500_000, salaryEffectiveDate: expect.any(String), salaryMode: 'PER_TRIP' }, { expectedUpdatedAt: '2026-09-14T11:30:00.000Z' });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('a conflict with no business reason keeps the recovery explanation', async () => {
    const onClose = vi.fn();
    apiPut.mockRejectedValueOnce({ status: 428 });
    apiGet.mockResolvedValue({ id: 39, updatedAt: '2026-09-14T11:30:00.000Z', baseSalary: '9000000' });
    await renderReady({ onClose });
    fireEvent.change(screen.getByDisplayValue('8000000'), { target: { value: '9500000' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu/ }));

    await waitFor(() => expect(screen.getByText(/đã được cập nhật ở nơi khác/)).toBeTruthy());
    expect(onClose).not.toHaveBeenCalled();
  });

  it('surfaces other save errors without closing', async () => {
    const onClose = vi.fn();
    apiPut.mockRejectedValue(new Error('Lỗi hệ thống'));
    await renderReady({ onClose });
    fireEvent.change(screen.getByDisplayValue('8000000'), { target: { value: '9500000' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu/ }));

    await waitFor(() => expect(screen.getByText(/Lỗi hệ thống/)).toBeTruthy());
    expect(onClose).not.toHaveBeenCalled();
  });

  it('explains the locked-period policy', () => {
    renderModal();
    expect(screen.getByText(/Kỳ đã khóa hoặc đã xác nhận/)).toBeTruthy();
  });
});
