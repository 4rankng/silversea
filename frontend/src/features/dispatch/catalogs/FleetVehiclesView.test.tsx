import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { TruckStatus, DriverStatus } from '@tingting/shared';
import type { Truck, Driver, Trailer } from '@tingting/shared';

const { apiGet, apiPost, apiPut, apiDelete, invalidateAllCatalogs } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
  invalidateAllCatalogs: vi.fn(async () => []),
}));

const fleetState = {
  data: { trucks: [] as Truck[], drivers: [] as Driver[] } as
    | { trucks: Truck[]; drivers: Driver[] }
    | undefined,
  isLoading: false,
  error: null as unknown,
};

vi.mock('../../../hooks/useCatalogQueries', () => ({
  useTrucksAndDrivers: () => fleetState,
  useTrailers: () => ({ data: [] as Trailer[] }),
}));

vi.mock('../../../hooks/animations', () => ({
  usePageAnimations: () => ({ rootRef: { current: null } }),
}));

vi.mock('../../../api/configClient', () => ({
  configClient: { getTrailers: vi.fn(async () => [] as Trailer[]) },
}));

vi.mock('../../../lib/api', () => ({
  api: { get: apiGet, post: apiPost, put: apiPut, delete: apiDelete },
}));

vi.mock('../../../api/keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/keys')>()),
  invalidateAllCatalogs,
}));

import { FleetVehiclesView } from './FleetVehiclesView';

const renderView = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <FleetVehiclesView />
    </QueryClientProvider>,
  );
};

const truck = (overrides: Partial<Truck> = {}): Truck => ({
  id: 1,
  licensePlate: '51H-123.45',
  trailerPlateNumber: null,
  trailerType: null,
  currentTrailerId: null,
  vehicleClass: null,
  brand: null,
  towCapacityTons: null,
  fuelLPer100kmLoaded: null,
  fuelLPer100kmEmpty: null,
  status: TruckStatus.ACTIVE,
  nextInspectionDate: null,
  insuranceExpiryDate: null,
  lastOilServiceDate: null,
  note: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
  ...overrides,
});

const driver = (overrides: Partial<Driver> = {}): Driver => ({
  id: 10,
  userId: null,
  code: null,
  name: 'Nguyễn Văn B',
  idNumber: null,
  licenseNumber: null,
  licenseExpiryDate: null,
  phone: '0901234567',
  assignedTruckId: 1,
  baseSalary: null,
  socialInsurance: null,
  bankName: null,
  bankAccount: null,
  salaryType: null,
  salaryMode: 'PER_TRIP',
  status: DriverStatus.ACTIVE,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
  ...overrides,
});

