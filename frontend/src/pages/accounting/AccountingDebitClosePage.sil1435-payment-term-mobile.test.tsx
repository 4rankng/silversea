// SIL-1435 (SS29-007) — /accounting/chot-debit, cảnh báo "Chưa xác định hạn
// thanh toán" (K2.45) phải đọc được trên THẺ mobile của lô R3K-J3: QA 29/11
// build 3668241e thấy thẻ lô KHÔNG hiện lý do — cảnh báo chỉ nằm trong bảng
// desktop đang ẩn (div.debit-board__wrap.ledger-desktop, display:none).
// Phần "(#42)" + disclosure đã fix tại c7b0bd21 (SIL-1424) — stale-build
// bounce, không viết lại; case testplan/cases/case-SIL-1435-payment-term-mobile-card.md.
// Pin:
//  - lý do + tên NCC hiện TRỰC TIẾP trên mặt thẻ (không cần mở 'Chi tiết');
//  - hướng dẫn khôi phục sau disclosure "Hướng dẫn khôi phục" (cùng pill desktop);
//  - cảnh báo không lặp khi mở fold 'Chi tiết' (fact Phương tiện hết mang pill);
//  - tên NCC dài ở cỡ caption 11–12px wrap trọn vẹn, không '(#' trong lý do;
//  - không cảnh báo → thẻ im lặng; bảng desktop giữ nguyên pill.
import { fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { listBoard, listRounds, getBootstrap, setRates } = vi.hoisted(() => ({
  listBoard: vi.fn(),
  listRounds: vi.fn(),
  getBootstrap: vi.fn(),
  setRates: vi.fn(),
}));

vi.mock('../../api/accountingDebitClient', () => ({
  listAccountingDebitBoard: listBoard,
  confirmRateAdjustments: vi.fn(),
  withdrawRateAdjustments: vi.fn(),
  listSettlementRounds: listRounds,
  createSettlementRound: vi.fn(),
  setDebitExternalCost: vi.fn(),
  setDebitRateOverrides: setRates,
  reconcileAndHideDebitLots: vi.fn(),
  unreconcileDebitLots: vi.fn(),
  DEBIT_SETTLEMENT_ROUNDS_KEY: ['accounting-debit-settlement-rounds'],
}));
vi.mock('../../api/shipmentDebit', () => ({
  createDebitNoteBatch: vi.fn(),
  exportDebitNoteFile: vi.fn(),
  lockShipmentCost: vi.fn(),
}));
vi.mock('../../api/dispatchPlanningClient', () => ({
  updateLclTruck: vi.fn(),
  mergeLclRevGroup: vi.fn(),
}));
vi.mock('../../api/tripClient', () => ({
  tripClient: { getBootstrap },
}));

import AccountingDebitClosePage from './AccountingDebitClosePage';
import { ToastProvider } from '../../components/shared/Toast';
import type { AccountingDebitBoardRow } from '../../api/accountingDebitClient';

/** QA R3K-J3 reason, long supplier name ≥ 40 ký tự (theo AC case). */
const REASON = 'Chưa xác định hạn thanh toán: nhà cung cấp liên kết đã bị xóa ("CONG TY QA4B NHA THAU TEST").';

const row = (overrides: Partial<AccountingDebitBoardRow> = {}): AccountingDebitBoardRow => ({
  shipmentId: 1221,
  code: 'SHP-26-1221',
  customerName: 'Long Minh',
  customerId: 11,
  carrierKeys: ['QA4B-NT01'],
  ngay: '2026-11-02',
  billOrBooking: 'RTAU2001055',
  containers: ['RTAU2001055 · 20DC'],
  phanXe: ['QA4B-NT01'],
  lcl: null,
  thu: { cuocThu: '100000', lachHuyen: null, phuPs: null, phatSinhCus: null, tongThu: '100000' },
  tra: { cuocTraDv: '50000', lachHuyenDv: null, phatSinhDv: null, tong1: '50000', phiRu: null },
  chiPhiNgoai: null,
  debitHiddenAt: null,
  loiNhuan: '50000',
  ghiChu: null,
  adjustment: { status: 'NONE', requestId: null, requestedAt: null, confirmedAt: null },
  costLockedAt: null,
  paymentTermWarning: REASON,
  ...overrides,
});

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/accounting/chot-debit']}>
      <ToastProvider>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <AccountingDebitClosePage />
        </QueryClientProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
}

