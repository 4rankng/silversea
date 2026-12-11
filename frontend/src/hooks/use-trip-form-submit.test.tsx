import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { FuelMode, LoadingType, TripStatus } from '@tingting/shared';
import type { TripDetail } from '@tingting/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FormLeg } from './useTripFormLegs';
import type { ContainerFormRow, UseTripFormStateReturn } from './useTripFormState';

const { postMock, putMock, toastMock, upsertTripInstructionsMock } = vi.hoisted(() => ({
  postMock: vi.fn(),
  putMock: vi.fn(),
  toastMock: vi.fn(),
  upsertTripInstructionsMock: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  api: {
    post: postMock,
    put: putMock,
  },
  // Mirrors the real constructor (status, raw, message) so tests construct
  // failures exactly like the api client parses them.
  ApiError: class extends Error {
    status: number;

    raw: unknown;

    constructor(status: number, raw: unknown, message: string) {
      super(message);
      this.status = status;
      this.raw = raw;
    }
  },
}));

vi.mock('../api/tripClient', () => ({
  tripClient: {
    upsertTripInstructions: upsertTripInstructionsMock,
  },
}));

vi.mock('../components/shared/Toast', () => ({
  useToast: () => ({ toast: toastMock }),
}));

import { ApiError } from '../lib/api';
import { findInvalidLeg, useTripFormSubmit } from './use-trip-form-submit';
import { TripEditConflictError } from './tripSubmitReconcile';
import { qk } from '../api/keys';

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        {children}
      </QueryClientProvider>
    );
  };
}

function makeState(overrides: Partial<UseTripFormStateReturn> = {}): UseTripFormStateReturn {
  return {
    customerId: '11',
    setCustomerId: vi.fn(),
    routeId: '22',
    setRouteId: vi.fn(),
    truckId: '33',
    setTruckId: vi.fn(),
    trailerType: '40FT',
    setTrailerType: vi.fn(),
    driverId: '44',
    setDriverId: vi.fn(),
    cargoTypeId: '55',
    setCargoTypeId: vi.fn(),
    departureDate: '2026-08-03',
    setDepartureDate: vi.fn(),
    completedAt: '',
    setCompletedAt: vi.fn(),
    customerReference: '',
    setCustomerReference: vi.fn(),
    containerCount: '1',
    setContainerCount: vi.fn(),
    plannedContainerTypeId: '4',
    setPlannedContainerTypeId: vi.fn(),
    carrierType: 'OWN',
    setCarrierType: vi.fn(),
    vatRate: 0.1,
    setVatRate: vi.fn(),
    externalCarrierId: null,
    setExternalCarrierId: vi.fn(),
    externalFreightCost: '',
    setExternalFreightCost: vi.fn(),
    externalPlateNumber: '',
    setExternalPlateNumber: vi.fn(),
    externalDriverName: '',
    setExternalDriverName: vi.fn(),
    externalDriverPhone: '',
    setExternalDriverPhone: vi.fn(),
    fuelMode: FuelMode.AUTO,
    setFuelMode: vi.fn(),
    fuelLitersOverride: '',
    setFuelLitersOverride: vi.fn(),
    fuelSupplementLiters: '',
    setFuelSupplementLiters: vi.fn(),
    fuelSupplementReason: '',
    setFuelSupplementReason: vi.fn(),
    tollsDiscount: '',
    setTollsDiscount: vi.fn(),
    tollsAddition: '',
    setTollsAddition: vi.fn(),
    tollsStations: '',
    setTollsStations: vi.fn(),
    hasReturnCargo: false,
    setHasReturnCargo: vi.fn(),
    driverSalary: '',
    setDriverSalary: vi.fn(),
    twoPointDeliveryBonus: '',
    setTwoPointDeliveryBonus: vi.fn(),
    vehicleShiftAllowance: '',
    setVehicleShiftAllowance: vi.fn(),
    roadAllowanceOverride: '',
    setRoadAllowanceOverride: vi.fn(),
    fuelActualUnitPrice: '',
    setFuelActualUnitPrice: vi.fn(),
    fuelSupplierId: null,
    setFuelSupplierId: vi.fn(),
    customerCommission: '0',
    setCustomerCommission: vi.fn(),
    tripWageDays: '',
    setTripWageDays: vi.fn(),
    revenue: '',
    setRevenue: vi.fn(),
    revenueEmptyReturn: '',
    setRevenueEmptyReturn: vi.fn(),
    revenueCombine: '',
    setRevenueCombine: vi.fn(),
    revenueOverrideReason: '',
    setRevenueOverrideReason: vi.fn(),
    notes: '',
    setNotes: vi.fn(),
    contactName: '',
    setContactName: vi.fn(),
    contactPhone: '',
    setContactPhone: vi.fn(),
    instructionsNotes: '',
    setInstructionsNotes: vi.fn(),
    photoUrls: [],
    setPhotoUrls: vi.fn(),
    containerRows: [],
    setContainerRows: vi.fn(),
    submitting: false,
    setSubmitting: vi.fn(),
    error: '',
    setError: vi.fn(),
    resetForm: vi.fn(),
    resetToggle: 0,
    ...overrides,
  };
}

