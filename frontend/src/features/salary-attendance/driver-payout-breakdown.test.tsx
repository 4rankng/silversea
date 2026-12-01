/**
 * SIL-1419 — hộp ghi thanh toán lương phải giải thích được số dư.
 *
 * QA-R14 retest: 'Hộp thoại không giải thích khoản nào đã thanh toán hay cách
 * tính số dư từ bảng lương. Đề nghị hiển thị lương đã chốt, khoản đã trả/điều
 * chỉnh và còn được thanh toán trước khi gửi.' The dialog therefore shows the
 * confirmed salary, the payouts that consumed it (the DRIVER ledger rows), and
 * the remaining payable — before the accountant submits.
 */
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { TxnType, type LedgerEntry } from '@tingting/shared';

const { payoutMutate } = vi.hoisted(() => ({ payoutMutate: vi.fn() }));
vi.mock('../../hooks/useFinancialQueries', () => ({
  usePostDriverPayout: () => ({ mutate: payoutMutate, isPending: false, error: null }),
}));
vi.mock('../../components/shared/Toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));
vi.mock('../../api/expenseAccountingClient', () => ({
  expenseAccountingClient: { catalog: vi.fn().mockResolvedValue({ accounts: [] }) },
}));
vi.mock('../../api/financialClient', () => ({
  financialClient: { getLedgerEntries: vi.fn() },
}));
vi.mock('../../api/configClient', () => ({
  configClient: {
    // Kỳ lịch (1 → cuối tháng) cho mọi (tháng, năm) — luật mặc định của hệ.
    getSalaryPeriodResolve: vi.fn(async (month: number, year: number) => {
      const lastDay = new Date(year, month, 0).getDate();
      return {
        month,
        year,
        start: `${year}-${String(month).padStart(2, '0')}-01`,
        end: `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
        label: `Kỳ lương T${month}/${year}`,
      };
    }),
  },
}));

import { expenseAccountingClient, type ExpenseAccountingCatalog } from '../../api/expenseAccountingClient';
import { financialClient } from '../../api/financialClient';
import { DriverPayoutModal, payoutPeriodLabel } from './salary-attendance-components';

const baseRow = {
  txnId: null,
  entityType: 'DRIVER',
  entityId: 7,
  receiptId: null,
  createdAt: '2026-11-29T00:00:00Z',
};

const payoutRow: LedgerEntry = {
  ...baseRow,
  id: 2,
  timestamp: '2026-11-29T00:00:00Z',
  txnType: TxnType.DRIVER_PAYOUT,
  credit: '0',
  debit: '14239',
  balance: '85761',
  note: 'Thanh toán lương (tiền mặt) — 2026-11-29',
};

const salaryCreditRow: LedgerEntry = {
  ...baseRow,
  id: 1,
  timestamp: '2026-11-28T00:00:00Z',
  txnType: TxnType.DRIVER_SALARY,
  credit: '100000',
  debit: '0',
  balance: '100000',
  receiptId: 'SAL-CONF:1',
  note: 'Lương tháng 11/2026 đã xác nhận',
};

function renderModal(props: {
  salary: { netSalary?: number; confirmationStatus?: string; adjustment?: number; postCloseAdjustment?: number } | null;
  periodLabel?: string;
}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DriverPayoutModal
        isOpen
        onClose={vi.fn()}
        initialDriverId={7}
        drivers={[{ id: 7, name: 'QA R13 Pair Driver', code: 'A-001', salary: props.salary }]}
        periodLabel={props.periodLabel ?? '11/2026'}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(financialClient.getLedgerEntries).mockReset();
  payoutMutate.mockReset();
});

describe('Hộp ghi thanh toán lương — lương đã chốt, đã trả, còn được thanh toán', () => {
  it('kỳ đã xác nhận: hiện ba số của QA-R14 và nêu rõ khoản nào đã thanh toán', async () => {
    vi.mocked(financialClient.getLedgerEntries).mockResolvedValue({
      items: [payoutRow, salaryCreditRow],
      total: 2,
      page: 1,
      pageSize: 100,
    });
    renderModal({ salary: { netSalary: 100_000, confirmationStatus: 'CONFIRMED', adjustment: 0, postCloseAdjustment: 0 } });

    await waitFor(() => expect(screen.getByText('85.761 ₫')).toBeVisible());
    // Lương đã chốt (snapshot net), không phải con số đang nhảy của bảng chấm công.
    expect(screen.getByText('100.000 ₫')).toBeVisible();
    expect(screen.getByText('Lương đã xác nhận (kỳ 11/2026)')).toBeVisible();
    // Khoản đã trả — có dòng nói rõ đó là khoản nào.
    expect(screen.getByText('14.239 ₫')).toBeVisible();
    expect(screen.getByText(/Thanh toán lương \(tiền mặt\) — 2026-11-29/)).toBeVisible();
    // SIL-1478 — số dùng chung ghi rõ TÍCH LŨY, từng khoản lộ kỳ lương đích.
    expect(screen.getByText('Số TÍCH LŨY — mọi kỳ lương đến hôm nay')).toBeVisible();
    expect(screen.getByText('Đã thanh toán (tích lũy)')).toBeVisible();
    expect(screen.getByText('Còn được thanh toán (tích lũy)')).toBeVisible();
    expect(screen.getByText(/• .*· kỳ lương 11\/2026/)).toBeVisible();
    expect(screen.getByText(/không riêng kỳ 11\/2026/)).toBeVisible();
    // Cách tính số dư nói thẳng luật trước khi gửi.
    expect(screen.getByText(/Số dư trên sổ cái DRIVER/)).toBeVisible();
  });

  it('kỳ chưa xác nhận: nói rõ "Chưa xác nhận" thay vì đưa vào số được trả', async () => {
    vi.mocked(financialClient.getLedgerEntries).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });
    renderModal({ salary: { netSalary: 100_000, confirmationStatus: 'DRAFT', adjustment: 0, postCloseAdjustment: 0 } });

    await waitFor(() => expect(screen.getByText('Chưa xác nhận')).toBeVisible());
    expect(screen.queryByText('100.000 ₫')).toBeNull();
  });

  it('SIL-1478 — hai hộp T11/T12 cùng sổ cái: số chung là TÍCH LŨY, mỗi khoản lộ kỳ lương đích', async () => {
    // Repro QA: mở cùng tài xế ở view T11 (đã xác nhận 100.000) rồi T12 (chưa
    // xác nhận) — cả hai hộp đều lộ lịch sử và số dư giống nhau dưới nhãn tháng
    // khác nhau. Hộp kỳ 12 phải nói: lương KỲ 12 chưa xác nhận, còn số đã trả /
    // còn được thanh toán là tích lũy mọi kỳ, từng khoản mang kỳ 11 của nó.
    vi.mocked(financialClient.getLedgerEntries).mockResolvedValue({
      items: [payoutRow, salaryCreditRow],
      total: 2,
      page: 1,
      pageSize: 100,
    });
    renderModal({
      salary: { netSalary: 100_000, confirmationStatus: 'DRAFT', adjustment: 0, postCloseAdjustment: 0 },
      periodLabel: '12/2026',
    });

    await waitFor(() => expect(screen.getByText('14.239 ₫')).toBeVisible());
    expect(screen.getByText('Lương đã xác nhận (kỳ 12/2026)')).toBeVisible();
    expect(screen.getByText('Chưa xác nhận')).toBeVisible();
    expect(screen.getByText('Đã thanh toán (tích lũy)')).toBeVisible();
    expect(screen.getByText('Còn được thanh toán (tích lũy)')).toBeVisible();
    expect(screen.getByText(/không riêng kỳ 12\/2026/)).toBeVisible();
    // Khoản chi 29/11 mang kỳ lương đích 11/2026 — không treo dưới nhãn kỳ 12.
    expect(screen.getByText(/• .*· kỳ lương 11\/2026/)).toBeVisible();
    expect(screen.queryByText(/• .*· kỳ lương 12\/2026/)).toBeNull();
  });

  it('SIL-1478 — kỳ lương đích của khoản chi follow ngày thanh toán', async () => {
    vi.mocked(financialClient.getLedgerEntries).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });
    renderModal({ salary: null });

    const hint = await screen.findByText(/Kỳ lương đích của khoản chi này/);
    expect(hint.textContent).toMatch(/kỳ lương \d{2}\/\d{4} — theo ngày thanh toán/);
    fireEvent.change(screen.getByLabelText(/Ngày thanh toán/), { target: { value: '15/11/2026' } });
    expect(screen.getByText(/Kỳ lương đích của khoản chi này: kỳ lương 11\/2026/)).toBeVisible();
  });
});

describe('SIL-1475 — chặn thanh toán vượt số dư payable CÒN LẠI trước khi post', () => {
  const ledgerPayload = {
    items: [payoutRow, salaryCreditRow],
    total: 2,
    page: 1,
    pageSize: 100,
  };
  const fundAccounts = [
    { id: 3, name: 'Quỹ tiền mặt R2-F2' },
    { id: 4, name: 'Quỹ công ty' },
    { id: 5, name: 'Quỹ ACB hoàn cược' },
    { id: 6, name: 'Quỹ tạm ứng giao nhận' },
    { id: 7, name: 'Quỹ tiền mặt R2-F1' },
  ];

  it('nhập 85.762 với 85.761 còn lại: báo vượt số dư, khóa Ghi nhận, không gọi API', async () => {
    vi.mocked(financialClient.getLedgerEntries).mockResolvedValue(ledgerPayload);
    renderModal({ salary: { netSalary: 100000, confirmationStatus: 'CONFIRMED' } });
    await screen.findByText('Còn được thanh toán (tích lũy)');
    const amount = screen.getByLabelText(/Số tiền/);

    // ≤ số dư còn lại: không có lỗi.
    fireEvent.change(amount, { target: { value: '1000' } });
    expect(screen.queryByText(/Số tiền vượt số dư còn phải trả/)).toBeNull();

    // Vượt đúng 1₫ (hình thái 84.762 với 84.761 còn lại): chặn TRƯỚC khi post.
    fireEvent.change(amount, { target: { value: '85762' } });
    expect(await screen.findByText(/Số tiền vượt số dư còn phải trả \(còn 85\.761/)).toBeVisible();
    const button = screen.getByRole('button', { name: 'Ghi nhận' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(payoutMutate).not.toHaveBeenCalled();
  });

  it('khoản ≤ số dư: gửi được và note ghi nhận kỳ lương mà thanh toán thuộc về', async () => {
    vi.mocked(financialClient.getLedgerEntries).mockResolvedValue(ledgerPayload);
    vi.mocked(expenseAccountingClient.catalog).mockResolvedValue({
      accounts: fundAccounts,
    } as unknown as ExpenseAccountingCatalog);
    renderModal({ salary: { netSalary: 100000, confirmationStatus: 'CONFIRMED' } });
    await screen.findByText('Còn được thanh toán (tích lũy)');

    // Quỹ chi là combobox type-to-open — gõ để mở và lọc, rồi chọn nguồn quỹ.
    const fund = await screen.findByRole('combobox', { name: /Quỹ chi/ }) as HTMLInputElement;
    fund.focus();
    fireEvent.change(fund, { target: { value: 'R2-F2' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Quỹ tiền mặt R2-F2' }));

    fireEvent.change(screen.getByLabelText(/Số tiền/), { target: { value: '1000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ghi nhận' }));

    expect(payoutMutate).toHaveBeenCalledTimes(1);
    const payload = payoutMutate.mock.calls[0][0] as { amount: number; note?: string };
    expect(payload.amount).toBe(1000);
    expect(payload.note).toMatch(/Kỳ lương \d{2}\/\d{4}/);
  });
});

describe('SIL-1485 (FIN-05) — số dư chưa xác minh: không nhận thanh toán', () => {
  it('sổ cái DRIVER đang tải: khóa Ghi nhận, không gọi API dù nhập 1 ₫ trên 0 ₫ khả dụng', async () => {
    vi.mocked(expenseAccountingClient.catalog).mockResolvedValue({
      // Ngưỡng combobox của UuiSelectField: danh sách quỹ dài (5+) mới ra
      // type-to-search combobox — dùng đúng catalog như bộ SIL-1475.
      accounts: [
        { id: 3, name: 'Quỹ tiền mặt R2-F2' },
        { id: 4, name: 'Quỹ công ty' },
        { id: 5, name: 'Quỹ ACB hoàn cược' },
        { id: 6, name: 'Quỹ tạm ứng giao nhận' },
        { id: 7, name: 'Quỹ tiền mặt R2-F1' },
      ],
    } as unknown as ExpenseAccountingCatalog);
    // Sổ cái chưa bao giờ trả về — đúng cửa sổ khiến gate cũ mở sẵn.
    vi.mocked(financialClient.getLedgerEntries).mockReturnValue(new Promise<never>(() => {}));
    renderModal({ salary: { netSalary: 0, confirmationStatus: 'DRAFT' } });

    const fund = await screen.findByRole('combobox', { name: /Quỹ chi/ }) as HTMLInputElement;
    fund.focus();
    fireEvent.change(fund, { target: { value: 'R2-F2' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Quỹ tiền mặt R2-F2' }));
    fireEvent.change(screen.getByLabelText(/Số tiền/), { target: { value: '1' } });

    expect(await screen.findByText(/Chưa xác minh được số dư còn phải trả/)).toBeVisible();
    const button = screen.getByRole('button', { name: 'Ghi nhận' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(payoutMutate).not.toHaveBeenCalled();
  });
});

describe('SIL-1493 — còn 0 ₫: nói rõ lý do + bước tiếp theo thay vì hộp nhập mơ hồ', () => {
  it('kỳ chưa xác nhận, payable 0 ₫: hiện lý do chưa xác nhận và bước xác nhận/chốt kỳ', async () => {
    vi.mocked(financialClient.getLedgerEntries).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });
    renderModal({ salary: { netSalary: 100_000, confirmationStatus: 'DRAFT', adjustment: 0, postCloseAdjustment: 0 } });

    await screen.findByText(/Không có khoản được thanh toán \(còn 0 ₫\)/);
    expect(screen.getByText(/kỳ lương 11\/2026 chưa xác nhận/)).toBeVisible();
    expect(screen.getByText(/Bước tiếp theo: xác nhận bảng lương kỳ 11\/2026, sau đó chốt kỳ/)).toBeVisible();
  });

  it('kỳ đã xác nhận và đã trả đủ: nói không còn khoản, khóa Ghi nhận dù nhập số', async () => {
    const payoutRowFull: LedgerEntry = {
      ...payoutRow,
      id: 3,
      debit: '100000',
      balance: '0',
      note: 'Thanh toán lương (tiền mặt) — 2026-11-30',
    };
    vi.mocked(financialClient.getLedgerEntries).mockResolvedValue({
      items: [payoutRowFull, salaryCreditRow],
      total: 2,
      page: 1,
      pageSize: 100,
    });
    renderModal({ salary: { netSalary: 100_000, confirmationStatus: 'CONFIRMED', adjustment: 0, postCloseAdjustment: 0 } });

    await screen.findByText(/Không còn khoản được thanh toán \(còn 0 ₫\)/);
    fireEvent.change(screen.getByLabelText(/Số tiền/), { target: { value: '1000' } });
    const button = screen.getByRole('button', { name: 'Ghi nhận' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(payoutMutate).not.toHaveBeenCalled();
  });
});

describe('payoutPeriodLabel — kỳ lương đích tính theo khoảng ngày của kỳ', () => {
  const calendarNov = { month: 11, year: 2026, start: '2026-11-01', end: '2026-11-30', label: '' };

  it('ngày chi nằm trong khoảng kỳ nào thì thuộc kỳ đó', () => {
    expect(payoutPeriodLabel('2026-11-29', [calendarNov])).toBe('11/2026');
  });

  it('kỳ cấu hình lệch tháng (26/10–25/11) vẫn gán ngày chi vào đúng kỳ đích', () => {
    const shifted = { month: 11, year: 2026, start: '2026-10-26', end: '2026-11-25', label: '' };
    expect(payoutPeriodLabel('2026-11-24', [shifted])).toBe('11/2026');
    expect(payoutPeriodLabel('2026-11-26', [shifted])).toBe('11/2026'); // ngoài khoảng → fallback tháng ngày chi
  });

  it('chưa resolve được khoảng kỳ thì đọc theo tháng của ngày chi', () => {
    expect(payoutPeriodLabel('2026-12-01', [])).toBe('12/2026');
  });
});
