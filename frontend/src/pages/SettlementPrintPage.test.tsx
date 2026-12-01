import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SettlementPrintPage from './SettlementPrintPage';
import type { LinkedExpense } from '../api/forwarderClient';

const { state, getBlob, recordSettlement } = vi.hoisted(() => ({ state: { role: 'ACCOUNTANT', status: 'RECORDED', checkedBy: null as number | null, checkedAt: null as string | null, checkerName: null as string | null, approvedAt: '2026-10-16T02:00:00.000Z' as string | null, approverName: 'Người Lập Test' as string | null, refundAmount: '0' as string, totalExpenseAmount: '0' as string, linkedExpenses: [] as LinkedExpense[], linkedRequests: [] as Array<{ id: number; amount: string; allocatedAmount?: string; reason: string; status: string; createdAt: string }> }, getBlob: vi.fn(), recordSettlement: vi.fn() }));
vi.mock('../lib/api', () => ({ api: { getBlob } }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { userId: 7, role: state.role } }) }));
vi.mock('../hooks/animations', () => ({ usePageAnimations: () => ({ rootRef: { current: null } }) }));
vi.mock('../hooks/useBackShortcut', () => ({ useBackShortcut: vi.fn() }));
vi.mock('../hooks/useForwarderQueries', () => {
  const detail = () => ({ data: {
    id: 11, version: 1, code: 'HU-11', status: state.status, forwarderId: 7,
    forwarderName: 'OPS Test', totalExpenseAmount: state.totalExpenseAmount, refundAmount: state.refundAmount,
    checkedBy: state.checkedBy, checkedAt: state.checkedAt, checkerName: state.checkerName,
    approvedBy: 7, approvedAt: state.approvedAt, approverName: state.approverName, note: null, createdAt: '2026-09-17T00:00:00.000Z',
    linkedRequests: state.linkedRequests, linkedExpenses: state.linkedExpenses,
  }, isLoading: false, error: null });
  return {
    useForwarderSettlementDetail: detail, useAdminSettlementDetail: detail,
    useUpdateAdvanceSettlement: () => ({ mutateAsync: recordSettlement, isPending: false, error: null }), useUpdateSettlementExpense: () => ({}),
    useReverseAdvanceSettlement: () => ({}),
  };
});

function page() {
  return render(<MemoryRouter initialEntries={['/settlements/11']}>
    <Routes><Route path="/settlements/:id" element={<SettlementPrintPage />} /></Routes>
  </MemoryRouter>);
}

