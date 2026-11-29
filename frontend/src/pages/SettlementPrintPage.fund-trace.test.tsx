/**
 * Phiếu hoàn ứng — cấn trừ, không phát sinh tiền quỹ (SIL-1450).
 *
 * Phiếu phải nêu rõ không tạo dòng thu/chi quỹ (thiếu dòng Sổ quỹ không phải
 * mất tiền) và cho truy lịch sử quyết toán / đảo phiếu: sự kiện hoàn tác có
 * lý do + người thực hiện, kèm bút toán sổ tạm ứng đối ứng.
 */
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SettlementPrintPage from './SettlementPrintPage';
import type { SettlementTrace } from '@tingting/shared';

const { state, getBlob } = vi.hoisted(() => ({
  state: {
    role: 'ACCOUNTANT',
    status: 'RECORDED' as string,
    trace: null as SettlementTrace | null,
  },
  getBlob: vi.fn(),
}));
vi.mock('../lib/api', () => ({ api: { getBlob } }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { userId: 7, role: state.role } }) }));
vi.mock('../hooks/animations', () => ({ usePageAnimations: () => ({ rootRef: { current: null } }) }));
vi.mock('../hooks/useBackShortcut', () => ({ useBackShortcut: vi.fn() }));
vi.mock('../hooks/useForwarderQueries', () => {
  const detail = () => ({
    data: {
      id: 43, version: 3, code: 'PT-2611-0034', status: state.status, forwarderId: 3,
      forwarderName: 'QA UI qaops 1128', totalExpenseAmount: '0', refundAmount: '0',
      checkedBy: null, checkedAt: null, checkerName: null,
      approvedBy: 7, approvedAt: '2026-11-29T14:47:24.000Z', approverName: 'Phạm Thị Hòa',
      note: null, createdAt: '2026-11-29T14:45:00.000Z',
      linkedRequests: [], linkedExpenses: [], trace: state.trace,
    },
    isLoading: false,
    error: null,
  });
  return {
    useForwarderSettlementDetail: detail, useAdminSettlementDetail: detail,
    useUpdateAdvanceSettlement: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }),
    useUpdateSettlementExpense: () => ({}),
    useReverseAdvanceSettlement: () => ({ mutateAsync: vi.fn(), isPending: false, error: null }),
  };
});

function page() {
  return render(<MemoryRouter initialEntries={['/settlements/43']}>
    <Routes><Route path="/settlements/:id" element={<SettlementPrintPage />} /></Routes>
  </MemoryRouter>);
}

beforeEach(() => {
  state.role = 'ACCOUNTANT';
  state.status = 'RECORDED';
  state.trace = null;
});

describe('phiếu hoàn ứng cấn trừ — không phát sinh tiền quỹ', () => {
  it('nêu rõ không tạo dòng quỹ, thiếu dòng Sổ quỹ không phải mất tiền', () => {
    const { container } = page();
    const statement = container.querySelector('[data-field-id="settlement-fund-statement"]');
    expect(statement).not.toBeNull();
    expect(statement).toHaveTextContent('Không phát sinh tiền quỹ');
    expect(statement).toHaveTextContent('cấn trừ tạm ứng');
    expect(statement).toHaveTextContent('thiếu dòng sổ quỹ tại đây không phải là mất tiền');
    expect(statement).toHaveTextContent('Phiếu thu / Phiếu chi riêng');
    expect(statement).toHaveTextContent('Sổ quỹ / Ngân hàng');
  });

  it('không có lịch sử thì không dựng mục lịch sử rỗng', () => {
    const { container } = page();
    expect(container.querySelector('[data-field-id="settlement-trace"]')).toBeNull();
  });
});

describe('lịch sử quyết toán / đảo phiếu', () => {
  it('hiện sự kiện hoàn tác (lý do, người thực hiện) kèm bút toán đối ứng', () => {
    state.status = 'REVERSED';
    state.trace = {
      events: [
        {
          actionKind: 'ADVANCE_SETTLEMENT_REVERSAL',
          actorName: 'Phạm Thị Hòa',
          actorId: 7,
          reason: 'Sai chiều tiền',
          at: '2026-11-29T14:55:00.000Z',
          ledgerEntryId: 77,
          reversalAmount: '43648',
        },
      ],
      ledgerEntries: [
        { id: 70, txnType: 'OPS_SETTLEMENT', debit: '43648', credit: '0', note: 'Thanh toán và quyết toán tạm ứng', timestamp: '2026-11-29T14:50:00.000Z' },
        { id: 77, txnType: 'ADJUSTMENT', debit: '0', credit: '43648', note: 'Hoàn tác phiếu hoàn ứng PT-2611-0034: Sai chiều tiền', timestamp: '2026-11-29T14:55:00.000Z' },
      ],
    };
    const { container } = page();
    const section = container.querySelector('[data-field-id="settlement-trace"]');
    expect(section).not.toBeNull();

    const reversal = container.querySelector('[data-trace-kind="ADVANCE_SETTLEMENT_REVERSAL"]');
    expect(reversal).toHaveTextContent('Hoàn tác phiếu');
    expect(reversal).toHaveTextContent('Sai chiều tiền');
    expect(reversal).toHaveTextContent('Phạm Thị Hòa');
    expect(reversal).toHaveTextContent('43.648 ₫');

    const posted = container.querySelector('[data-trace-ledger="OPS_SETTLEMENT"]');
    expect(posted).toHaveTextContent('Ghi quyết toán tạm ứng');
    expect(posted).toHaveTextContent('Thanh toán và quyết toán tạm ứng');

    const counter = container.querySelector('[data-trace-ledger="ADJUSTMENT"]');
    expect(counter).toHaveTextContent('Bút toán đảo / điều chỉnh');
    expect(counter).toHaveTextContent('Hoàn tác phiếu hoàn ứng PT-2611-0034: Sai chiều tiền');
    expect(counter).toHaveTextContent('Có 43.648 ₫');
  });
});
