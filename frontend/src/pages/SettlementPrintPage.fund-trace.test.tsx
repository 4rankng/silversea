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
    refundAmount: '0' as string,
    linkedRequests: [] as Array<{ amount: string; allocatedAmount?: string; reason: string | null; createdAt: string }>,
    linkedExpenses: [] as Array<Record<string, unknown>>,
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
      forwarderName: 'QA UI qaops 1128', totalExpenseAmount: '0', refundAmount: state.refundAmount,
      checkedBy: null, checkedAt: null, checkerName: null,
      approvedBy: 7, approvedAt: '2026-11-29T14:47:24.000Z', approverName: 'Phạm Thị Hòa',
      note: null, createdAt: '2026-11-29T14:45:00.000Z',
      linkedRequests: state.linkedRequests, linkedExpenses: state.linkedExpenses, trace: state.trace,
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
  state.refundAmount = '0';
  state.linkedRequests = [];
  state.linkedExpenses = [];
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

// ─── SIL-1450 (id 1923) — QA UI qaops 1128: phiếu PT-2611-0034 hình chi bù
// (cân đối số dư, refund âm −43.648 ₫), ĐÃ HOÀN TÁC. Build 7f3c8512 hiển thị
// đảo chiều ('Còn dư chưa hoàn 43.648 đ' + 'Công ty yêu cầu hoàn trả tạm ứng')
// và không có diễn giải/dấu vết — pin đúng nghĩa: CÔNG TY CÒN NỢ NHÂN VIÊN
// 43.648 ₫ (Ch.6 §6.4), tiền thật qua Phiếu chi, trail tại mục lịch sử. ───
const qaTrace: SettlementTrace = {
  events: [
    {
      actionKind: 'ADVANCE_SETTLEMENT_REVERSAL',
      actorName: 'Phạm Thị Hòa',
      actorId: 7,
      reason: 'Sai chiều tiền',
      at: '2026-11-29T14:55:00.000Z',
      ledgerEntryId: 77,
      reversalAmount: '-43648',
    },
  ],
  ledgerEntries: [
    { id: 70, txnType: 'OPS_SETTLEMENT', debit: '0', credit: '43648', note: 'Thanh toán và quyết toán tạm ứng', timestamp: '2026-11-29T14:45:00.000Z' },
    { id: 77, txnType: 'ADJUSTMENT', debit: '0', credit: '-43648', note: 'Hoàn tác phiếu hoàn ứng PT-2611-0034: Sai chiều tiền', timestamp: '2026-11-29T14:55:00.000Z' },
  ],
};

describe('SIL-1450 — phiếu hoàn ứng hoàn tác hình chi bù: nghĩa số dư + đối ứng net 0', () => {
  beforeEach(() => {
    state.status = 'REVERSED';
    state.refundAmount = '-43648';
    state.trace = qaTrace;
  });

  it('diễn giải nghĩa số tiền: công ty còn nợ nhân viên 43.648 ₫, tiền thật qua Phiếu chi, link trail', () => {
    const { container } = page();
    const meaning = container.querySelector('[data-field-id="settlement-money-meaning"]');
    expect(meaning).not.toBeNull();
    expect(meaning).toHaveTextContent('công ty còn nợ nhân viên');
    expect(meaning).toHaveTextContent('43.648 ₫');
    expect(meaning).toHaveTextContent('Phiếu chi');
    expect(meaning).toHaveTextContent('không phải là mất tiền');
    const link = meaning?.querySelector('a[href="#settlement-trace"]');
    expect(link).not.toBeNull();
    expect(link).toHaveTextContent('Lịch sử quyết toán / đảo phiếu');
  });

  it('bút toán ghi/đảo hiển thị hướng đối ứng đúng (dòng đảo credit âm → Nợ) và tổng đối ứng net 0', () => {
    const { container } = page();
    const posted = container.querySelector('[data-trace-ledger="OPS_SETTLEMENT"]');
    expect(posted).toHaveTextContent('Có 43.648 ₫');
    const counter = container.querySelector('[data-trace-ledger="ADJUSTMENT"]');
    expect(counter).toHaveTextContent('Nợ 43.648 ₫');
    expect(counter).not.toHaveTextContent('Có -43.648 ₫');
    const net = container.querySelector('[data-trace-net]');
    expect(net).not.toBeNull();
    expect(net).toHaveTextContent('Bút toán đối ứng trên sổ tạm ứng');
    expect(net).toHaveTextContent('Nợ 43.648 ₫');
    expect(net).toHaveTextContent('Có 43.648 ₫');
    expect(net).toHaveTextContent('0 ₫');
    expect(net).toHaveTextContent('đối ứng');
    expect(net).toHaveTextContent('không phát sinh tiền quỹ');
  });

  it('negative: không claim "đã ghi quỹ", không copy đảo chiều "Công ty yêu cầu hoàn trả tạm ứng" trên hình chi bù', () => {
    page();
    expect(screen.queryByText(/đã ghi quỹ/)).toBeNull();
    expect(screen.queryByText(/Công ty yêu cầu hoàn trả tạm ứng/)).toBeNull();
    expect(screen.queryByText(/Còn dư chưa hoàn/)).toBeNull();
    // copy không bao giờ được suy tiền thất lạc từ dòng quỹ vắng (pin d):
    // mọi chỗ nhắc 'mất tiền' đều phải kèm PHỦ ĐỊNH 'không phải là'.
    expect(screen.queryByText(/tiền bị mất|thất lạc|thiếu hụt tiền mặt/)).toBeNull();
  });

  it("nhãn 'Còn dư chưa hoàn' được diễn giải đúng hướng: nhân viên đang giữ tiền ứng, hoàn trả qua Phiếu thu", () => {
    state.status = 'RECORDED';
    state.refundAmount = '0';
    state.trace = null;
    state.linkedRequests = [{ amount: '700000', allocatedAmount: '700000', reason: 'Tạm ứng chuyến QA', createdAt: '2026-11-01T00:00:00.000Z' }];
    state.linkedExpenses = [{
      id: 5, tripId: 10, expenseType: 'OTHER', buyAmount: '630000',
      departureDate: '2026-11-20', customerName: 'Khách QA',
      containerNumber: 'CSQU3054383', invoiceNumber: 'INV-1', note: null, tripCode: 'QA-TRIP-10',
    }];
    const { container } = page();
    expect(container.querySelector('.settlement-detail__summary-card--balance')).toHaveTextContent('Còn dư chưa hoàn');
    const meaning = container.querySelector('[data-field-id="settlement-money-meaning"]');
    expect(meaning).not.toBeNull();
    expect(meaning).toHaveTextContent('tiền tạm ứng nhân viên đang giữ');
    expect(meaning).toHaveTextContent('Phiếu thu');
    expect(meaning).toHaveTextContent('không phải là mất tiền');
  });
});
