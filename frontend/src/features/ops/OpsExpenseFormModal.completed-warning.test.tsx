// SIL-1246 (KB §1.1.4) reopen lần 3 — Ops-path: vai Ops khai chi phí trên lô
// đã hoàn thành (Kế hoạch làm hàng → [Khai chi phí], và cùng popup mở từ
// drawer lô /shipments cho OPS/ADMIN/MANAGER/CUS) phải thấy CÙNG banner cảnh
// báo đối soát với drawer kế toán. Lưu KHÔNG bị chặn — số liệu đã quyết toán
// giữ nguyên, phần điều chỉnh ghi nhận có kiểm soát. Lô chưa hoàn thành thì
// không có banner.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/shared/Toast';
import type { OpsOrderItem } from '../../api/opsClient';
import { OpsExpenseFormModal } from './OpsExpenseFormModal';

const api = vi.hoisted(() => ({ getExpenseTypes: vi.fn(), getExpensePhotos: vi.fn(), getContainerClaimants: vi.fn(), checkExpenseDuplicates: vi.fn(), createExpense: vi.fn(), updateExpense: vi.fn(), createExpenseType: vi.fn() }));
vi.mock('../../api/opsClient', () => ({ opsClient: api }));

const types = { items: [
  { id: 4, code: 'CONG_NHAN', name: 'Chi công nhân', requiresInvoice: false },
  { id: 5, code: 'SUA_TO_KHAI', name: 'Sửa tờ khai', requiresInvoice: false },
] };

const completedOrder: OpsOrderItem = {
  id: 1600, shipmentCode: 'P2-K235', status: 'COMPLETED', tradeDirection: 'IMPORT',
  billRef: 'P2-K235', customerName: 'Khách hàng', routeName: 'Hải Phòng', pinned: false, pinnedAt: null,
  containerCount: 1, containerNumbers: ['TGHU1234567'], containerIds: [33],
  containers: [{ id: 33, number: 'TGHU1234567' }],
};

const runningOrder: OpsOrderItem = { ...completedOrder, id: 1601, status: 'IN_TRANSIT' };

const entry = { id: 7, shipmentId: 1600, shipmentCode: completedOrder.shipmentCode, billRef: completedOrder.billRef, containerNumber: null, expenseTypeCode: 'CONG_NHAN', expenseTypeName: 'Chi công nhân', requiresInvoice: false, amount: '1000000', paidAt: '2026-11-29', note: null as string | null, approvalStatus: 'RECORDED', rejectionReason: null as string | null, opsSettlementId: null as number | null, hasPhoto: false, paidById: 12, paidByName: 'Ops', createdAt: '2026-11-29T00:00:00Z', version: 1 };

async function show(order: OpsOrderItem) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const close = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ToastProvider>
          <OpsExpenseFormModal order={order} onClose={close} />
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole('tab', { name: 'PHÍ KHÔNG HÓA ĐƠN' });
  return { client, close };
}

async function chooseNoInvoiceType(name: string) {
  const noInvoiceBlock = screen.getByRole('region', { name: 'Phí không hóa đơn' });
  const trigger = within(noInvoiceBlock).getByRole('button', { name: /Loại phí/ });
  await waitFor(() => expect(trigger).toBeEnabled());
  await act(async () => { fireEvent.click(trigger); });
  fireEvent.click(await screen.findByRole('option', { name }));
}

beforeEach(() => {
  vi.resetAllMocks();
  api.getExpenseTypes.mockResolvedValue(types);
  api.getExpensePhotos.mockResolvedValue({ items: [] });
  api.getContainerClaimants.mockResolvedValue([]);
  api.checkExpenseDuplicates.mockResolvedValue({ items: [] });
  api.createExpense.mockResolvedValue(entry);
  api.createExpenseType.mockResolvedValue({ item: types.items[0], created: true });
});