describe('settlement read-only exports', () => {
  beforeEach(() => {
    getBlob.mockReset();
    recordSettlement.mockReset();
    state.role = 'ACCOUNTANT';
    state.status = 'RECORDED';
    state.checkedBy = null;
    state.checkedAt = null;
    state.checkerName = null;
    state.refundAmount = '0';
    state.linkedRequests = [];
    state.linkedExpenses = [];
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:export'), revokeObjectURL: vi.fn() }));
  });

  it('shows only the allocated slice of an advance on this settlement', () => {
    state.linkedRequests = [{
      id: 10, amount: '1000000', allocatedAmount: '1000', reason: 'Tạm ứng một triệu',
      status: 'RECORDED', createdAt: '2026-09-17T00:00:00.000Z',
    }];
    const { container } = page();
    expect(screen.getByRole('heading', { name: 'Tạm ứng đã sử dụng' })).toBeVisible();
    expect(container.querySelector('.settlement-detail__advance-amount')).toHaveTextContent('1.000');
    expect(container.querySelector('.settlement-detail__advance-amount')).not.toHaveTextContent('1.000.000');
    expect(screen.queryByText(/1\.000\.000/)).not.toBeInTheDocument();
  });


  it.each(['zero', 'positive', 'negative'] as const)('keeps the %s settlement balance tone and existing magnitude label', (balanceState) => {
    if (balanceState === 'positive') {
      state.linkedRequests = [{
        id: 10, amount: '1000000', allocatedAmount: '1000', reason: 'Tạm ứng một triệu',
        status: 'RECORDED', createdAt: '2026-09-17T00:00:00.000Z',
      }];
    }
    if (balanceState === 'negative') {
      state.linkedExpenses = [{
        id: 5, tripId: 10, expenseType: 'OTHER', buyAmount: '1000',
        departureDate: '2026-09-17', customerName: 'Khách hàng tên dài để kiểm tra hiển thị',
        containerNumber: 'CSQU3054383', invoiceNumber: 'INV-LONG-1234', note: null, tripCode: 'QA-TRIP-10',
      }];
    }
    const { container } = page();
    const owner = container.querySelector('.settlement-detail__summary-card--balance');
    const value = owner?.querySelector('.settlement-detail__summary-value');
    expect(owner).toHaveTextContent(balanceState === 'zero' ? 'Chênh lệch sau quyết toán' : balanceState === 'positive' ? 'Còn dư chưa hoàn' : 'Thiếu phải bổ sung');
    expect(value).toHaveTextContent(balanceState === 'zero' ? '0 ₫' : '1.000 ₫');
    expect(value?.classList.contains('settlement-detail__summary-value--positive')).toBe(balanceState === 'positive');
    expect(value?.classList.contains('settlement-detail__summary-value--negative')).toBe(balanceState === 'negative');
    expect(getBlob).not.toHaveBeenCalled();
  });

  /** Card 2026-10-05_1544 (spec 5.10) — the settlement instruction in words, so
   *  nobody has to infer who owes whom from a signed amount. Reuses the page's
   *  existing note block, so the visible chrome is unchanged. */
  it.each([
    ['zero', null],
    ['positive', 'Công ty yêu cầu hoàn trả tạm ứng'],
    ['negative', 'Công ty thanh toán hoàn ứng'],
  ] as const)('states the %s settlement instruction out loud', (balanceState, expected) => {
    if (balanceState === 'positive') {
      state.linkedRequests = [{
        id: 10, amount: '1000000', allocatedAmount: '1000', reason: 'Tạm ứng một triệu',
        status: 'RECORDED', createdAt: '2026-09-17T00:00:00.000Z',
      }];
    }
    if (balanceState === 'negative') {
      state.linkedExpenses = [{
        id: 5, tripId: 10, expenseType: 'OTHER', buyAmount: '1000',
        departureDate: '2026-09-17', customerName: 'Khách hàng',
        containerNumber: 'CSQU3054383', invoiceNumber: 'INV-1', note: null, tripCode: 'QA-TRIP-10',
      }];
    }
    const { container } = page();
    const notice = container.querySelector('.settlement-detail__note[role="status"]');
    if (expected === null) {
      expect(notice).toBeNull();
    } else {
      expect(notice).toHaveTextContent('Quyết toán tạm ứng:');
      expect(notice).toHaveTextContent(expected);
    }
  });

  /** SIL-1420 — phiếu cân đối số dư (balance-only): the voucher must read the
   *  SAME direction as the report (QA 12638: 'Hướng thu/chi ngược báo cáo')
   *  and show where the money comes from (QA F31: 'Sửa cách hiển thị chiều
   *  tiền và nguồn cấu thành số tiền trên phiếu'). */
  it.each([
    ['-24329', 'Công ty chi bù (cấn trừ)', '24.329 ₫', 'Công ty thanh toán hoàn ứng', 'Công ty trả — Nhân viên nhận'],
    ['25671', 'Hoàn lại (cấn trừ)', '25.671 ₫', 'Công ty yêu cầu hoàn trả tạm ứng', 'Nhân viên trả — Công ty nhận'],
  ] as const)(
    'phiếu refund %s: đúng chiều tiền, nguồn cấu thành số tiền rõ, số dư về 0',
    (refundAmount, cardLabel, cardAmount, notice, direction) => {
      state.refundAmount = refundAmount;
      const { container } = page();

      // FIN 06 (SIL-1486) — hành động lập phiếu tiền thật phải discoverable
      // ngay trên phiếu (không chỉ nói 'lập Phiếu thu / Phiếu chi riêng').
      expect(
        Array.from(container.querySelectorAll('button')).some((b) =>
          b.textContent?.includes(refundAmount.startsWith('-') ? 'Lập phiếu chi' : 'Lập phiếu thu'),
        ),
      ).toBe(true);

      // Nguồn cấu thành số tiền nằm ở thẻ thành phần của chính nó.
      const refundCard = container.querySelector('.settlement-detail__summary-card--refund');
      expect(refundCard).toHaveTextContent(cardLabel);
      expect(refundCard).toHaveTextContent(cardAmount);

      // Sau quyết toán hết chênh lệch — không còn nhãn tồn kiểu 'Còn dư chưa
      // hoàn'/'Thiếu phải bổ sung' mang số tiền lẽ ra đã tất toán.
      const balanceCard = container.querySelector('.settlement-detail__summary-card--balance');
      expect(balanceCard).toHaveTextContent('Chênh lệch sau quyết toán');
      expect(balanceCard).toHaveTextContent('0 ₫');
      expect(screen.queryByText('Còn dư chưa hoàn')).toBeNull();
      expect(screen.queryByText('Thiếu phải bổ sung')).toBeNull();

      // 'ai nợ ai': dòng đóng và dòng chiều tiền cùng một hướng với báo cáo.
      expect(screen.getByText('Quyết toán tạm ứng:').parentElement).toHaveTextContent(notice);
      expect(screen.getByText('Chiều tiền:').parentElement).toHaveTextContent(direction);
    },
  );

  it('keeps expense labels and complete values available when rows reflow on mobile', () => {
    state.linkedExpenses = [{
      id: 5, tripId: 10, expenseType: 'OTHER', buyAmount: '1000',
      departureDate: '2026-09-17', customerName: 'Khách hàng tên dài để kiểm tra hiển thị',
      containerNumber: 'CSQU3054383', invoiceNumber: 'INV-LONG-1234', note: null, tripCode: 'QA-TRIP-10',
    }];
    const { container } = page();
    const cells = container.querySelectorAll('.settlement-expense-grid__row [data-label]');
    expect([...cells].map(cell => cell.getAttribute('data-label')))
      .toEqual(['Ngày', 'Nội dung', 'Khách hàng', 'Số cont', 'Thành tiền', 'Hóa đơn']);
    expect(cells[2]).toHaveTextContent('Khách hàng tên dài để kiểm tra hiển thị');
    expect(cells[4]).toHaveTextContent('1.000');
    expect(cells[5]).toHaveTextContent('INV-LONG-1234');
  });

  // SIL-1484 — cột "Nội dung" chỉ hiện tên phí Việt: FEE_CLEANING /
  // FEE_EXTENSION phải ra 'Phí vệ sinh' / 'Phí gia hạn', không bao giờ lọt mã
  // phí nội bộ (FEE_CLEANING) như trước.
  it('SIL-1484 — Nội dung hiện tên Việt cho FEE_CLEANING/FEE_EXTENSION, không hiện mã', () => {
    state.linkedExpenses = [
      { id: 5, tripId: 10, expenseType: 'FEE_CLEANING', buyAmount: '1000', departureDate: '2026-09-17', customerName: 'Khách A', containerNumber: 'CSQU3054383', invoiceNumber: 'INV-1', note: null, tripCode: 'QA-TRIP-10' },
      { id: 6, tripId: 10, expenseType: 'FEE_EXTENSION', buyAmount: '2000', departureDate: '2026-09-17', customerName: 'Khách A', containerNumber: 'CSQU3054383', invoiceNumber: 'INV-2', note: null, tripCode: 'QA-TRIP-10' },
    ];
    page();
    expect(screen.getByText('Phí vệ sinh')).toBeVisible();
    expect(screen.getByText('Phí gia hạn')).toBeVisible();
    expect(screen.queryByText('FEE_CLEANING')).toBeNull();
    expect(screen.queryByText('FEE_EXTENSION')).toBeNull();
  });

  // SIL-1484 — feeName Ops tự đặt khi nhập phải thắng trên cột "Nội dung".
  it('SIL-1484 — Nội dung ưu tiên feeName Ops tự đặt, không lọt mã', () => {
    state.linkedExpenses = [
      { id: 7, tripId: 10, expenseType: 'FEE_CLEANING', feeName: 'Phí lau chùi container', buyAmount: '1000', departureDate: '2026-09-17', customerName: 'Khách A', containerNumber: 'CSQU3054383', invoiceNumber: 'INV-1', note: null, tripCode: 'QA-TRIP-10' },
    ];
    page();
    expect(screen.getByText('Phí lau chùi container')).toBeVisible();
    expect(screen.queryByText('FEE_CLEANING')).toBeNull();
    expect(screen.queryByText('Phí vệ sinh')).toBeNull();
  });

  // SIL-811 — each per-lot block heads its rows with the identity title
  // (KH viết tắt · Bill/Booking + tờ khai · Số cont); a lot-wide row shows the
  // merged roll-call instead of the dead 'Không rõ container'.
  it('SIL-811 — nhóm theo lô hiện dòng tiêu đề định danh, cont chung lô hiện cộng gộp', () => {
    state.linkedExpenses = [{
      id: 5, tripId: 10, expenseType: 'OTHER', buyAmount: '1000',
      departureDate: '2026-09-17', customerName: 'LONGMINH',
      containerNumber: null, invoiceNumber: null, note: null, tripCode: 'QA-TRIP-10',
      billRef: 'R8B-472', tradeDirection: 'IMPORT',
      lotContainerNumbers: ['MSKU1234570', 'MSKU1234565'],
      lotDeclarationNumbers: ['10859073650'],
    }];
    const { container } = page();
    expect(screen.getByText('LONGMINH · Bill: R8B-472 · TK: 10859073650 · 2 cont: MSKU1234570, MSKU1234565')).toBeVisible();
    expect(screen.queryByText('Không rõ container')).toBeNull();
    const contCell = container.querySelector('.settlement-expense-grid__row [data-label="Số cont"]');
    expect(contCell).toHaveTextContent('2 cont: MSKU1234570, MSKU1234565');
  });

  it.each([
    ['ACCOUNTANT', '/advance-settlements/11/export?format=html'],
    ['OPS', '/forwarder/me/advance-settlements/11/export?format=html'],
  ])('opens %s print preview through the authorized GET export', async (role, path) => {
    state.role = role;
    getBlob.mockResolvedValue({ text: async () => '<html><body>HU-11</body></html>' });
    page();
    fireEvent.click(screen.getByRole('button', { name: 'In' }));
    await waitFor(() => expect(getBlob).toHaveBeenCalledExactlyOnceWith(path));
    expect(await screen.findByTitle('Phiếu thanh toán HU-11')).toHaveAttribute('srcdoc', '<html><body>HU-11</body></html>');
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    expect(screen.queryByTitle('Phiếu thanh toán HU-11')).not.toBeInTheDocument();
  });

  it.each([
    ['ACCOUNTANT', '/advance-settlements/11/export?format=xlsx'],
    ['OPS', '/forwarder/me/advance-settlements/11/export?format=xlsx'],
  ])('downloads %s XLSX through the correct role endpoint', async (role, path) => {
    state.role = role;
    getBlob.mockResolvedValue(new Blob(['xlsx']));
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    page();
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    await waitFor(() => expect(getBlob).toHaveBeenCalledExactlyOnceWith(path));
    await waitFor(() => expect(anchorClick).toHaveBeenCalledOnce());
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:export');
    anchorClick.mockRestore();
  });

  it('shows the actual export failure and lets the user retry without leaving the record', async () => {
    getBlob.mockRejectedValueOnce(new Error('Không thể tải chứng từ'))
      .mockResolvedValueOnce({ text: async () => '<html>Retry</html>' });
    page();
    fireEvent.click(screen.getByRole('button', { name: 'In' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Không thể tải chứng từ');
    expect(screen.getByText('OPS Test')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'In' }));
    expect(await screen.findByTitle('Phiếu thanh toán HU-11')).toHaveAttribute('srcdoc', '<html>Retry</html>');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('FB-100 (Option B) — phiếu đã ghi nhận hiển thị người xác nhận hoàn ứng; không còn tick/ghi nhận chết trên trang phiếu', async () => {
    // F-W1-1 → card 191026160000 §3b: checked_by now belongs to kế toán's
    // DUYỆT PHIẾU HOÀN ỨNG. The legacy Option-B shape (checked_by = the
    // phiếu's own forwarder, here 7) names no accountant, so the print page
    // shows NO confirmation line for it — and a real KT duyệt shows the
    // "Đã duyệt (KT)" fact.
    state.status = 'RECORDED';
    state.checkedBy = 7;
    state.checkedAt = '2026-10-16T09:30:00.000Z';
    state.checkerName = 'OPS Test';
    state.linkedRequests = [{
      id: 10, amount: '1000000', allocatedAmount: '1000', reason: 'Tạm ứng một triệu',
      status: 'RECORDED', createdAt: '2026-09-17T00:00:00.000Z',
    }];
    page();
    await screen.findByText('OPS Test');
    // Legacy self-stamp ⇒ không có dòng duyệt KT (review F6) — nhưng dòng
    // XÁC NHẬN HOÀN ỨNG (người lập) của phiếu vẫn hiện (SIL-455, QA 06/11:
    // phiếu phải mang xác nhận của người lập).
    expect(screen.queryByText(/Đã duyệt \(KT\):/)).not.toBeInTheDocument();
    const creatorStamp = screen.getByText(/Xác nhận hoàn ứng \(người lập\):/);
    expect(creatorStamp).toHaveTextContent('Người Lập Test');
    // A real accountant check (checked_by ≠ forwarder) shows the fact.
    state.checkedBy = 99;
    state.checkerName = 'KT Mai';
    page();
    const fact = await screen.findByText(/Đã duyệt \(KT\):/);
    expect(fact).toHaveTextContent('KT Mai');
    expect(screen.queryByLabelText('Xác nhận hoàn ứng')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ghi nhận phiếu$/ })).not.toBeInTheDocument();
    // The record path moved to creation — nothing left to call from here.
    expect(recordSettlement).not.toHaveBeenCalled();
  });

  it('FB-100 (Option B) — phiếu chưa có checked_by vẫn hiện xác nhận người lập, không hiện dòng duyệt KT (SIL-455)', async () => {
    // The 06/11 repro class (PT-2610-0001/0002): created through the as-create
    // dialog — checked_by NULL, approved_by stamped. Before SIL-455 the phiếu
    // showed NO confirmation line at all.
    state.status = 'RECORDED';
    state.checkedBy = null;
    page();
    await screen.findByText('OPS Test');
    expect(screen.queryByText(/Đã duyệt \(KT\):/)).not.toBeInTheDocument();
    const creatorStamp = screen.getByText(/Xác nhận hoàn ứng \(người lập\):/);
    expect(creatorStamp).toHaveTextContent('Người Lập Test');
    expect(creatorStamp).toHaveTextContent('16/10/2026');
  });
});

/** SIL-1420 (QA F31 #12673) — the phiếu's 'Tổng chi phí' must be the REAL
 *  expense sum it records, never 0₫: expense rows sum when the API projects
 *  the frozen ops links, and the API-derived total (|refund|) fills in for
 *  legacy chi-bù phiếu whose rows were never stored. */
describe('SIL-1420 — Tổng chi phí của phiếu vượt ứng là số chi phí thật', () => {
  beforeEach(() => {
    state.role = 'ACCOUNTANT';
    state.status = 'RECORDED';
    state.checkedBy = null;
    state.checkedAt = null;
    state.checkerName = null;
    state.refundAmount = '0';
    state.linkedRequests = [];
    state.linkedExpenses = [];
  });

  it('phiếu có khoản chi liên kết (links mới): Tổng chi phí = tổng các dòng, không 0₫', () => {
    state.refundAmount = '-43648';
    state.linkedExpenses = [
      { id: 1, tripId: 10, expenseType: 'FUEL', buyAmount: '24329', departureDate: '2026-11-30', customerName: 'Khách A', containerNumber: null, invoiceNumber: null, note: null, tripCode: null },
      { id: 2, tripId: 10, expenseType: 'LIFT', buyAmount: '19319', departureDate: '2026-11-30', customerName: 'Khách A', containerNumber: null, invoiceNumber: null, note: null, tripCode: null },
    ];
    const { container } = page();
    const cards = container.querySelectorAll('.settlement-detail__summary-card');
    const expenseCard = [...cards].find(card => card.textContent?.includes('Tổng chi phí'));
    expect(expenseCard).toHaveTextContent('43.648 ₫');
    // Ai nợ ai vẫn là công ty trả.
    expect(screen.getByText('Chiều tiền:').parentElement).toHaveTextContent('Công ty trả — Nhân viên nhận');
    // Phiếu cân đối: tổng chi phí + hoàn lại âm về đúng 0.
    const balanceCard = container.querySelector('.settlement-detail__summary-card--balance');
    expect(balanceCard).toHaveTextContent('0 ₫');
  });

  it('phiếu CŨ không có dòng chi (pre-link-table): Tổng chi phí tự lành theo tổng API suy ra (|refund|)', () => {
    state.refundAmount = '-24329';
    state.totalExpenseAmount = '24329';
    const { container } = page();
    const cards = container.querySelectorAll('.settlement-detail__summary-card');
    const expenseCard = [...cards].find(card => card.textContent?.includes('Tổng chi phí'));
    expect(expenseCard).toHaveTextContent('24.329 ₫');
    expect(expenseCard).not.toHaveTextContent('0 ₫');
    expect(screen.getByText('Chiều tiền:').parentElement).toHaveTextContent('Công ty trả — Nhân viên nhận');
  });
});