function makeExistingTrip(overrides: Partial<TripDetail> = {}): TripDetail {
  return {
    id: 6,
    version: 3,
    status: TripStatus.CREATED,
    ...overrides,
  } as TripDetail;
}

const validLegs: FormLeg[] = [{
  id: 'leg-1',
  sequence: 1,
  origin: 'Cảng Hải Phòng',
  destination: 'Kho Bắc Ninh',
  km: '120',
  loadingType: LoadingType.HANG,
}];

describe('useTripFormSubmit cargo type validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    putMock.mockImplementation(async (url: string) => {
      if (url === '/trips/6/pre-departure') return {};
      if (url === '/trips/6/containers') return { items: [] as ContainerFormRow[] };
      throw new Error(`Unexpected PUT ${url}`);
    });
    postMock.mockResolvedValue({ id: 99 });
    upsertTripInstructionsMock.mockResolvedValue(undefined);
  });

  it('allows edit-mode submit when a shipment-driven trip has no cargo type', async () => {
    const state = makeState({ cargoTypeId: '' });
    const { result } = renderHook(
      () => useTripFormSubmit({
        state,
        isEditMode: true,
        existingTrip: makeExistingTrip(),
        legs: validLegs,
        requiredFieldsFilled: 7,
        hasOptionalData: false,
        photoUrls: [],
        flushPendingPhotos: vi.fn(),
        flushPendingContainerPhotos: vi.fn().mockResolvedValue(new Map<string, string>()),
      }),
      { wrapper: createWrapper() },
    );

    let tripId: number | undefined;
    await act(async () => {
      tripId = await result.current();
    });

    expect(tripId).toBe(6);
    expect(putMock).toHaveBeenNthCalledWith(1, '/trips/6/pre-departure', expect.objectContaining({
      customerId: 11,
      routeId: 22,
      truckId: 33,
      driverId: 44,
      trailerType: '40FT',
    }));
    expect(putMock.mock.calls[0]?.[1]).not.toHaveProperty('cargoTypeId');
    expect(upsertTripInstructionsMock).toHaveBeenCalledWith(6, {
      contactName: null,
      contactPhone: null,
      notes: null,
    });
    expect(state.setError).toHaveBeenCalledWith('');
    expect(toastMock).not.toHaveBeenCalledWith(expect.objectContaining({
      kind: 'error',
      message: 'Loại hàng là bắt buộc.',
    }));
  });

  it('confirms the rig-overlap warn and retries the figures PUT once with the family flag (ticket 111026105630)', async () => {
    const state = makeState();
    putMock.mockReset();
    putMock.mockImplementationOnce(async () => {
      // The server's warn-once refusal: 409 + the family code + copy that
      // ends in 'Vẫn lưu?'.
      throw new ApiError(409, { code: 'RIG_OVERLAP_COMPLETED' },
        'Đầu xe 15H-117.55 đã được gán cho lô/tác vụ khác trong khung giờ trùng lặp. Vẫn lưu?');
    });
    putMock.mockImplementation(async (url: string) => {
      if (url === '/trips/6/pre-departure') return {};
      if (url === '/trips/6/containers') return { items: [] as ContainerFormRow[] };
      throw new Error(`Unexpected PUT ${url}`);
    });
    const confirmRigOverlap = vi.fn().mockResolvedValue(true);
    const { result } = renderHook(
      () => useTripFormSubmit({
        state,
        isEditMode: true,
        existingTrip: makeExistingTrip(),
        legs: validLegs,
        requiredFieldsFilled: 7,
        hasOptionalData: false,
        photoUrls: [],
        flushPendingPhotos: vi.fn(),
        flushPendingContainerPhotos: vi.fn().mockResolvedValue(new Map<string, string>()),
        confirmRigOverlap,
      }),
      { wrapper: createWrapper() },
    );

    let tripId: number | undefined;
    await act(async () => {
      tripId = await result.current();
    });

    expect(tripId).toBe(6);
    expect(confirmRigOverlap).toHaveBeenCalledTimes(1);
    expect(confirmRigOverlap).toHaveBeenCalledWith(expect.stringContaining('Vẫn lưu'));
    // Warn PUT → confirmed retry → the trailing containers save.
    expect(putMock).toHaveBeenCalledTimes(3);
    expect(putMock.mock.calls[1]?.[0]).toBe('/trips/6/pre-departure');
    expect(putMock.mock.calls[1]?.[1]).toMatchObject({ confirmOverlap: true, truckId: 33 });
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
  });

  it('keeps the overlap refusal when the user cancels the warn — no confirmed retry', async () => {
    const state = makeState();
    putMock.mockReset();
    putMock.mockImplementation(async (url: string) => {
      if (url === '/trips/6/pre-departure') {
        throw new ApiError(409, { code: 'RIG_OVERLAP_COMPLETED' },
          'Đầu xe 15H-117.55 đã được gán cho lô/tác vụ khác trong khung giờ trùng lặp. Vẫn lưu?');
      }
      throw new Error(`Unexpected PUT ${url}`);
    });
    const confirmRigOverlap = vi.fn().mockResolvedValue(false);
    const { result } = renderHook(
      () => useTripFormSubmit({
        state,
        isEditMode: true,
        existingTrip: makeExistingTrip(),
        legs: validLegs,
        requiredFieldsFilled: 7,
        hasOptionalData: false,
        photoUrls: [],
        flushPendingPhotos: vi.fn(),
        flushPendingContainerPhotos: vi.fn().mockResolvedValue(new Map<string, string>()),
        confirmRigOverlap,
      }),
      { wrapper: createWrapper() },
    );

    await act(async () => {
      await result.current().catch(() => undefined);
    });

    expect(confirmRigOverlap).toHaveBeenCalledTimes(1);
    expect(putMock).toHaveBeenCalledTimes(1);
    expect(putMock.mock.calls[0]?.[1]).not.toHaveProperty('confirmOverlap');
    expect(toastMock).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
  });

  it('still blocks create-mode submit when cargo type is missing', async () => {
    const state = makeState({ cargoTypeId: '' });
    const { result } = renderHook(
      () => useTripFormSubmit({
        state,
        isEditMode: false,
        existingTrip: undefined,
        legs: validLegs,
        requiredFieldsFilled: 7,
        hasOptionalData: false,
        photoUrls: [],
        flushPendingPhotos: vi.fn(),
        flushPendingContainerPhotos: vi.fn().mockResolvedValue(new Map<string, string>()),
      }),
      { wrapper: createWrapper() },
    );

    let tripId: number | undefined;
    await act(async () => {
      tripId = await result.current();
    });

    expect(tripId).toBeUndefined();
    expect(state.setError).toHaveBeenLastCalledWith('Loại hàng là bắt buộc.');
    expect(postMock).not.toHaveBeenCalled();
    expect(putMock).not.toHaveBeenCalled();
    expect(toastMock).toHaveBeenCalledWith({
      kind: 'error',
      message: 'Loại hàng là bắt buộc.',
    });
  });
});

