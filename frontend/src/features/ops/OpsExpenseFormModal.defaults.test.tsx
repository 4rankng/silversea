// SIL-1240 (K5.34 — KB Ch.5 §5.4.5) — the Ops "Khai báo chi phí" popup shows
// the 1.000.000 default in its Số tiền cell as a HINT. QA 28/11 saw 0 right
// after picking a fee type; the law says the default is 1,000,000 — displayed
// as the published example. SIL-1370
// (OPS-02, owner ruling 29/11) supersedes the earlier "a picked type turns
// the default into the real record" limb: the untouched default is NOT data
// — it never moves the total, never opens Lưu and never saves; only an
// entered/edited amount does (typing the default value counts). SIL-1411
// surface 2 (same-day ruling) supersedes the LOOK too: a default is a
// DISPLAYED PLACEHOLDER, never data — '1.000.000' renders as the muted
// placeholder hint (not the field's value in data ink) and no amount value
// is stored until the operator types one.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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

const order: OpsOrderItem = {
  id: 8, shipmentCode: 'SHP-20260923-0028', status: 'IN_PROGRESS', tradeDirection: 'IMPORT',
  billRef: 'YMLU8923410', customerName: 'Khách hàng', routeName: 'Hải Phòng', pinned: false, pinnedAt: null,
  containerCount: 2, containerNumbers: ['TGHU1234567', 'TGHU7654321'], containerIds: [33, 44],
};

const entry = { id: 7, shipmentId: 8, shipmentCode: order.shipmentCode, billRef: order.billRef, containerNumber: null, expenseTypeCode: 'CONG_NHAN', expenseTypeName: 'Chi công nhân', requiresInvoice: false, amount: '1000000', paidAt: '2026-09-23', note: null as string | null, approvalStatus: 'RECORDED', rejectionReason: null as string | null, opsSettlementId: null as number | null, hasPhoto: false, paidById: 12, paidByName: 'Ops', createdAt: '2026-09-23T00:00:00Z', version: 1 };

async function show() {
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

function block(name: string): HTMLElement {
  return screen.getByRole('region', { name });
}

async function chooseType(blockName: string, name: string) {
  const trigger = within(block(blockName)).getByRole('button', { name: /Loại phí/ });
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

describe('ops expense form — K5.34 default amount (SIL-1240)', { timeout: 20_000 }, () => {
  it('the fresh Số tiền cell shows the 1.000.000 default as a placeholder hint — no value stored', async () => {
    await show();
    const amount = screen.getByLabelText(/Số tiền \(₫\)/) as HTMLInputElement;
    // SIL-1411 surface 2 (SIL-1370 doctrine): the default is a DISPLAYED
    // PLACEHOLDER, never data — '1.000.000' shows as the hint and the field
    // stores no amount value until the operator types one. The old pin
    // (value '1.000.000' in data ink) is superseded by the 29/11 ruling.
    expect(amount.value).toBe('');
    expect(amount.placeholder).toBe('1.000.000');
  });

  it('the default hint rides the muted placeholder ink at ≥4.5:1 — distinguishable from data ink (§2 placeholder law)', () => {
    // The hint is a native placeholder, so the global placeholder rule owns
    // its ink: the house muted token, never the --ink data ink a typed value
    // renders in and never a near-invisible grey (design-guidelines §2).
    const typography = readFileSync(resolve(process.cwd(), 'src/styles/typography.css'), 'utf8');
    expect(typography).toMatch(/:where\(input, textarea\)::placeholder\s*\{[^}]*color:\s*var\(--ink-3\)/);
    const tokens = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');
    const ink3 = tokens.match(/--ink-3:\s*(#[0-9A-Fa-f]{6})/)?.[1] ?? '';
    const surface = tokens.match(/--surface:\s*(#[0-9A-Fa-f]{6})/)?.[1] ?? '';
    expect(ink3).toBeTruthy();
    expect(surface).toBeTruthy();
    const luminance = (hex: string) => {
      const channel = (c: number) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.replace('#', '').slice(i, i + 2), 16));
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const ratio = (Math.max(luminance(ink3), luminance(surface)) + 0.05)
      / (Math.min(luminance(ink3), luminance(surface)) + 0.05);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  it('the untouched default row stays a placeholder — no premature error, footer still names the empty state', async () => {
    await show();
    // Placeholder semantics: an all-untouched row never paints the row error
    // and Lưu's footer still says nothing was filled. The footer reason only
    // renders once the catalog gate (typesReady) opens — await it.
    expect(screen.queryByText('Chọn "Loại phí".')).toBeNull();
    expect(await screen.findByText(/Chưa điền khoản chi nào/)).toBeTruthy();
  });

  it('picking the fee type keeps Lưu disabled — the untouched default is not data (SIL-1370)', async () => {
    await show();
    await chooseType('Phí không hóa đơn', 'Chi công nhân');
    const save = screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement;
    expect(save).toBeDisabled();
    // SIL-723 — the dead button names its reason; the total stays 0 ₫ because
    // the 1.000.000 default is display-only.
    expect(await screen.findByText('Chưa nhập "Số tiền" — giá trị mặc định không tính là dữ liệu.')).toBeVisible();
    expect(screen.getByText('Tổng: 0 ₫')).toBeVisible();
    expect(api.createExpense).not.toHaveBeenCalled();
  });

  it('typing the amount makes it data — even typing the default 1.000.000 opens Lưu and saves it', async () => {
    await show();
    await chooseType('Phí không hóa đơn', 'Chi công nhân');
    fireEvent.change(screen.getByLabelText(/Số tiền \(₫\)/), { target: { value: '1000000' } });
    const save = screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement;
    await waitFor(() => expect(save).toBeEnabled());
    expect(screen.getByText('Tổng: 1.000.000 ₫')).toBeVisible();
    fireEvent.submit(save.form!);
    await vi.waitFor(() => expect(api.createExpense).toHaveBeenCalledTimes(1));
    expect(api.createExpense.mock.calls[0][0]).toMatchObject({ expenseTypeCode: 'CONG_NHAN', amount: '1000000' });
  });
});
