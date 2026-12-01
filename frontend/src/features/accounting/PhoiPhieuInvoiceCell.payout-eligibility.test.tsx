// The approval + payout-eligibility face of a confirmed khoản on the phơi-phiếu
// board's Số-HĐ line: trạng thái duyệt and whether the khoản rides the phiếu chi
// in one read — an approved slip is discoverable (payable, settled, or the named
// reason it is not) instead of silently missing from the phiếu.
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

const phoi = vi.hoisted(() => ({ correctPhoiPhieuRow: vi.fn(), updatePhoiPhieuRowAmounts: vi.fn() }));
vi.mock('../../api/phoiPhieuClient', () => ({ correctPhoiPhieuRow: phoi.correctPhoiPhieuRow, updatePhoiPhieuRowAmounts: phoi.updatePhoiPhieuRowAmounts }));

import { PhoiPhieuInvoiceCell, type PhoiPhieuChiHoEditRow } from './PhoiPhieuInvoiceCell';

type Payout = { included: boolean; reason: 'UNCONFIRMED' | 'SETTLED' | 'NO_PAYABLE' | 'NO_RECEIVABLE' | 'NOT_CHI_HO' | null };

const row = (overrides: Partial<PhoiPhieuChiHoEditRow> = {}): PhoiPhieuChiHoEditRow => ({
  entryId: 501, sourceId: 71, version: 2, sourceKind: 'OPS',
  feeName: 'Phí nâng cont', invoiceNumber: 'HD-2026-900', confirmed: true,
  ...overrides,
});

function renderCell(chiHoRow: PhoiPhieuChiHoEditRow, payout?: Payout | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><PhoiPhieuInvoiceCell tripId={10} chiHoRow={chiHoRow} ariaLabel="Số HĐ — Phí nâng cont" payout={payout} /></QueryClientProvider>);
}

describe('PhoiPhieuInvoiceCell — approval + payout eligibility face', () => {
  it('an unconfirmed line keeps the Chưa xác nhận flag and wears no approval face', () => {
    renderCell(row({ confirmed: false }), { included: false, reason: 'UNCONFIRMED' });
    expect(screen.getByText('Chưa xác nhận')).toBeTruthy();
    expect(screen.queryByText(/Đã đối chiếu/)).toBeNull();
  });

  it('a confirmed payable khoản reads "Lập được phiếu chi" with the payable rule in its title', () => {
    renderCell(row(), { included: true, reason: null });
    expect(screen.queryByText('Chưa xác nhận')).toBeNull();
    expect(screen.getByText('Đã đối chiếu · Lập được phiếu chi')).toBeTruthy();
    expect(screen.getByTitle('Khoản đã đối chiếu, còn phải trả — lập được phiếu chi')).toBeTruthy();
  });

  it('a settled khoản names itself ("Đã trả đủ") instead of disappearing from the read', () => {
    renderCell(row(), { included: false, reason: 'SETTLED' });
    expect(screen.getByText('Đã đối chiếu · Đã trả đủ')).toBeTruthy();
    expect(screen.getByTitle('Khoản đã trả đủ qua phiếu — không còn phải trả')).toBeTruthy();
  });

  it('a non-chi-hộ khoản (lái xe khai) and a no-payable khoản state their reason', () => {
    renderCell(row(), { included: false, reason: 'NOT_CHI_HO' });
    expect(screen.getByText('Đã đối chiếu · Không phải chi hộ')).toBeTruthy();

    renderCell(row({ entryId: 502 }), { included: false, reason: 'NO_PAYABLE' });
    expect(screen.getByText('Đã đối chiếu · Không có phải trả')).toBeTruthy();
  });

  it('a confirmed khoản without disposition data still reads its approval state', () => {
    renderCell(row());
    expect(screen.getByText('Đã đối chiếu')).toBeTruthy();
  });
});