// Trip-create atomicity (QA-030): the old flow POSTed the base trip before
// validating generated legs — an invalid leg stranded a "Mới tạo" trip and
// the corrected retry duplicated it. Validation now runs BEFORE any network
// call; the create POST carries a form-session idempotency key (same
// payload retried = same trip server-side); a key/payload conflict after an
// edited retry regenerates the key once instead of stranding the user.
describe('useTripFormSubmit create atomicity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function renderSubmitHook(args: Partial<Parameters<typeof useTripFormSubmit>[0]> = {}) {
    const { result } = renderHook(
      () => useTripFormSubmit({
      state: makeState(),
      isEditMode: false,
      existingTrip: undefined,
      legs: validLegs,
      requiredFieldsFilled: 99,
      hasOptionalData: true,
      photoUrls: [],
      flushPendingPhotos: vi.fn(async () => []),
      flushPendingContainerPhotos: vi.fn(async () => new Map()),
        ...args,
      }),
      { wrapper: createWrapper() },
    );
    return result;
  }

  it('rejects invalid legs BEFORE creating anything — no POST, no stranded trip', async () => {
    const setError = vi.fn();
    const result = renderSubmitHook({
      state: makeState({ setError }),
      legs: [{ ...validLegs[0]!, origin: '', destination: 'Kho Bắc Ninh', km: '120' }],
    });

    const outcome = await act(async () => result.current());

    expect(outcome).toBeUndefined();
    expect(postMock).not.toHaveBeenCalled();
    expect(setError).toHaveBeenCalledWith('Leg 1 is invalid (Both origin and destination are required; Distance must be a non-negative number).');
  });

  it('rejects a fuel supplement without a reason before creating', async () => {
    const setError = vi.fn();
    const result = renderSubmitHook({
      state: makeState({ fuelSupplementLiters: '10', fuelSupplementReason: '', setError }),
    });

    const outcome = await act(async () => result.current());

    expect(outcome).toBeUndefined();
    expect(postMock).not.toHaveBeenCalled();
    expect(setError).toHaveBeenCalledWith('Please enter a reason for fuel supplement.');
  });

  it('creates once with an idempotency key and forwards the legs to pre-departure', async () => {
    postMock.mockResolvedValue({ id: 77 });
    putMock.mockResolvedValue({});
    const result = renderSubmitHook();

    const outcome = await act(async () => result.current());

    expect(outcome).toBe(77);
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(postMock.mock.calls[0]![0]).toBe('/trips');
    expect(typeof postMock.mock.calls[0]![2].headers['Idempotency-Key']).toBe('string');
    expect(putMock).toHaveBeenCalledWith('/trips/77/pre-departure', expect.objectContaining({
      legs: [expect.objectContaining({ origin: 'Cảng Hải Phòng', destination: 'Kho Bắc Ninh', km: 120 })],
    }));
  });

  it('continues the existing trip after a mid-chain failure without another create', async () => {
    postMock.mockResolvedValue({ id: 88 });
    putMock.mockRejectedValueOnce(new Error('network down')).mockResolvedValue({});
    const result = renderSubmitHook();

    const first = await act(async () => result.current());
    expect(first).toBeUndefined();

    const second = await act(async () => result.current());
    expect(second).toBe(88);
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(putMock).toHaveBeenLastCalledWith('/trips/88/containers', { containers: [] });
  });

  it('does not bypass an uncertain create by minting a fresh idempotency key', async () => {
    postMock.mockRejectedValueOnce(new ApiError(409, undefined, 'Khóa giao dịch trùng nhưng nội dung khác — vui lòng dùng mã giao dịch mới.'));
    const result = renderSubmitHook();
    const outcome = await act(async () => result.current());
    expect(outcome).toBeUndefined();
    expect(postMock).toHaveBeenCalledTimes(1);
  });

  it('keeps a created trip open when photos fail and reuses its ID on retry', async () => {
    postMock.mockResolvedValue({ id: 91 });
    putMock.mockResolvedValue({ items: [] });
    const flush = vi.fn().mockRejectedValueOnce(new Error('Còn 1 ảnh chưa tải lên.')).mockResolvedValue([]);
    const state = makeState();
    const result = renderSubmitHook({ state, flushPendingPhotos: flush });
    expect(await act(async () => result.current())).toBeUndefined();
    expect(state.setError).toHaveBeenLastCalledWith(expect.stringContaining('Đã tạo chuyến, nhưng chưa lưu xong dữ liệu kèm theo'));
    expect(await act(async () => result.current())).toBe(91);
    expect(postMock).toHaveBeenCalledTimes(1);
  });

  it('allows an unrelated correction on a trip without optional legs', async () => {
    putMock.mockResolvedValue({ items: [] });
    upsertTripInstructionsMock.mockResolvedValue(undefined);
    const result = renderSubmitHook({ isEditMode: true, existingTrip: makeExistingTrip(), legs: [], state: makeState({ notes: 'Updated note' }) });
    expect(await act(async () => result.current())).toBe(6);
    expect(putMock).toHaveBeenCalledWith('/trips/6/pre-departure', expect.objectContaining({ legs: [], notes: 'Updated note' }));
  });

  it('surfaces other 409s without a key retry', async () => {
    postMock.mockRejectedValueOnce(new ApiError(409, undefined, 'Version conflict'));
    const result = renderSubmitHook();

    const outcome = await act(async () => result.current());

    expect(outcome).toBeUndefined();
    expect(postMock).toHaveBeenCalledTimes(1);
  });
});

