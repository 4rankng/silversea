// SIL-1406 (id 1806) — R2 regression: Escape trong "Thêm khoản chi" mở dialog
// "Có thay đổi chưa lưu" và hộp xác nhận phải nằm TRÊN drawer, "Đóng, không
// lưu" bấm được. Red ở Build2: hộp xác nhận lọt sau drawer (surface chồng
// surface). Contract ở đây cắm đúng hình thật (Drawer KHÔNG mock) và ba khóa:
// (1) confirm là surface elevation riêng — render qua createPortal(document.body),
// ngoài mọi subtree của drawer nên overflow/transform của drawer không thể
// cắt hay đè nó; (2) z --z-confirm (350) cao hơn z --z-modal (300) của drawer
// (elevation z-60 trên z-50); (3) Escape/Đóng mở xác nhận và "Đóng, không lưu"
// đóng thật sự.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { ExpenseAccountingCatalog } from '../../api/expenseAccountingClient';
import { ExpenseCreateDrawer } from './ExpenseCreateDrawer';

const createBatch = vi.hoisted(() => vi.fn());
const tienDuong = vi.hoisted(() => vi.fn());
const chiHo = vi.hoisted(() => vi.fn());
vi.mock('../../api/expenseAccountingClient', () => ({ expenseAccountingClient: { createBatch, confirm: vi.fn() } }));
vi.mock('../../api/phoiPhieuClient', () => ({ getPhoiPhieuTienDuong: tienDuong, getPhoiPhieuChiHo: chiHo }));

const work = { tripId: 10, shipmentId: 42, shipmentCode: 'BL7', containerNumber: 'CONT7' };
const catalog = {
  staff: [{ id: 16, name: 'Driver' }], accounts: [], accountants: [],
  opsUsers: [{ id: 15, name: 'Assigned OPS' }], advances: [],
  suppliers: [{ id: 3, name: 'Nhà xe A' }], carriers: [], expenseTypes: [],
} as unknown as ExpenseAccountingCatalog;
const renderDrawer = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>{ui}</QueryClientProvider>);

function tokenValue(css: string, name: string): number {
  const raw = css.match(new RegExp(`--${name}:\\s*(\\d+)`))?.[1];
  expect(raw, `--${name} must be defined in tokens.css`).toBeTruthy();
  return Number(raw);
}

describe('SIL-1406 — dialog "Có thay đổi chưa lưu" elevation trên drawer', () => {
  it('đặt Confirm z-60 trên Drawer z-50 trên thang token', () => {
    const tokens = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8');
    const confirmCss = readFileSync(resolve(process.cwd(), 'src/components/ConfirmDialog.css'), 'utf8');
    const drawerCss = readFileSync(resolve(process.cwd(), 'src/components/Drawer.css'), 'utf8');
    expect(tokenValue(tokens, 'z-confirm')).toBeGreaterThan(tokenValue(tokens, 'z-modal'));
    expect(confirmCss).toMatch(/\.confirm-overlay\s*\{[^}]*z-index:\s*var\(--z-confirm\)/);
    expect(drawerCss).toMatch(/\.drawer\s*\{[^}]*z-index:\s*var\(--z-modal\)/);
  });

  it('Escape khi có thay đổi chưa lưu mở xác nhận NGOÀI drawer — "Đóng, không lưu" đóng được', async () => {
    createBatch.mockResolvedValue({ items: [] });
    tienDuong.mockResolvedValue({ tripId: 10, tripCode: null, rows: [], totals: { total: 0, confirmed: 0 } });
    chiHo.mockResolvedValue({ tripId: 10, tripCode: null, shipmentId: 42, ngayLayPhoi: null, trangThaiLay: null, rows: [], totals: { thu: 0, tra: 0 } });
    const onClose = vi.fn();
    renderDrawer(<ExpenseCreateDrawer work={work} catalog={catalog} onClose={onClose} />);
    const drawer = await screen.findByRole('dialog', { name: /Thêm khoản chi/ });
    fireEvent.change(screen.getByLabelText(/Tên khoản chi/), { target: { value: 'Cước nâng hạ' } });
    fireEvent.keyDown(drawer, { key: 'Escape' });

    const confirm = await screen.findByRole('dialog', { name: 'Xác nhận thao tác' });
    // (1) surface riêng: portal body, không nằm trong subtree .drawer.
    expect(confirm.closest('.drawer')).toBeNull();
    expect(document.body.contains(confirm)).toBe(true);
    expect(screen.getByText('Có thay đổi chưa lưu. Đóng mà không lưu?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // (3) nút xác nhận bấm được và đóng thật.
    fireEvent.click(screen.getByRole('button', { name: 'Đóng, không lưu' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('nút Đóng mở cùng xác nhận; "Tiếp tục nhập" giữ drawer và nội dung', async () => {
    createBatch.mockResolvedValue({ items: [] });
    tienDuong.mockResolvedValue({ tripId: 10, tripCode: null, rows: [], totals: { total: 0, confirmed: 0 } });
    chiHo.mockResolvedValue({ tripId: 10, tripCode: null, shipmentId: 42, ngayLayPhoi: null, trangThaiLay: null, rows: [], totals: { thu: 0, tra: 0 } });
    const onClose = vi.fn();
    renderDrawer(<ExpenseCreateDrawer work={work} catalog={catalog} onClose={onClose} />);
    fireEvent.change(await screen.findByLabelText(/Tên khoản chi/), { target: { value: 'Cước nâng hạ' } });
    // Header × (aria-label "Đóng") và nút footer "Đóng" cùng tên — lấy nút
    // footer (nội dung chữ) vì đó là đường close của form.
    const footerClose = [...screen.getAllByRole('button', { name: 'Đóng' })].find(button => button.textContent === 'Đóng');
    fireEvent.click(footerClose!);

    const confirm = await screen.findByRole('dialog', { name: 'Xác nhận thao tác' });
    expect(confirm.closest('.drawer')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục nhập' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Xác nhận thao tác' })).not.toBeInTheDocument());
    expect(screen.getByLabelText(/Tên khoản chi/)).toHaveValue('Cước nâng hạ');
    expect(onClose).not.toHaveBeenCalled();
  });
});
