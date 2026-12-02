import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpsReconciliationReportRow } from '../../api/opsReconciliationReportClient';

const reportApi = vi.hoisted(() => ({ report: vi.fn(), drillDown: vi.fn() }));
vi.mock('../../api/opsReconciliationReportClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/opsReconciliationReportClient')>()),
  opsReconciliationReportClient: { report: reportApi.report, drillDown: reportApi.drillDown },
}));
const expenseApi = vi.hoisted(() => ({ catalog: vi.fn(), reconciliations: vi.fn(), get: vi.fn() }));
vi.mock('../../api/expenseAccountingClient', () => ({ expenseAccountingClient: expenseApi }));
// The drawers are the existing engine surfaces this page composes; their
// internals have their own suites. Mocked here so the page test pins the
// page's own contract: which direction each sign opens, and that the wrong
// direction is never offered. The props spy lets the SIL-728 recovery pin
// assert WHAT the page hands the drawer (staff + deficit) without rebuilding
// the money form here.
const drawerCapture = vi.hoisted(() => ({ last: null as null | Record<string, unknown> }));
vi.mock('../../features/expense-accounting/ExpenseCashDrawer', () => ({ ExpenseCashDrawer: (props: Record<string, unknown>) => { drawerCapture.last = props; return <div data-testid={props.recovery ? 'recovery-drawer' : 'thu-drawer'} />; } }));
vi.mock('../../features/expense-accounting/ExpenseVoucherDrawer', () => ({ ExpenseVoucherDrawer: () => <div data-testid="chi-drawer" /> }));
// SIL-728 — the row's settlement-dialog branch is role-gated (SIL-487 law:
// ADMIN/ACCOUNTANT create, MANAGER reads) and the dialog reads the advances
// workspace through useForwarderQueries.
const authState = vi.hoisted(() => ({ role: 'ACCOUNTANT' as string | null }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ user: authState.role ? { userId: 9, role: authState.role } : null }) }));
const forwarderApi = vi.hoisted(() => ({ balances: vi.fn(), eligibility: vi.fn() }));
vi.mock('../../hooks/useForwarderQueries', () => ({
  useAdminAdvanceBalances: () => ({ data: forwarderApi.balances() }),
  useAdminSettlementEligibility: (forwarderId: number | null) => forwarderApi.eligibility(forwarderId),
  useCreateAdvanceSettlementForForwarder: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn(), error: null }),
}));
// SIL-1056 — the settlement dialog now announces a landed phiếu through the
// shared toast; this suite pins the row/dialog wiring, not the toast itself.
vi.mock('../../components/shared/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import OpsReconciliationReportPage from './OpsReconciliationReportPage';
import type { ExpenseReconciliation } from '@tingting/shared';

const TODAY = '2026-09-29';
// BỔ SUNG CTO 19/11 — luật dấu 'Còn phải hoàn ứng': (+) cá nhân hoàn lại,
// (−) công ty trả thêm. Unscoped remainingSigned = ĐÃ ỨNG (GỐC) − ĐNTT
// (khớp 100% cột Số dư quỹ của Quỹ cá nhân); scoped đợt = ĐÃ ỨNG phân bổ
// − ĐNTT đợt.
const rowPositive: OpsReconciliationReportRow = {
  staffId: 5, staffName: 'NV A', dntt: 250000, advanced: 100000, advancedRecorded: 100000, remaining: 150000,
  remainingSigned: 150000, outstandingSigned: 150000, needsCollection: true,
  direction: 'CTY_YEU_CAU_THU_TIEN_UNG', note: 'Đề nghị thu tiền ứng',
  recordedTotal: 400000, dnttTotal: 250000, returnedTotal: 0, settledTotal: 0, paidOutTotal: 0,
};
const rowSettled: OpsReconciliationReportRow = {
  staffId: 6, staffName: 'NV B', dntt: 120000, advanced: 120000, advancedRecorded: 120000, remaining: 0,
  remainingSigned: 0, outstandingSigned: 0, needsCollection: false,
  direction: 'KHONG_CON_GI', note: 'Không còn chênh lệch',
  recordedTotal: 0, dnttTotal: 0, returnedTotal: 0, settledTotal: 0, paidOutTotal: 0,
};
// Số ÂM: chi đã duyệt vượt tiền đã ứng → CÔNG TY TRẢ THÊM (−200.000 ₫),
// không bao giờ là 'thu tiền ứng'.
const rowCollection: OpsReconciliationReportRow = {
  staffId: 9, staffName: 'NV C', dntt: 300000, advanced: 500000, advancedRecorded: 500000, remaining: 0,
  remainingSigned: -200000, outstandingSigned: -200000, needsCollection: false,
  direction: 'CTY_THANH_TOAN_HOAN_UNG', note: 'Công ty trả thêm phần chi vượt ứng',
  recordedTotal: 300000, dnttTotal: 500000, returnedTotal: 0, settledTotal: 0, paidOutTotal: 0,
};
// Scoped đợt công ty nợ (remainingDifference +150.000): cột = ĐÃ ỨNG phân bổ
// − ĐNTT đợt = 100.000 − 250.000 = −150.000 ₫ (công ty trả thêm).
const rowLotCompanyOwes: OpsReconciliationReportRow = {
  staffId: 5, staffName: 'NV A', dntt: 250000, advanced: 100000, advancedRecorded: 100000, remaining: 150000,
  remainingSigned: -150000, outstandingSigned: 150000, needsCollection: false,
  direction: 'CTY_THANH_TOAN_HOAN_UNG', note: 'Công ty trả thêm phần chi vượt ứng',
  recordedTotal: 100000, dnttTotal: 250000, returnedTotal: 0, settledTotal: 0, paidOutTotal: 0,
};
const unscopedReport = {
  from: TODAY, to: TODAY, rows: [rowPositive, rowSettled],
  totals: { dntt: 370000, advanced: 220000, advancedRecorded: 220000, remaining: 150000, remainingSigned: 150000 },
};
function mkLot(row: OpsReconciliationReportRow, remainingDifference: number): ExpenseReconciliation {
  return {
    id: 7, code: 'HU-QA-169', opsUserId: row.staffId, from: '2026-09-28', to: TODAY,
    amount: row.dntt, advanceAmount: row.advanced, initialDifference: remainingDifference,
    paidAmount: 0, refundedAmount: 0, remainingDifference,
    refundSettledAt: null, refundSettledByName: null,
    entries: [{ sourceKind: 'OPS', sourceId: 11, expectedVersion: 3 }],
    createdAt: TODAY, note: null, voidedAt: null,
  };
}

let currentLot: ExpenseReconciliation = mkLot(rowPositive, 150000);
const scopedCode = 'HU-QA-169';

function page(initialEntry = '/accounting/hoan-ung') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <OpsReconciliationReportPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  reportApi.report.mockReset();
  reportApi.report.mockImplementation((params: { reconciliationId?: number; opsUserId?: number } | undefined) => {
    if (params?.reconciliationId) {
      const scopedRow = currentLot.opsUserId === 6 ? rowSettled : rowLotCompanyOwes;
      return Promise.resolve({
        from: TODAY, to: TODAY, reconciliation: { id: 7, code: scopedCode, from: '2026-09-28', to: TODAY },
        rows: [scopedRow], totals: { dntt: scopedRow.dntt, advanced: scopedRow.advanced, advancedRecorded: scopedRow.advancedRecorded, remaining: scopedRow.remaining, remainingSigned: scopedRow.remainingSigned },
      });
    }
    // The service narrows the monthly view to the staff filter server-side —
    // the mock mirrors that contract (card 20260928_168 seeds opsUserId from
    // the Sổ quỹ row link).
    const rows = params?.opsUserId ? unscopedReport.rows.filter(row => row.staffId === params.opsUserId) : unscopedReport.rows;
    return Promise.resolve({ ...unscopedReport, rows, totals: rows.length ? unscopedReport.totals : { dntt: 0, advanced: 0, advancedRecorded: 0, remaining: 0, remainingSigned: 0 } });
  });
  expenseApi.catalog.mockReset().mockResolvedValue({
    staff: [], accountants: [], suppliers: [], expenseTypes: [], advances: [], pendingAdvances: [],
    opsUsers: [{ id: 5, name: 'NV A' }, { id: 6, name: 'NV B' }],
    accounts: [{ id: 3, name: 'ACB công ty', fundCode: 'COMPANY' as const }],
  });
  expenseApi.reconciliations.mockReset().mockImplementation(() => Promise.resolve({ items: [currentLot] }));
  expenseApi.get.mockReset().mockResolvedValue({
    id: 'OPS:11', sourceKind: 'OPS', sourceId: 11, feeName: 'card169 phí QA', amount: 250000,
    outstandingPayable: 150000, payerName: 'NV A',
  });
});

