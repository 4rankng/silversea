// SIL-1425 (SS29-007) — Số phiếu rút gọn trên UI, giá trị đầy đủ giữ cho audit
// lookup (title + copy), tìm kiếm audit vẫn bằng số đầy đủ; export giữ số đầy đủ.
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import TreasuryPositionPage from './TreasuryPositionPage';
import { shortReference } from '../lib/business-reference';

vi.mock('../api/customerServiceFinanceClient', () => ({
  customerServiceFinanceClient: {
    getTreasuryPosition: vi.fn(),
    createTreasuryAccount: vi.fn(),
    updateTreasuryAccountFund: vi.fn(),
    getProfitability: vi.fn(),
  },
}));
vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ user: { role: 'ADMIN' } }),
}));

import { customerServiceFinanceClient } from '../api/customerServiceFinanceClient';

const getTreasuryPositionMock = vi.mocked(customerServiceFinanceClient.getTreasuryPosition);

const FULL_REF = 'TU-1-1792555472336';

const position = {
  asOf: '2026-11-29T08:00:00.000Z',
  currency: 'VND',
  coverage: 'COMPLETE',
  opsAdvance: { totalOutstanding: 0 },
  accounts: [{
    accountId: 1, code: 'ACC-1', name: 'VCB chính', type: 'BANK', fundCode: null, version: 1,
    currency: 'VND', bankName: null, bankAccountNumber: null, openingBalance: 0, totalIn: 0,
    totalOut: 0, bookBalance: 0, completeness: 'COMPLETE', cutoverAt: null,
  }],
  fundBreakdown: {
    sources: [], inDelta: 0, outDelta: 0, balanceDelta: 0,
  },
  ledger: [{
    id: 1,
    code: FULL_REF,
    valueDate: '2026-11-20',
    counterpartyName: 'Nguyễn Văn Dùng',
    description: 'Ứng phí cảng',
    accountName: 'VCB chính',
    direction: 'OUT',
    amount: 500_000,
  }],
};

describe('shortReference — Số phiếu rút gọn (prefix + tail)', () => {
  it('keeps short codes whole and shortens machine references recognisably', () => {
    expect(shortReference('PV-1')).toBe('PV-1');
    expect(shortReference(FULL_REF)).toBe('TU-1…2336');
    expect(shortReference('HU-THU-2b6a1c8e-77aa-4d5f-9c3d-0a1b2c3d4e5f')).toBe('HU-THU…4e5f');
    expect(shortReference('BIENNHAN1792555472336')).toBe('BIENNH…2336');
  });
});

describe('TreasuryPositionPage — cột Số phiếu ngắn, audit lookup bằng số đầy đủ', () => {
  beforeEach(() => getTreasuryPositionMock.mockReset().mockResolvedValue(position as never));

  it('renders the short reference while the tooltip and copy carry the full value', async () => {
    render(<TreasuryPositionPage />);
    const cell = await screen.findByTitle(FULL_REF);
    expect(cell.textContent).toContain('TU-1…2336');
    expect(cell.textContent).not.toContain(FULL_REF);
    const copy = screen.getByRole('button', { name: `Copy Số phiếu ${FULL_REF}` });
    expect(copy).toBeTruthy();
  });

  it('keeps the full number as the audit search key — the row still filters in', async () => {
    render(<TreasuryPositionPage />);
    await screen.findByTitle(FULL_REF);
    fireEvent.change(screen.getByLabelText('Tìm kiếm trong sổ quỹ'), { target: { value: FULL_REF } });
    await waitFor(() => expect(screen.getByTitle(FULL_REF)).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Tìm kiếm trong sổ quỹ'), { target: { value: 'khong-ton-tai-999' } });
    await waitFor(() => expect(screen.queryByTitle(FULL_REF)).toBeNull());
  });
});