describe('findInvalidLeg (shared submit/readiness rule)', () => {
  it('flags partially-filled legs; passes complete and fully-empty ones', () => {
    expect(findInvalidLeg(validLegs)).toBeNull();
    expect(findInvalidLeg([{ ...validLegs[0]!, destination: '' }])?.sequence).toBe(1);
    expect(findInvalidLeg([{ ...validLegs[0]!, origin: '', destination: '', km: '' }])).toBeNull();
    expect(findInvalidLeg([{ ...validLegs[0]!, km: '-5' }])?.sequence).toBe(1);
    expect(findInvalidLeg([{ ...validLegs[0]!, km: 'abc' }])?.sequence).toBe(1);
  });
});

describe('KSHIP-004: actual edit retry requests', () => {
  beforeEach(() => { vi.clearAllMocks(); upsertTripInstructionsMock.mockResolvedValue(undefined); });
  function renderEdit(original: TripDetail, fresh: TripDetail, state = makeState({ revenueEmptyReturn: '1000000', notes: 'My note' })) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(qk.trips.detail(original.id), fresh);
    const refetch = vi.spyOn(client, 'refetchQueries').mockResolvedValue(undefined);
    const hook = renderHook(({ trip }: { trip: TripDetail }) => useTripFormSubmit({
      state, existingTrip: trip, isEditMode: true, legs: [], requiredFieldsFilled: 99, hasOptionalData: true,
      photoUrls: [], flushPendingPhotos: vi.fn(async () => []), flushPendingContainerPhotos: vi.fn(async () => new Map()),
    }), { initialProps: { trip: original }, wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
    return { ...hook, refetch };
  }
  it('preserves B revenue while sending A notes, even after the detail cache refreshes', async () => {
    const original = makeExistingTrip({ revenueEmptyReturn: '1000000', notes: 'Original', legs: [] });
    const fresh = makeExistingTrip({ version: 4, revenueEmptyReturn: '2000000', notes: 'Original', legs: [] });
    const { result, rerender } = renderEdit(original, fresh);
    rerender({ trip: fresh });
    putMock.mockRejectedValueOnce(new ApiError(409, null, 'Dữ liệu đã bị thay đổi bởi người khác. Vui lòng tải lại trang.')).mockResolvedValue(fresh);
    expect(await act(async () => result.current())).toBe(6);
    expect(putMock.mock.calls[0][1]).toMatchObject({ version: 3, revenueEmptyReturn: 1000000, notes: 'My note' });
    expect(putMock.mock.calls[1][1]).toMatchObject({ version: 4, revenueEmptyReturn: '2000000', notes: 'My note' });
  });
  it('keeps overlapping drafts until the user explicitly chooses a reviewed value', async () => {
    const original = makeExistingTrip({ revenueEmptyReturn: '1000000', notes: 'Original', legs: [] });
    const fresh = makeExistingTrip({ version: 4, revenueEmptyReturn: '2000000', notes: 'Their note', legs: [] });
    const { result } = renderEdit(original, fresh);
    putMock.mockRejectedValueOnce(new ApiError(409, null, 'Dữ liệu đã bị thay đổi bởi người khác. Vui lòng tải lại trang.')).mockResolvedValue(fresh);
    await act(async () => { await expect(result.current()).rejects.toBeInstanceOf(TripEditConflictError); });
    expect(putMock).toHaveBeenCalledTimes(1);
    expect(await act(async () => result.current(undefined, { conflictResolution: { version: 4, choices: { notes: 'local' } } }))).toBe(6);
    expect(putMock.mock.calls[1][1]).toMatchObject({ version: 4, revenueEmptyReturn: '2000000', notes: 'My note' });
  });
  it('does not retry or reload an unrelated business409', async () => {
    const original = makeExistingTrip({ revenueEmptyReturn: '1000000', notes: 'Original', legs: [] });
    const { result, refetch } = renderEdit(original, { ...original, version: 4 });
    putMock.mockRejectedValue(new ApiError(409, null, 'Chuyến đã gắn lô hàng; hãy đổi khách hàng từ lô hàng nguồn.'));
    await act(async () => { await expect(result.current()).rejects.toBeInstanceOf(ApiError); });
    expect(putMock).toHaveBeenCalledTimes(1);
    expect(refetch).not.toHaveBeenCalled();
  });
});

// Owner ruling 07/10 — editing a COMPLETED trip must not force a typed reason.
// The reason gate refused every completed-trip correction ("Vui lòng nhập lý
// do điều chỉnh chuyến đã hoàn thành") while the field itself looked filled,
// which blocked ordinary corrections outright. The audit value is preserved:
// a supplied reason is still recorded, and an absent one is stored as null
// (shipment_finance_actions.reason is nullable).
describe('owner ruling 07/10: a completed-trip edit needs no typed reason', () => {
  beforeEach(() => { vi.clearAllMocks(); upsertTripInstructionsMock.mockResolvedValue(undefined); });

  function renderCompletedEdit(governanceReason?: string) {
    const { result } = renderHook(
      () => useTripFormSubmit({
        state: makeState({ notes: 'Updated note' }),
        isEditMode: true,
        existingTrip: makeExistingTrip({ status: TripStatus.COMPLETED }),
        legs: [], requiredFieldsFilled: 99, hasOptionalData: true,
        photoUrls: [], flushPendingPhotos: vi.fn(async () => []),
        flushPendingContainerPhotos: vi.fn(async () => new Map()),
        governanceReason,
      }),
      { wrapper: createWrapper() },
    );
    return { result };
  }

  it('submits a completed-trip edit with no reason instead of refusing it', async () => {
    putMock.mockResolvedValue(makeExistingTrip({ status: TripStatus.COMPLETED, version: 4 }));
    const { result } = renderCompletedEdit();
    await act(async () => { await result.current(); });
    // A COMPLETED trip saves through the figures PUT and then the best-effort
    // instructions upsert, so two calls is the healthy shape — the point is
    // that the figures call HAPPENS at all, carrying no reason.
    const figures = putMock.mock.calls[0][1] as Record<string, unknown>;
    expect(putMock.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(figures.governanceReason).toBeNull();
  });

  it('still records a reason when the user chooses to give one', async () => {
    putMock.mockResolvedValue(makeExistingTrip({ status: TripStatus.COMPLETED, version: 4 }));
    const { result } = renderCompletedEdit('  test  ');
    await act(async () => { await result.current(); });
    expect(putMock.mock.calls[0][1].governanceReason).toBe('test');
  });

  it('never raises the reason error for a completed trip', async () => {
    putMock.mockResolvedValue(makeExistingTrip({ status: TripStatus.COMPLETED, version: 4 }));
    const { result } = renderCompletedEdit();
    await act(async () => { await result.current(); });
    expect(result.current).toBeDefined();
    expect(putMock.mock.calls[0][1].notes).toBe('Updated note');
  });
});

// SIL-2142 (Đường 2): the /trips/:id/edit form gates the price-override
// reason client-side — a COMPLETED trip whose revenue split actually moves
// needs a typed reason, and the refusal must cost 0 API calls. The gate is
// deliberately wider than the server's TABLE/TIER-only M2.1 check because the
// trip detail payload does not project pricingSource (see the predicate).
describe('SIL-2142: completed-trip revenue override reason', () => {
  beforeEach(() => { vi.clearAllMocks(); upsertTripInstructionsMock.mockResolvedValue(undefined); });

  const completedTrip = (overrides: Partial<TripDetail> = {}) => makeExistingTrip({
    status: TripStatus.COMPLETED,
    revenue: '3800000',
    revenueEmptyReturn: '3800000',
    revenueCombine: null,
    ...overrides,
  });

  function renderOverrideEdit(trip: TripDetail, state = makeState(), governanceReason?: string) {
    return renderHook(
      ({ reason }: { reason?: string }) => useTripFormSubmit({
        state, isEditMode: true, existingTrip: trip,
        legs: [], requiredFieldsFilled: 99, hasOptionalData: true,
        photoUrls: [], flushPendingPhotos: vi.fn(async () => []),
        flushPendingContainerPhotos: vi.fn(async () => new Map()),
        governanceReason: reason,
      }),
      { initialProps: { reason: governanceReason }, wrapper: createWrapper() },
    );
  }

  it('blocks the save with 0 API calls when the moved revenue has no reason', async () => {
    putMock.mockResolvedValue(completedTrip({ version: 4 }));
    const state = makeState({ revenueEmptyReturn: '4200000' });
    const { result } = renderOverrideEdit(completedTrip(), state);
    await act(async () => { await result.current(); });
    expect(putMock).not.toHaveBeenCalled();
    expect(postMock).not.toHaveBeenCalled();
    expect(state.setError).toHaveBeenCalledWith('Vui lòng nhập lý do cho các chuyến đã hoàn thành.');
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'error',
      message: 'Vui lòng nhập lý do cho các chuyến đã hoàn thành.',
    }));
  });

  it('blocks a sum-preserving split swap too — the server fires on any split delta', async () => {
    // 3.800.000 = 3.000.000 + 800.000: the derived revenue is unchanged but
    // both splits moved, so the server's shouldMarkRevenueOverride fires —
    // the client gate must fire with it, never dead-end on the 400.
    putMock.mockResolvedValue(completedTrip({ version: 4 }));
    const { result } = renderOverrideEdit(
      completedTrip({ revenueEmptyReturn: '3000000' }),
      makeState({ revenueEmptyReturn: '3000000', revenueCombine: '800000' }),
    );
    await act(async () => { await result.current(); });
    expect(putMock).not.toHaveBeenCalled();
  });

  it('sends the trimmed reason when the operator typed one', async () => {
    putMock.mockResolvedValue(completedTrip({ version: 4 }));
    const { result } = renderOverrideEdit(completedTrip(), makeState({ revenueEmptyReturn: '4200000' }), '  QA đối soát  ');
    await act(async () => { await result.current(); });
    expect(putMock).toHaveBeenCalled();
    expect((putMock.mock.calls[0][1] as Record<string, unknown>).governanceReason).toBe('QA đối soát');
  });

  it('picks up a reason typed after the submit closure was created', async () => {
    // The page's submit closure predates the confirm dialog where the reason
    // is typed — the ref, not the construction-time param, must win.
    putMock.mockResolvedValue(completedTrip({ version: 4 }));
    const { result, rerender } = renderOverrideEdit(completedTrip(), makeState({ revenueEmptyReturn: '4200000' }));
    rerender({ reason: 'QA đối soát sau khi mở modal' });
    await act(async () => { await result.current(); });
    expect(putMock).toHaveBeenCalled();
    expect((putMock.mock.calls[0][1] as Record<string, unknown>).governanceReason).toBe('QA đối soát sau khi mở modal');
  });

  it('does not demand a reason when the split equals the stored value', async () => {
    putMock.mockResolvedValue(completedTrip({ version: 4 }));
    const { result } = renderOverrideEdit(completedTrip(), makeState({ revenueEmptyReturn: '3800000' }));
    await act(async () => { await result.current(); });
    expect(putMock).toHaveBeenCalled();
    expect((putMock.mock.calls[0][1] as Record<string, unknown>).governanceReason).toBeNull();
  });

  it('does not demand a reason on a not-yet-completed trip', async () => {
    putMock.mockResolvedValue(makeExistingTrip({ version: 4 }));
    const { result } = renderOverrideEdit(makeExistingTrip(), makeState({ revenueEmptyReturn: '4200000' }));
    await act(async () => { await result.current(); });
    expect(putMock).toHaveBeenCalled();
    expect((putMock.mock.calls[0][1] as Record<string, unknown>).governanceReason).toBeUndefined();
  });
});