async function pickLot() {
  fireEvent.click(screen.getByRole('button', { name: /Đợt đối soát$/ }));
  // React Aria renders the listbox items on an effect after the trigger press —
  // the findBy retry gives that effect its tick (a synchronous getBy sees an
  // empty collection in jsdom).
  const option = await screen.findByRole('option', { name: /HU-QA-169/ });
  fireEvent.click(option);
}

describe('card 20260928_169 — báo cáo tổng hợp hoàn ứng', () => {
  it('renders the shared filter strip, the labeled remaining values and the totals rail', async () => {
    const { container } = page();
    await screen.findByText('NV A', { selector: 'td' });
    const bar = container.querySelector('.list-filter-bar') as HTMLElement;
    expect(bar).toBeTruthy();
    expect(container.querySelector('.date-range-fields')).toBeTruthy();
    expect(screen.getByLabelText('Từ ngày')).toBeTruthy();
    expect(screen.getByLabelText('Đến ngày')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Lọc' })).toBeTruthy();
    // The remaining value is always labeled beside the amount — never a bare number.
    expect(screen.getAllByText('+150.000 ₫')).toBeTruthy();
    const positiveRow = screen.getByText('NV A', { selector: 'td' }).closest('tr')!;
    const remaining = positiveRow.querySelector('td[data-label="Còn phải hoàn ứng"]')!;
    expect(remaining.querySelector('.money')?.textContent).toBe('+150.000 ₫');
    const settledRow = screen.getByText('NV B', { selector: 'td' }).closest('tr')!;
    expect(settledRow.querySelector('td[data-label="Còn phải hoàn ứng"] .money')?.textContent).toBe('0 ₫');
    expect(screen.getByText('Đề nghị thu tiền ứng')).toBeTruthy();
    expect(screen.getByText('Không còn chênh lệch')).toBeTruthy();
    expect(screen.getByText('Tổng còn phải hoàn ứng')).toBeTruthy();
    expect(reportApi.report).toHaveBeenCalledWith(expect.objectContaining({ from: undefined, to: undefined, reconciliationId: undefined, opsUserId: undefined }));
  });

  it('the unscoped monthly view offers no phiếu action', async () => {
    page();
    await screen.findByText('NV B', { selector: 'td' });
    expect(screen.queryByRole('button', { name: 'Lập phiếu chi' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Lập phiếu thu' })).not.toBeInTheDocument();
  });

  it('a row with a negative difference shows the signed amount and the company-pays warning', async () => {
    reportApi.report.mockResolvedValue({
      from: TODAY, to: TODAY, rows: [rowCollection],
      totals: { dntt: 300000, advanced: 500000, advancedRecorded: 500000, remaining: 0, remainingSigned: -200000 },
    });
    page();
    await screen.findByText('NV C', { selector: 'td' });
    const row = screen.getByText('NV C', { selector: 'td' }).closest('tr')!;
    // BỔ SUNG CTO 19/11 — "Còn phải hoàn ứng" CHÍNH LÀ cột có dấu: âm hiện
    // −200.000 ₫ = CÔNG TY TRẢ THÊM (chi đã duyệt vượt tiền đã ứng), không
    // ép về 0 và không bao giờ là 'thu tiền ứng'.
    expect(row.querySelector('td[data-label="Còn phải hoàn ứng"] .money')?.textContent).toBe('−200.000 ₫');
    expect(screen.getByText('Công ty trả thêm phần chi vượt ứng')).toBeTruthy();
  });

  it('a đợt the company owes offers ONLY the phiếu chi action (AC3)', async () => {
    currentLot = mkLot(rowPositive, 150000);
    page();
    await pickLot();
    // The scope caption proves the report refetched scoped to the lot.
    await screen.findByText(/Đợt HU-QA-169/);
    // Scoped: cột = ĐÃ ỨNG phân bổ − ĐNTT đợt = 100.000 − 250.000 =
    // −150.000 ₫ (âm = công ty trả thêm, luật dấu CTO 19/11).
    await screen.findAllByText('−150.000 ₫');
    expect(screen.getByRole('button', { name: 'Lập phiếu chi' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lập phiếu thu' })).not.toBeInTheDocument();
    await waitFor(() => expect(reportApi.report).toHaveBeenCalledWith(expect.objectContaining({ reconciliationId: 7 })));
  });

  it('a đợt that owes the company offers ONLY the phiếu thu action (AC3)', async () => {
    currentLot = mkLot(rowSettled, -200000);
    page();
    await screen.findByText('NV B', { selector: 'td' });
    await pickLot();
    await screen.findByText(/Đợt HU-QA-169/);
    await screen.findAllByText('0 ₫');
    expect(screen.getByRole('button', { name: 'Lập phiếu thu' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lập phiếu chi' })).not.toBeInTheDocument();
  });

  it('a settled đợt offers no action at all', async () => {
    currentLot = mkLot(rowPositive, 0);
    page();
    await pickLot();
    await screen.findByText(/Đợt HU-QA-169/);
    expect(screen.queryByRole('button', { name: 'Lập phiếu chi' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Lập phiếu thu' })).not.toBeInTheDocument();
  });

  it('Lập phiếu chi loads the đợt entries and opens the voucher drawer; Lập phiếu thu opens the refund drawer', { timeout: 15000 }, async () => {
    currentLot = mkLot(rowPositive, 150000);
    const first = page();
    await pickLot();
    await screen.findByText(/Đợt HU-QA-169/);
    fireEvent.click(await screen.findByRole('button', { name: 'Lập phiếu chi' }));
    expect(await screen.findByTestId('chi-drawer')).toBeTruthy();
    expect(expenseApi.get).toHaveBeenCalledWith({ sourceKind: 'OPS', sourceId: 11, expectedVersion: 3 });
    first.unmount();

    currentLot = mkLot(rowSettled, -200000);
    page();
    await screen.findByText('NV B', { selector: 'td' });
    await pickLot();
    await screen.findByText(/Đợt HU-QA-169/);
    fireEvent.click(await screen.findByRole('button', { name: 'Lập phiếu thu' }));
    expect(await screen.findByTestId('thu-drawer')).toBeTruthy();
  });

  // Card 20260928_168 AC4 — the Sổ quỹ's TÀI KHOẢN OPS row links here with
  // the same period and staff, so the converged number's phiếu flow starts
  // pre-scoped ("cùng một bộ lọc").
  it('seeds the staff and period from the URL (card 168 AC4)', async () => {
    const seededView = page('/accounting/hoan-ung?opsUserId=5&from=2026-09-01&to=2026-09-30');
    await screen.findByText('NV A', { selector: 'td' });
    await waitFor(() => expect(screen.queryByText('NV B', { selector: 'td' })).not.toBeInTheDocument());
    await waitFor(() => expect(reportApi.report).toHaveBeenCalledWith(expect.objectContaining({
      opsUserId: 5, from: '2026-09-01', to: '2026-09-30',
    })));
    seededView.unmount();
    // Garbage params never seed filters.
    reportApi.report.mockClear();
    page('/accounting/hoan-ung?opsUserId=abc&from=lộ-trở');
    await screen.findByText('NV A', { selector: 'td' });
    await waitFor(() => expect(reportApi.report).toHaveBeenCalledWith(expect.objectContaining({
      opsUserId: undefined, from: undefined, to: undefined,
    })));
  });
});

// ── SIL-728 — "Xác nhận hoàn ứng" staff-level trên dòng ────────────────────
// A negative WALLET balance (outstandingSigned < 0) rides the advance-recovery
// drawer (bút toán Quỹ công ty + Idempotency-Key). A DƯƠNG row (cá nhân còn
// nắm tiền đã ứng — luật dấu CTO 19/11; dưới luật cũ đây là row âm) opens the
// SAME "Lập phiếu hoàn ứng" dialog the /advances tab uses, prefilled with the
// row's staff — the legacy settlement phiếu family the advance requests settle
// through. Under the CTO law the column IS the wallet authority, so the old
// 'report-âm + wallet settled' mismatch cannot fork anymore (khớp 100%).
// Role law mirrors /advances (SIL-487): ADMIN/ACCOUNTANT create, MANAGER reads.
const rowDeficit: OpsReconciliationReportRow = {
  staffId: 12, staffName: 'Vũ Đình Cường', dntt: 0, advanced: 4300000, advancedRecorded: 4300000, remaining: 0,
  remainingSigned: -4300000, outstandingSigned: -4300000, needsCollection: false,
  direction: 'CTY_THANH_TOAN_HOAN_UNG', note: 'Công ty trả thêm phần chi vượt ứng',
  recordedTotal: 700000, dnttTotal: 5000000, returnedTotal: 0, settledTotal: 0, paidOutTotal: 0,
};
const rowHoldsMoney: OpsReconciliationReportRow = {
  staffId: 8, staffName: 'Vũ Đình Cường', dntt: 700000, advanced: 5000000, advancedRecorded: 5000000, remaining: 4300000,
  remainingSigned: 4300000, outstandingSigned: 4300000, needsCollection: true,
  direction: 'CTY_YEU_CAU_THU_TIEN_UNG', note: 'Đề nghị thu tiền ứng',
  recordedTotal: 5000000, dnttTotal: 700000, returnedTotal: 0, settledTotal: 0, paidOutTotal: 0,
};

describe('OpsReconciliationReportPage — Lập phiếu hoàn ứng (SIL-728)', () => {
  beforeEach(() => {
    authState.role = 'ACCOUNTANT';
    forwarderApi.balances.mockReset().mockReturnValue({
      items: [{ forwarderId: 8, name: 'Vũ Đình Cường', outstanding: '0' }],
    });
    forwarderApi.eligibility.mockReset().mockReturnValue({
      data: { advances: [], expenses: [] }, isPending: false, isError: false, error: null,
    });
  });

  it('a wallet-deficit row offers BOTH actions: recovery drawer AND the settlement phiếu with signed prefill', async () => {
    reportApi.report.mockResolvedValue({
      from: TODAY, to: TODAY, rows: [rowDeficit],
      totals: { dntt: 0, advanced: 4300000, advancedRecorded: 4300000, remaining: 0, remainingSigned: -4300000 },
    });
    // CR-011: the settlement dialog needs the row's staff in the balances list
    // to preselect the radio.
    forwarderApi.balances.mockReturnValue({
      items: [{ forwarderId: 12, name: 'Vũ Đình Cường', outstanding: '0' }],
    });
    page();
    await screen.findByText('Vũ Đình Cường', { selector: 'td' });
    const deficitRow = screen.getByText('Vũ Đình Cường', { selector: 'td' }).closest('tr')!;
    // CR-011 Task 2.1: a negative row carries BOTH buttons — the settlement
    // phiếu (exact accessible name) and the SIL-728 recovery (distinguished
    // by its aria-label).
    expect(within(deficitRow).getAllByRole('button', { name: /Lập phiếu hoàn ứng/ }).length).toBe(2);
    // Recovery keeps handing the drawer the deficit (bút toán Quỹ công ty).
    fireEvent.click(within(deficitRow).getByRole('button', { name: 'Lập phiếu hoàn ứng — thu hồi chênh lệch' }));
    expect(await screen.findByTestId('recovery-drawer')).toBeTruthy();
    expect(drawerCapture.last?.recovery).toMatchObject({ opsUserId: 12, staffName: 'Vũ Đình Cường', deficit: 4300000 });
    // The settlement phiếu opens with the row's SIGNED remaining prefilled
    // (−4.300.000 — công ty trả thêm; the input accepts negatives). SIL-1056:
    // a negative money line reads as Tiền công ty chi bù, not Hoàn lại (cấn trừ).
    fireEvent.click(within(deficitRow).getByRole('button', { name: 'Lập phiếu hoàn ứng' }));
    expect(await screen.findByRole('dialog', { name: 'Lập phiếu hoàn ứng cho nhân viên' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /Vũ Đình Cường/ })).toBeChecked();
    expect(screen.getByText('Tiền công ty chi bù')).toBeTruthy();
    // SIL-1056 bounce #4 — direction-locked box reads the MAGNITUDE; the
    // label carries the direction, the payload carries the signed value.
    expect((screen.getByLabelText('Tiền công ty chi bù') as HTMLInputElement).value).toBe('4.300.000');
  });

  it('a DƯƠNG row (cá nhân còn nắm tiền) opens the settlement dialog prefilled with staff + signed remaining', async () => {
    // CR-011: EVERY non-zero row opens the settlement phiếu — a DƯƠNG row
    // prefills the positive remaining (cá nhân hoàn lại); recovery never
    // fires (ví không âm) so this row carries ONE button.
    reportApi.report.mockResolvedValue({
      from: TODAY, to: TODAY, rows: [rowHoldsMoney],
      totals: { dntt: 700000, advanced: 5000000, advancedRecorded: 5000000, remaining: 4300000, remainingSigned: 4300000 },
    });
    page();
    await screen.findByText('Vũ Đình Cường', { selector: 'td' });
    const heldRow = screen.getByText('Vũ Đình Cường', { selector: 'td' }).closest('tr')!;
    expect(within(heldRow).getAllByRole('button', { name: /Lập phiếu hoàn ứng/ }).length).toBe(1);
    fireEvent.click(within(heldRow).getByRole('button', { name: 'Lập phiếu hoàn ứng' }));
    const dialog = await screen.findByRole('dialog', { name: 'Lập phiếu hoàn ứng cho nhân viên' });
    expect(dialog).toBeTruthy();
    expect(forwarderApi.eligibility).toHaveBeenCalledWith(8);
    // The row's staff arrives PRESELECTED — one click from the phiếu.
    expect(screen.getByRole('radio', { name: /Vũ Đình Cường/ })).toBeChecked();
    // The row's signed remaining prefills "Hoàn lại (cấn trừ)" (+4.300.000).
    expect((screen.getByLabelText('Hoàn lại (cấn trừ)') as HTMLInputElement).value).toBe('4.300.000');
    // The drawer the backend would refuse is NOT opened.
    expect(screen.queryByTestId('recovery-drawer')).not.toBeInTheDocument();
  });

  it('a zero row offers no row action and reads neutral', async () => {
    reportApi.report.mockResolvedValue({
      from: TODAY, to: TODAY, rows: [rowSettled],
      totals: { dntt: 120000, advanced: 120000, advancedRecorded: 120000, remaining: 0, remainingSigned: 0 },
    });
    page();
    await screen.findByText('NV B', { selector: 'td' });
    const settledRow = screen.getByText('NV B', { selector: 'td' }).closest('tr')!;
    // Row-scoped (SIL-827): the header button legitimately exists for
    // ACCOUNTANT — the zero row itself offers nothing.
    expect(within(settledRow).queryByRole('button', { name: 'Lập phiếu hoàn ứng' })).not.toBeInTheDocument();
    expect(screen.getByText('Không còn chênh lệch')).toBeTruthy();
  });

  it('MANAGER reads the report but never sees the settlement affordance', async () => {
    authState.role = 'MANAGER';
    reportApi.report.mockResolvedValue({
      from: TODAY, to: TODAY, rows: [rowHoldsMoney],
      totals: { dntt: 700000, advanced: 5000000, advancedRecorded: 5000000, remaining: 4300000, remainingSigned: 4300000 },
    });
    page();
    await screen.findByText('Vũ Đình Cường', { selector: 'td' });
    expect(screen.queryByRole('button', { name: 'Lập phiếu hoàn ứng' })).not.toBeInTheDocument();
  });
});

// ── SIL-827 — nút [Lập phiếu hoàn ứng] trên CHÍNH tab Báo cáo ───────────────
// SIL-728 AC1: the button lives on BOTH surfaces — the Phiếu hoàn ứng tab has
// had the header button since SIL-487, this tab only had row actions. Same
// role law (ADMIN/ACCOUNTANT create; MANAGER reads), same dialog, opened with
// NO preselected staff (the accountant picks the nhân viên themselves).
describe('OpsReconciliationReportPage — nút Lập phiếu hoàn ứng trên tab Báo cáo (SIL-827)', () => {
  beforeEach(() => {
    authState.role = 'ACCOUNTANT';
    forwarderApi.balances.mockReset().mockReturnValue({
      items: [{ forwarderId: 5, name: 'NV A', outstanding: '150000' }],
    });
    forwarderApi.eligibility.mockReset().mockReturnValue({
      data: { advances: [], expenses: [] }, isPending: false, isError: false, error: null,
    });
  });

  it('ACCOUNTANT sees the header button beside the filters and it opens the settlement dialog with no staff preselected', async () => {
    const { container } = page();
    await screen.findByText('NV A', { selector: 'td' });
    // Luật dấu CTO 19/11: row DƯƠNG giờ cũng có nút row-level cùng tên —
    // bấm nút HEADER phải scope vào filter bar, không getByRole toàn trang.
    const bar = container.querySelector('.list-filter-bar') as HTMLElement;
    const headerButton = within(bar).getByRole('button', { name: 'Lập phiếu hoàn ứng' });
    expect(headerButton.className).toContain('btn--primary');
    fireEvent.click(headerButton);
    const dialog = await screen.findByRole('dialog', { name: 'Lập phiếu hoàn ứng cho nhân viên' });
    expect(dialog).toBeTruthy();
    // No row was clicked: eligibility runs against null (no preselected
    // staff) — the accountant picks the nhân viên inside the dialog.
    expect(forwarderApi.eligibility).toHaveBeenCalledWith(null);
    expect(forwarderApi.eligibility).not.toHaveBeenCalledWith(expect.any(Number));
  });

  it('MANAGER never sees the header button (SIL-487 read-only law)', async () => {
    authState.role = 'MANAGER';
    page();
    await screen.findByText('NV A', { selector: 'td' });
    expect(screen.queryByRole('button', { name: 'Lập phiếu hoàn ứng' })).not.toBeInTheDocument();
  });
});

// ── SIL-839 — SỐ TIỀN ĐÃ ỨNG khớp 100% giữa /advances và Quỹ cá nhân ────────
// The exact QA repro (CR-008 Task 1.2): the staff's held advances net to 0
// through the legacy settlement phiếu, but the gross (Đã ghi nhận)
// disbursements exist — Quỹ cá nhân (/accounting/hoan-ung) shows 320.000₫
// while this tab's rail + column read the netted field and showed 0₫. Both
// surfaces now read ONE shared backend number: advancedRecorded.
describe('OpsReconciliationReportPage — ĐÃ ỨNG đọc số GỐC đã ghi nhận (SIL-839)', () => {
  it('the rail total and the row column show the recorded disbursements, not the netted held', async () => {
    // advanced = 0 (fully netted by legacy settlements) — the old display
    // read this field and rendered 0₫ everywhere.
    reportApi.report.mockResolvedValue({
      from: TODAY, to: TODAY,
      rows: [{ ...rowPositive, advanced: 0, advancedRecorded: 320000, dntt: 250000, remainingSigned: 250000, outstandingSigned: 250000 }],
      totals: { dntt: 250000, advanced: 0, advancedRecorded: 320000, remaining: 0, remainingSigned: 250000 },
    });
    page();
    await screen.findByText('NV A', { selector: 'td' });
    // Rail: 'Tổng số tiền đã ứng' = the recorded gross — the SAME number the
    // Quỹ cá nhân table renders for this staff (khớp 100%).
    const rail = screen.getByText('Tổng số tiền đã ứng').closest('div,li,section') ?? document.body;
    expect(rail.textContent).toContain('320.000 ₫');
    // Row column 'Số tiền đã ứng' = the same shared field.
    const row = screen.getByText('NV A', { selector: 'td' }).closest('tr')!;
    expect(row.querySelector('td[data-label="Số tiền đã ứng"] .money')?.textContent).toBe('320.000 ₫');
  });
});

// ── SIL-1056 QA bounce 26/11 — drill-down (KB K2.117) + nút tự ẩn ───────────
// The 'Còn phải hoàn ứng' cell opens the transaction list that composes it,
// and the footer pins the groups' sum against the clicked cell; a settled
// row (remainingSigned 0) offers NO row action — đủ số dư → 0đ + tự ẩn nút,
// kể cả khi the wallet authority still shows an old deficit.
const rowSettledWithWalletDeficit: OpsReconciliationReportRow = {
  staffId: 13, staffName: 'NV Đã Tất Toán', dntt: 1790000, advanced: 25000000, advancedRecorded: 25000000,
  remaining: 0, remainingSigned: 0, outstandingSigned: -123000, needsCollection: false,
  direction: 'KHONG_CON_GI', note: 'Không còn chênh lệch',
  recordedTotal: 25000000, dnttTotal: 1790000, returnedTotal: 0, settledTotal: 23210000, paidOutTotal: 0,
};

describe('OpsReconciliationReportPage — drill-down Còn phải hoàn ứng (SIL-1056 bounce #3)', () => {
  beforeEach(() => {
    authState.role = 'ACCOUNTANT';
    forwarderApi.balances.mockReset().mockReturnValue({ items: [] });
    forwarderApi.eligibility.mockReset().mockReturnValue({
      data: { advances: [], expenses: [] }, isPending: false, isError: false, error: null,
    });
    reportApi.drillDown.mockReset();
  });

  it('the cell opens the transaction list and pins the khớp against the clicked value', async () => {
    reportApi.report.mockResolvedValue({
      from: TODAY, to: TODAY, rows: [rowSettled],
      totals: { dntt: 120000, advanced: 120000, advancedRecorded: 120000, remaining: 0, remainingSigned: 0 },
    });
    reportApi.drillDown.mockResolvedValue({
      staffId: 6, staffName: 'NV B', law: 'CANONICAL',
      groups: {
        recorded: { label: 'Tổng đã ứng', items: [{ id: 1, code: null, label: 'Tạm ứng chi phí cont', date: '2026-09-01', amount: 120000 }], total: 120000 },
        dntt: { label: 'Tổng ĐNTT', items: [{ id: 2, code: null, label: 'Phí nâng', date: '2026-09-02', amount: 120000 }], total: 120000 },
        returned: { label: 'Đã nộp lại', items: [], total: 0 },
        settled: { label: 'Đã tất toán qua phiếu', items: [{ id: 3, code: 'PT-2611-0011', label: 'Phiếu hoàn ứng', date: '2026-09-03', amount: 0 }], total: 0 },
        paidOut: { label: 'Đã chi tiền mặt (phiếu chi)', items: [], total: 0 },
      },
      signedBalance: 0,
    });
    page();
    await screen.findByText('NV B', { selector: 'td' });
    fireEvent.click(screen.getByRole('button', { name: 'Xem giao dịch tạo nên Còn phải hoàn ứng của NV B' }));
    expect(await screen.findByRole('dialog', { name: 'Chi tiết Còn phải hoàn ứng của NV B' })).toBeTruthy();
    expect(reportApi.drillDown).toHaveBeenCalledWith({ opsUserId: 6, reconciliationId: undefined });
    expect(await screen.findByText(/PT-2611-0011/)).toBeTruthy();
    expect(screen.getAllByText(/120\.000 ₫/).length).toBeGreaterThan(0);
    expect(screen.getByText('Khớp số trên bảng.')).toBeTruthy();
    // Empty groups never render — only groups with transactions.
    expect(screen.queryByText('Đã nộp lại')).not.toBeInTheDocument();
  });

  it('a settled row (remainingSigned 0, wallet still negative) offers NO row action — đủ số dư tự ẩn nút', async () => {
    reportApi.report.mockResolvedValue({
      from: TODAY, to: TODAY, rows: [rowSettledWithWalletDeficit],
      totals: { dntt: 1790000, advanced: 25000000, advancedRecorded: 25000000, remaining: 0, remainingSigned: 0 },
    });
    page();
    await screen.findByText('NV Đã Tất Toán', { selector: 'td' });
    const row = screen.getByText('NV Đã Tất Toán', { selector: 'td' }).closest('tr')!;
    expect(within(row).queryByRole('button', { name: 'Lập phiếu hoàn ứng' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Lập phiếu hoàn ứng — thu hồi chênh lệch' })).not.toBeInTheDocument();
    // The drill-down STAYS available — the number still opens its transactions.
    expect(within(row).getByRole('button', { name: 'Xem giao dịch tạo nên Còn phải hoàn ứng của NV Đã Tất Toán' })).toBeTruthy();
  });
});

describe('OpsReconciliationReportPage — tiêu đề cột thao tác (SIL-1275)', () => {
  it('cột thao tác mang text tiêu đề hữu hình "Thao tác", không phải ô trống chỉ có aria-label (khoảng trống 193px — QA 28/11)', async () => {
    page();
    // The table renders only once rows exist (hasRows) — wait for it, then
    // assert VISIBLE text, not an accessible-name-only cell: the old markup
    // named the column for AT but left a blank 193px header gap on screen.
    await screen.findByRole('table');
    expect(screen.getByText('Thao tác')).toBeInTheDocument();
  });
});