describe('FleetVehiclesView (dispatcher read-only)', () => {
  beforeEach(() => {
    fleetState.data = undefined;
    fleetState.isLoading = false;
    fleetState.error = null;
    // The view fetches the EXTERNAL_CARRIER carrier list on mount (BUG 5
    // wave); default to an empty cursor page.
    apiGet.mockReset();
    apiGet.mockResolvedValue({ items: [], nextCursor: null });
  });

  it('renders truck rows with plate, assigned driver, status', () => {
    fleetState.data = {
      trucks: [truck(), truck({ id: 2, licensePlate: '51H-999.99', status: TruckStatus.MAINTENANCE, currentTrailerId: 7 })],
      drivers: [driver()],
    };
    renderView();

    expect(screen.getByText('51H-123.45')).toBeTruthy();
    expect(screen.getByText('51H-123.45').closest('td')).toHaveAttribute('data-label', 'Biển số');
    expect(screen.getByText('51H-999.99')).toBeTruthy();
    expect(screen.getByText('Nguyễn Văn B')).toBeTruthy();
    // "Hoạt động" appears in the KPI label and the ACTIVE status pill;
    // the maintenance pill is the only exact "Bảo trì" text.
    expect(screen.getAllByText('Hoạt động').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Bảo trì')).toBeTruthy();
  });

  it('shows loading then empty states', () => {
    fleetState.isLoading = true;
    const view = renderView();
    expect(screen.getByText('Đang tải…')).toBeTruthy();

    fleetState.isLoading = false;
    fleetState.data = { trucks: [], drivers: [] };
    view.rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <FleetVehiclesView />
      </QueryClientProvider>,
    );
    expect(screen.getByText('Chưa có xe đầu kéo nào')).toBeTruthy();
  });

  it('renders delete buttons — CRUD surface', () => {
    fleetState.data = { trucks: [truck()], drivers: [driver()] };
    renderView();
    expect(screen.getAllByRole('button', { name: /xóa/i }).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /thêm xe đầu kéo/i })).toBeTruthy();
  });

  it('UI-CD-08 searches driver names and punctuation-free vehicle plates', () => {
    fleetState.data = {
      trucks: [truck({ licensePlate: '15H-052.82' })],
      drivers: [driver({ name: 'Đinh Thanh Thịnh' })],
    };
    renderView();
    const input = screen.getByRole('textbox', { name: 'Tìm biển số hoặc tài xế…' });
    for (const query of ['dinh thanh thinh', '  DINH  Thanh  thinh  ', 'thinh 15H', '15h05282']) {
      fireEvent.change(input, { target: { value: query } });
      expect(screen.getByText('15H-052.82')).toBeInTheDocument();
    }
    fireEvent.change(input, { target: { value: 'khong-co-xe' } });
    expect(screen.queryByText('15H-052.82')).not.toBeInTheDocument();
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByText('15H-052.82')).toBeInTheDocument();
  });

  it('creates a tractor through the form modal and refreshes catalogs', async () => {
    apiPost.mockReset();
    apiPost.mockResolvedValueOnce({});
    fleetState.data = { trucks: [], drivers: [] };
    renderView();

    // Header opens the modal; the modal's own submit button is exactly "Thêm xe".
    fireEvent.click(screen.getByRole('button', { name: 'Thêm xe đầu kéo' }));
    fireEvent.change(screen.getByLabelText(/biển số xe đầu kéo/i), { target: { value: '51H-777.77' } });
    fireEvent.click(screen.getByRole('button', { name: 'Thêm xe' }));

    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/trucks', expect.objectContaining({
      licensePlate: '51H-777.77',
    })));
    await waitFor(() => expect(invalidateAllCatalogs).toHaveBeenCalled());
  });

  it('renders the shared filter plane — counter and reset ride the bar, no page-local toolbar', () => {
    fleetState.data = { trucks: [truck()], drivers: [driver()] };
    const { container } = renderView();

    const bar = container.querySelector<HTMLElement>('.filter-bar.filter-bar--card.list-filter-bar');
    expect(bar).toBeTruthy();
    expect(container.querySelector('.dispatch-catalogs__toolbar')).toBeNull();
    expect(screen.getByText('1/1 xe')).toBeTruthy();

    // The carrier criterion is the bar's own item, the reset is the bar's page
    // action — the same writers, a new plane.
    expect(within(bar!).getByRole('button', { name: /Lọc theo nhà xe/ })).toBeTruthy();
    expect(within(bar!).queryByRole('button', { name: /Xóa lọc/ })).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Tìm biển số hoặc tài xế…' }), { target: { value: '51H' } });
    expect(within(bar!).getByRole('button', { name: /Xóa lọc/ })).toBeTruthy();
  });

  it('keeps filtering rows by the owning carrier', async () => {
    apiGet.mockResolvedValue({ items: [{ id: 7, name: 'Nhà xe Bảy' }], nextCursor: null });
    fleetState.data = {
      trucks: [
        truck({ id: 1, licensePlate: '51H-111.11', carrierId: 7 }),
        truck({ id: 2, licensePlate: '51H-222.22', carrierId: null }),
      ],
      drivers: [],
    };
    renderView();

    await waitFor(() => expect(apiGet).toHaveBeenCalledWith(expect.stringContaining('EXTERNAL_CARRIER')));
    fireEvent.click(screen.getByRole('button', { name: /Lọc theo nhà xe/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Nhà xe Bảy' }));

    await waitFor(() => expect(screen.queryByText('51H-222.22')).toBeNull());
    expect(screen.getByText('51H-111.11')).toBeTruthy();
    expect(screen.getByText('1/2 xe')).toBeTruthy();
  });

  it('SIL-1403 — the Phân công picker labels the unlinked same-name profile, not the linked twin', async () => {
    apiGet.mockImplementation((url: string) => {
      if (String(url).includes('resource=DRIVER')) {
        return Promise.resolve({ items: [
          { id: 10, name: 'QA UI paydriver 1128', phone: null, status: 'ACTIVE', assignedTruckId: 1, assignedTruckPlate: '15C-99284', userId: null, linked: false },
          { id: 11, name: 'QA UI paydriver 1128', phone: '0900000000', status: 'ACTIVE', assignedTruckId: null, assignedTruckPlate: null, userId: 74, linked: true },
        ], nextCursor: null });
      }
      return Promise.resolve({ items: [], nextCursor: null });
    });
    fleetState.data = {
      trucks: [truck({ licensePlate: '15C-99284' })],
      drivers: [
        driver({ name: 'QA UI paydriver 1128' }),
        driver({ id: 11, userId: 74, assignedTruckId: null, name: 'QA UI paydriver 1128' }),
      ],
    };
    renderView();

    fireEvent.click(await screen.findByRole('button', { name: 'Phân công lái xe' }));
    fireEvent.click(screen.getByRole('button', { name: /Phân công lái xe mới/ }));
    expect(await screen.findByRole('option', { name: 'QA UI paydriver 1128 — đang chạy 15C-99284 — chưa liên kết tài khoản' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'QA UI paydriver 1128' })).toBeTruthy();
  });

  it('SIL-1403 — the linked map follows the DRIVER cursor so options past the first page still get labeled', async () => {
    apiGet.mockImplementation((url: string) => {
      const target = String(url);
      if (target.includes('resource=DRIVER') && !target.includes('cursor=')) {
        // First page: a full 100-row page (the wire cap), cursor continues.
        return Promise.resolve({
          items: Array.from({ length: 100 }, (_, index) => ({
            id: 1000 + index, name: `Tài xế trang một ${index}`, phone: null, status: 'ACTIVE',
            assignedTruckId: null, assignedTruckPlate: null, userId: null, linked: false,
          })),
          nextCursor: 'PAGE2',
        });
      }
      if (target.includes('resource=DRIVER')) {
        return Promise.resolve({ items: [
          { id: 10, name: 'QA UI paydriver 1128', phone: null, status: 'ACTIVE', assignedTruckId: 1, assignedTruckPlate: '15C-99284', userId: null, linked: false },
        ], nextCursor: null });
      }
      return Promise.resolve({ items: [], nextCursor: null });
    });
    fleetState.data = {
      trucks: [truck({ licensePlate: '15C-99284' })],
      drivers: [driver({ name: 'QA UI paydriver 1128' })],
    };
    renderView();

    fireEvent.click(await screen.findByRole('button', { name: 'Phân công lái xe' }));
    fireEvent.click(screen.getByRole('button', { name: /Phân công lái xe mới/ }));
    expect(await screen.findByRole('option', { name: 'QA UI paydriver 1128 — đang chạy 15C-99284 — chưa liên kết tài khoản' })).toBeTruthy();
    expect(apiGet).toHaveBeenCalledWith(expect.stringContaining('cursor=PAGE2'));
  });

  it('SIL-1403 — every DRIVER page request stays inside the server limit cap (limit=200 got 400 and starved the whole link map)', async () => {
    apiGet.mockImplementation(() => Promise.resolve({ items: [], nextCursor: null }));
    fleetState.data = {
      trucks: [truck({ licensePlate: '15C-99284' })],
      drivers: [driver({ name: 'QA UI paydriver 1128' })],
    };
    renderView();

    fireEvent.click(await screen.findByRole('button', { name: 'Phân công lái xe' }));
    fireEvent.click(screen.getByRole('button', { name: /Phân công lái xe mới/ }));
    const driverUrls = apiGet.mock.calls
      .map((call: unknown[]) => String(call[0]))
      .filter((url: string) => url.includes('resource=DRIVER'));
    expect(driverUrls.length).toBeGreaterThan(0);
    for (const url of driverUrls) {
      // normalizeLimit(raw, 100) throws 400 outside integer 1..100.
      const limit = Number(new URLSearchParams(url.split('?')[1]).get('limit'));
      expect(Number.isInteger(limit)).toBe(true);
      expect(limit).toBeGreaterThanOrEqual(1);
      expect(limit).toBeLessThanOrEqual(100);
    }
  });
});