// SIL-2146: the reason typed INSIDE the completed-trip confirm modal mirrors
// into the dialog's shared draft ref (useConfirm's textareaDraftRef). The
// submit reads that ref BEFORE the parent-state mirror, so a modal-typed
// reason reaches the gate and the payload with real effect — and an empty
// modal draft still costs 0 API calls.
describe('SIL-2146: confirm-dialog reason draft reaches the submit', () => {
  beforeEach(() => { vi.clearAllMocks(); upsertTripInstructionsMock.mockResolvedValue(undefined); });

  const completedTrip = () => makeExistingTrip({
    status: TripStatus.COMPLETED,
    revenue: '3800000',
    revenueEmptyReturn: '3800000',
    revenueCombine: null,
    version: 4,
  });

  function renderModalEdit(dialogReason: string | null, formReason?: string, state = makeState({ revenueEmptyReturn: '4200000' })) {
    const confirmDialogReasonRef = { current: dialogReason };
    const { result } = renderHook(
      () => useTripFormSubmit({
        state,
        isEditMode: true,
        existingTrip: completedTrip(),
        legs: [], requiredFieldsFilled: 99, hasOptionalData: true,
        photoUrls: [], flushPendingPhotos: vi.fn(async () => []),
        flushPendingContainerPhotos: vi.fn(async () => new Map()),
        governanceReason: formReason,
        confirmDialogReasonRef,
      }),
      { wrapper: createWrapper() },
    );
    return { result, confirmDialogReasonRef, state };
  }

  it('sends the reason typed inside the modal even when the parent mirror has not landed', async () => {
    putMock.mockResolvedValue(completedTrip());
    const { result } = renderModalEdit('QA gõ trong modal');
    await act(async () => { await result.current(); });
    expect(putMock).toHaveBeenCalled();
    expect((putMock.mock.calls[0][1] as Record<string, unknown>).governanceReason).toBe('QA gõ trong modal');
  });

  it('falls back to the form reason when the active confirm carries no textarea', async () => {
    putMock.mockResolvedValue(completedTrip());
    const { result } = renderModalEdit(null, 'Lý do trên form');
    await act(async () => { await result.current(); });
    expect(putMock).toHaveBeenCalled();
    expect((putMock.mock.calls[0][1] as Record<string, unknown>).governanceReason).toBe('Lý do trên form');
  });

  it('refuses with 0 API calls when the modal draft was cleared back to empty', async () => {
    const { result, state } = renderModalEdit('', 'Lý do trên form');
    await act(async () => { await result.current(); });
    expect(putMock).not.toHaveBeenCalled();
    expect(postMock).not.toHaveBeenCalled();
    expect(state.setError).toHaveBeenCalledWith('Vui lòng nhập lý do cho các chuyến đã hoàn thành.');
  });
});
