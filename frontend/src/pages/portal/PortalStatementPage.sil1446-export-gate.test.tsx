import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiLib from '../../lib/api';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), getBlob: vi.fn() },
}));

vi.mock('../../lib/api', async (importOriginal) => {
  const original = await importOriginal<typeof ApiLib>();
  return { ...original, api: apiMock };
});

vi.mock('./CustomerPortalScope', () => ({
  useCustomerPortalScope: () => ({ selectedCustomerId: null, ready: true }),
  withCustomerScope: (path: string) => path,
}));

import PortalStatementPage from './PortalStatementPage';

// SIL-1446 (id 1919) — the QA repro: Từ 30/11/2026, Đến 01/11/2026 (inverted —
// the Đến draft is refused and never emits) while XLSX/PDF stayed downloadable
// and silently exported the PREVIOUS applied period. Exports must block while
// the visible draft is invalid, say so with recovery, and state the exact
// range they follow; a valid single-day period exports that day's data.
const statement = {
  customer: { id: 1, name: 'QA Silversea UI 1128' },
  totalOutstanding: 0,
  ledgerRows: [],
  unpaidTrips: [],
};

function typeRange(from: string | null, to: string | null) {
  if (from != null) fireEvent.change(screen.getByLabelText('Từ ngày'), { target: { value: from } });
  if (to != null) fireEvent.change(screen.getByLabelText('Đến ngày'), { target: { value: to } });
}

describe('PortalStatementPage SIL-1446 export gate', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.get.mockResolvedValue(statement);
    apiMock.getBlob.mockReset();
    apiMock.getBlob.mockResolvedValue(new Blob(['x']));
  });

  it('blocks exports while the visible draft is inverted, with recovery + applied range', async () => {
    render(<PortalStatementPage />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'XLSX' })).toBeEnabled());

    typeRange('30/11/2026', '01/11/2026');

    expect(screen.getByRole('button', { name: 'XLSX' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'PDF' })).toBeDisabled();
    const notice = screen.getByText(/bản xuất bị chặn để tránh xuất nhầm phạm vi/);
    expect(notice.textContent).toContain('Toàn bộ lịch sử');
    expect(apiMock.getBlob).not.toHaveBeenCalled();
  });

  it('re-enables exports once the draft is valid again', async () => {
    render(<PortalStatementPage />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'XLSX' })).toBeEnabled());

    typeRange('30/11/2026', '01/11/2026');
    expect(screen.getByRole('button', { name: 'XLSX' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Đến ngày'), { target: { value: '05/12/2026' } });
    expect(screen.getByRole('button', { name: 'XLSX' })).toBeEnabled();
  });

  it('exports the applied 29–29/11 period and states it next to the buttons', async () => {
    render(<PortalStatementPage />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'XLSX' })).toBeEnabled());

    typeRange('29/11/2026', '29/11/2026');
    fireEvent.click(screen.getByRole('button', { name: 'Áp dụng kỳ' }));
    await screen.findAllByText(/Kỳ đã áp dụng: Từ 29\/11\/2026 đến 29\/11\/2026/);
    expect(apiMock.get).toHaveBeenLastCalledWith('/portal/statement?dateFrom=2026-11-29&dateTo=2026-11-29');

    fireEvent.click(screen.getByRole('button', { name: 'XLSX' }));
    await waitFor(() => expect(apiMock.getBlob).toHaveBeenCalledWith('/portal/statement/export?dateFrom=2026-11-29&dateTo=2026-11-29&format=xlsx'));
  });
});
