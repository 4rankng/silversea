import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import { MonthlyProductivityView } from './MonthlyProductivityView';

const { getMonthly, getMonthlyExportBlob } = vi.hoisted(() => ({
  getMonthly: vi.fn(),
  getMonthlyExportBlob: vi.fn(),
}));
const toast = vi.hoisted(() => vi.fn());

vi.mock('../../api/fleetProductivityClient', () => ({
  fleetProductivityClient: { getMonthly, getMonthlyExportBlob },
}));
vi.mock('../../components/shared/Toast', () => ({ useToast: () => ({ toast }) }));

const monthly = {
  trucks: [{
    truckId: 9,
    licensePlate: '15C-123.45',
    driverName: 'Nguyễn Văn An',
    breakdown: {
      totalTrips: 2,
      kepTrips: 0,
      pctKep: 0,
      ketHopTrips: 0,
      pctKetHop: 0,
      layLeTrips: 0,
      pctLayLe: 0,
      donTrips: 0,
      pctDon: 0,
      highEfficiencyPct: 50,
    },
  }],
  activeInternalTrucks: 1,
  totalInternalTrucks: 1,
  fleetBreakdown: {
    totalTrips: 2,
    highEfficiencyPct: 50,
    pctKep: 0,
    kepTrips: 0,
    pctKetHop: 0,
    ketHopTrips: 0,
    pctLayLe: 0,
    layLeTrips: 0,
    pctDon: 0,
    donTrips: 0,
  },
};

function renderView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MonthlyProductivityView />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  toast.mockReset();
  (URL as unknown as { createObjectURL: unknown }).createObjectURL = vi.fn(() => 'blob:mock');
  (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn();
});

// Card 367 law pin (docs/design-guidelines.md §2026-10-05): a 4xx business
// refusal renders the API's error message verbatim — never copy that hides it.
describe('MonthlyProductivityView export errors surface the API reason', () => {
  it('a 4xx export refusal shows the backend message, not the generic retry hint', async () => {
    getMonthly.mockResolvedValue(monthly);
    getMonthlyExportBlob.mockRejectedValueOnce(
      new ApiError(400, { error: 'Năm báo cáo không hợp lệ' }, 'Năm báo cáo không hợp lệ'),
    );
    renderView();

    // The export button renders disabled while the monthly query loads —
    // wait for the data KPIs before clicking, or the click is a no-op.
    await screen.findByText('Sản lượng');
    fireEvent.click(screen.getByRole('button', { name: 'Xuất Excel (theo tháng)' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Năm báo cáo không hợp lệ');
    expect(screen.queryByText(/Không xuất được báo cáo năng suất/)).toBeNull();
  });

  it('a non-API failure keeps the generic fallback (no raw error leak)', async () => {
    getMonthly.mockResolvedValue(monthly);
    getMonthlyExportBlob.mockRejectedValueOnce(new Error('network unavailable'));
    renderView();

    await screen.findByText('Sản lượng');
    fireEvent.click(screen.getByRole('button', { name: 'Xuất Excel (theo tháng)' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Không xuất được báo cáo năng suất. Vui lòng thử lại.');
  });
});

// Card 20261006_391 — the monthly export reported failures but stayed silent
// on the happy path: no busy label, no success toast. Same export contract as
// FinancePage (QA PASSED 06/10).
describe('MonthlyProductivityView export success feedback (card 20261006_391)', () => {
  it('shows a busy label while building the xlsx and toasts success when the download starts', async () => {
    getMonthly.mockResolvedValue(monthly);
    let resolveBlob: (b: Blob) => void = () => {};
    getMonthlyExportBlob.mockImplementationOnce(
      () => new Promise<Blob>((resolve) => { resolveBlob = resolve; }),
    );
    renderView();

    await screen.findByText('Sản lượng');
    fireEvent.click(screen.getByRole('button', { name: 'Xuất Excel (theo tháng)' }));
    expect(screen.getByRole('button', { name: 'Đang xuất…' })).toBeTruthy();

    resolveBlob(new Blob(['bc']));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Xuất Excel (theo tháng)' })).toBeTruthy());
    expect(toast).toHaveBeenCalledWith({ kind: 'success', message: 'Đã xuất báo cáo năng suất xe ra tệp Excel.' });
  });
});

// QA 29 Nov 006 REP-02 — the workbook must match the filtered screen: the
// selected tractor rides the export call; 'Tất cả xe nội bộ' restores the
// fleet-wide export.
describe('MonthlyProductivityView export respects the selected tractor', () => {
  it('wires the selected tractor into the export call (source pin — UuiSelectField is react-aria, not scriptably a native select)', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'src/features/fleet-productivity/MonthlyProductivityView.tsx'),
      'utf8',
    );
    expect(src).toMatch(
      /getMonthlyExportBlob\(\s*monthlyYear,\s*monthlyMonth,\s*monthlyTruckId \? Number\(monthlyTruckId\) : undefined\s*\)/,
    );
  });

  it('exports fleet-wide when no tractor is selected', async () => {
    getMonthly.mockResolvedValue(monthly);
    getMonthlyExportBlob.mockResolvedValueOnce(new Blob(['bc']));
    renderView();

    await screen.findByText('Sản lượng');
    fireEvent.click(screen.getByRole('button', { name: 'Xuất Excel (theo tháng)' }));

    // Default period = current month (1-based) — never hardcode the month;
    // a literal (2026, 11) pin went stale at the Nov→Dec rollover.
    const now = new Date();
    await waitFor(() =>
      expect(getMonthlyExportBlob).toHaveBeenLastCalledWith(now.getFullYear(), now.getMonth() + 1, undefined),
    );
  });
});

// K6.52 — thẻ "Từng xe trong 1 tháng" gồm Sản lượng · Số xe hoạt động ·
// % năng suất bình quân, kèm nút xuất bảng tính ở thẻ tháng.
describe('MonthlyProductivityView — thẻ tháng theo K6.52', () => {
  it('hiện đủ ba trường Sản lượng / Số xe hoạt động / % năng suất bình quân và nút Xuất Excel', async () => {
    getMonthly.mockResolvedValue(monthly);
    renderView();

    await screen.findByText('Sản lượng');
    expect(screen.getByText('Số xe hoạt động')).toBeTruthy();
    expect(screen.getByText('% năng suất bình quân')).toBeTruthy();
    // Nút xuất bảng tính ở thẻ tháng.
    expect(screen.getByRole('button', { name: 'Xuất Excel (theo tháng)' })).toBeTruthy();
  });
});