describe('ops expense form — completed-lot warning (SIL-1246 Ops-path)', { timeout: 20_000 }, () => {
  it('lô COMPLETED: banner cảnh báo đối soát hiện ngay khi mở popup, cùng chuỗi với drawer kế toán', async () => {
    await show(completedOrder);
    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent('Lô hàng đã hoàn thành');
    expect(banner).toHaveTextContent('cần đối soát với kế toán');
    expect(banner).toHaveTextContent('Số liệu đã quyết toán giữ nguyên');
  });

  it('lô COMPLETED: cảnh báo KHÔNG chặn lưu — dòng hợp lệ vẫn lưu được', async () => {
    await show(completedOrder);
    await chooseNoInvoiceType('Chi công nhân');
    // SIL-1370 — "dòng hợp lệ" now includes a user-entered amount (the
    // untouched 1.000.000 default is not data); the warning's contract here
    // is only that it never blocks the save of such a row.
    fireEvent.change(screen.getByLabelText(/Số tiền \(₫\)/), { target: { value: '1000000' } });
    const save = screen.getByRole('button', { name: 'Lưu' });
    await waitFor(() => expect(save).toBeEnabled());
  });

  it('lô chưa hoàn thành (IN_TRANSIT): không có banner cảnh báo', async () => {
    await show(runningOrder);
    await screen.findByRole('tab', { name: 'PHÍ KHÔNG HÓA ĐƠN' });
    expect(screen.queryByText(/Lô hàng đã hoàn thành/)).not.toBeInTheDocument();
  });
});

// SIL-1494 (UX-08) — lô COMPLETED nhưng ĐÃ KHÓA chi phí: form không được vừa
// hứa "khoản chi vẫn được ghi nhận" vừa từ chối 409 khi lưu. Kết quả khóa nói
// TRƯỚC khi nhập (banner + nút Lưu chết + lý do cạnh nút); hướng dẫn điều
// chỉnh sau hoàn thành chỉ giữ cho record khả hành.
describe('ops expense form — cost-locked lot names the lock before entry (SIL-1494)', { timeout: 20_000 }, () => {
  const lockedOrder: OpsOrderItem = { ...completedOrder, id: 1602, accountingLocked: true };

  it('COMPLETED + khóa chi phí: banner khóa hiện ngay khi mở, không hứa ghi nhận, Lưu bị khóa', async () => {
    await show(lockedOrder);
    expect(screen.getByText(/Lô hàng đã khóa kế toán — khai chi phí bị từ chối/)).toBeVisible();
    expect(screen.queryByText(/khoản chi vẫn được ghi nhận/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lưu' })).toBeDisabled();
  });
});

// QA retest 02/12 (build 74d7af0d): the 409 came from the LOT cost lock while
// accountingLocked was false — the modal showed the amber promise, enabled
// Save, then died on POST 409. The cost lock must gate exactly like the
// accounting lock: banner first, no promise, dead Save.
describe('ops expense form — LOT cost lock gates entry too (SIL-1494 QA retest 02/12)', { timeout: 20_000 }, () => {
  const costLockedOrder: OpsOrderItem = { ...completedOrder, id: 1603, accountingLocked: false, costLocked: true };

  it('COMPLETED + khóa lô chi phí (kế toán mở): banner khóa chi phí hiện ngay, không hứa ghi nhận, Lưu bị khóa', async () => {
    await show(costLockedOrder);
    expect(screen.getByText(/Lô hàng đã khóa chi phí\. Cần Quản trị, Giám đốc hoặc Kế toán mở khóa/)).toBeVisible();
    expect(screen.queryByText(/khoản chi vẫn được ghi nhận/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lưu' })).toBeDisabled();
  });

  it('lô chỉ khóa chi phí KHÔNG hiện cảnh báo đối soát khả hành', async () => {
    await show(costLockedOrder);
    expect(screen.queryByText(/Lô hàng đã hoàn thành — khoản chi vẫn được ghi nhận/)).not.toBeInTheDocument();
  });
});