const originalMatchMedia = window.matchMedia;
/** jsdom has no matchMedia — the phone-card list mounts only under 640px. */
const phoneMedia = () => {
  window.matchMedia = (media): MediaQueryList => ({
    media, matches: media === '(max-width: 640px)', onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
  });
};

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 100, y: 200, width: 280, height: 34 }));
  listRounds.mockResolvedValue({ items: [] });
  getBootstrap.mockResolvedValue({ trucks: [] });
  listBoard.mockResolvedValue({ items: [row()], total: 1 });
});
afterEach(() => {
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

describe('SIL-1435 — lý do hạn thanh toán trên THẺ mobile của lô (K2.45)', () => {
  it("lý do hiện trên mặt thẻ — không cần mở 'Chi tiết'", async () => {
    phoneMedia();
    renderPage();
    const card = await screen.findByRole('article', { name: 'RTAU2001055' });
    const pill = within(card).getByRole('status').closest('.debit-carrier-warning');
    expect(pill).toBeTruthy();
    // Face fact — the pill never lives inside the folded details.
    expect(pill!.closest('details')).toBeNull();
    expect(within(card).getByText('Hạn thanh toán')).toBeTruthy();
    // Pin a — the face carries the reason AND the supplier name, readable
    // without opening the fold.
    const faceText = within(card).getByRole('status').textContent ?? '';
    expect(faceText).toMatch(/Chưa xác định hạn thanh toán/);
    expect(faceText).toContain('CONG TY QA4B NHA THAU TEST');
    // The reason is the server sentence, verbatim — no internal row id.
    expect(within(card).getByRole('status').textContent).toBe(REASON);
    expect(within(card).getByRole('status').textContent).not.toContain('(#');
    // Pin c (KB Ch.1 1.4.3) — NO internal id "(#42)"-style row key anywhere
    // in the warning, recovery guidance included.
    expect(pill!.textContent ?? '').not.toMatch(/\(#\d+\)/);
  });

  it('hướng dẫn khôi phục nằm sau disclosure "Hướng dẫn khôi phục"', async () => {
    phoneMedia();
    renderPage();
    const card = await screen.findByRole('article', { name: 'RTAU2001055' });
    const pill = within(card).getByRole('status').closest('.debit-carrier-warning')!;
    const recovery = pill.querySelector('.debit-carrier-warning__recovery');
    expect(recovery?.querySelector('summary')?.textContent).toBe('Hướng dẫn khôi phục');
    expect(recovery?.textContent).toContain('gắn lại liên kết NCC cho nhà xe');
    // Closed by default — the warning itself stays one readable line.
    expect(recovery!.hasAttribute('open')).toBe(false);
    // Keyboard-accessible: a NATIVE details/summary disclosure (browser Tab +
    // Enter/Space semantics), focusable and activatable — never a div/button
    // that would need its own key handling to open.
    expect(recovery!.tagName).toBe('DETAILS');
    const summary = recovery!.querySelector('summary')!;
    expect(summary.getAttribute('tabindex')).not.toBe('-1');
    expect(summary.getAttribute('aria-hidden')).toBeNull();
    expect(summary.hasAttribute('hidden')).toBe(false);
    summary.focus();
    expect(document.activeElement).toBe(summary);
    fireEvent.click(summary);
    expect(recovery!.hasAttribute('open')).toBe(true);
  });

  it("cảnh báo không lặp khi mở fold 'Chi tiết' — fact Phương tiện hết mang pill", async () => {
    phoneMedia();
    renderPage();
    const card = await screen.findByRole('article', { name: 'RTAU2001055' });
    const foldSummary = within(card).getByText('Chi tiết');
    fireEvent.click(foldSummary);
    expect(within(card).getAllByText(REASON)).toHaveLength(1);
    const fold = foldSummary.closest('details')!;
    expect(within(fold).queryByText(REASON)).toBeNull();
  });

  it('tên NCC dài wrap trọn vẹn ở cỡ caption 11–12px — không cắt chữ', async () => {
    // AC ≥ 40 ký tự: a real long supplier name stresses multi-line wrap; the
    // QA-repro 26-char name above stays the repro pins' fixture.
    const longReason = 'Chưa xác định hạn thanh toán: nhà cung cấp liên kết đã bị xóa ("CONG TY TNHH VAN TAI XUAT NHAP KHAU PHUONG DONG VIET NAM").';
    listBoard.mockResolvedValue({ items: [row({ paymentTermWarning: longReason })], total: 1 });
    phoneMedia();
    renderPage();
    const card = await screen.findByRole('article', { name: 'RTAU2001055' });
    // Full name present, unbroken in the DOM (wrap is a CSS concern; the pin
    // below proves the pill never clips).
    expect(within(card).getByText(/CONG TY TNHH VAN TAI XUAT NHAP KHAU PHUONG DONG VIET NAM/)).toBeTruthy();
    const css = readFileSync(resolve(process.cwd(), 'src/pages/accounting/AccountingDebitClosePage.css'), 'utf8');
    const pill = css.match(/\.debit-carrier-warning\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(pill).toMatch(/font-size:\s*var\(--text-caption-size\)/);
    expect(pill).toMatch(/white-space:\s*normal/);
    expect(pill).toMatch(/overflow-wrap:\s*anywhere/);
    expect(pill).toMatch(/max-width:\s*100%/);
    // Anti-clip half: none of the classic clipping regressions may ever ride
    // this pill (ellipsis, hidden overflow, nowrap, line clamp).
    expect(pill).not.toMatch(/text-overflow|overflow:\s*hidden|white-space:\s*nowrap|line-clamp/);
  });

  it('không cảnh báo → thẻ im lặng (không fact trống)', async () => {
    listBoard.mockResolvedValue({ items: [row({ paymentTermWarning: null })], total: 1 });
    phoneMedia();
    renderPage();
    const card = await screen.findByRole('article', { name: 'RTAU2001055' });
    expect(within(card).queryByText('Hạn thanh toán')).toBeNull();
    expect(within(card).queryByText(/Chưa xác định hạn thanh toán/)).toBeNull();
  });

  it('bảng desktop giữ nguyên pill trong ô Phương tiện (không regress)', async () => {
    renderPage();
    await screen.findByText('RTAU2001055');
    const lotRow = document.querySelector('table.debit-board tbody tr') as HTMLElement;
    const pill = within(lotRow).getByRole('status').closest('.debit-carrier-warning');
    expect(pill).toBeTruthy();
    expect(within(lotRow).getByRole('status').textContent).toBe(REASON);
    // Desktop keeps the SIL-1424 law too — never an internal row id.
    expect(pill!.textContent ?? '').not.toMatch(/\(#\d+\)/);
  });
});
