import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DriverProgressEventType, TripPodStatus, TripStatus } from '@tingting/shared';
import type { TripPodSubmissionProps } from '../components/trip/TripPodSubmission';
import { qk } from '../api/keys';

/**
 * DriverTripPodPage — Phần 4 ticket 2026-08-28: e-POD is its own screen the
 * driver reaches from the trip detail ("Hoàn tất"). These tests pin
 * the re-homed completion lifecycle: the footer gate needs the lot's own
 * mandatory evidence set (SIL-697 RE-OPEN — missing types block submit +
 * complete), "HOÀN THÀNH CHUYẾN" submits the open DRAFT then completes the trip,
 * and only a confirmed-online completion navigates back to /my-trips.
 */

const {
  useDriverTaskDetailMock,
  useDriverTaskProgressMock,
  refetchMock,
  toastMock,
  submitPodMock,
  completeTripMock,
  getDriverTripMock,
  podSubmissionMock,
  useEpodConfigMock,
} = vi.hoisted(() => ({
  useDriverTaskDetailMock: vi.fn(),
  useDriverTaskProgressMock: vi.fn(),
  refetchMock: vi.fn(),
  toastMock: vi.fn(),
  submitPodMock: vi.fn(),
  completeTripMock: vi.fn(),
  getDriverTripMock: vi.fn(),
  podSubmissionMock: vi.fn((_props: TripPodSubmissionProps) => <div data-testid="trip-pod-submission">pod</div>),
  // SIL-1515 (EPOD-01) — the completion switch is test-controlled: the
  // default ({ data: undefined }) keeps the fail-safe REQUIRED law armed
  // exactly like the live hook does before the wire answers.
  useEpodConfigMock: vi.fn(),
}));

vi.mock('../api/driverClient', () => ({
  driverClient: {
    submitPod: submitPodMock,
    completeTrip: completeTripMock,
    getDriverTrip: getDriverTripMock,
  },
}));

vi.mock('../hooks/useDriverQueries', () => ({
  useDriverTaskDetail: useDriverTaskDetailMock,
  useDriverTaskProgress: useDriverTaskProgressMock,
}));

vi.mock('../hooks/animations', () => ({
  usePageAnimations: () => ({ rootRef: { current: null } }),
}));

vi.mock('../hooks/useBackShortcut', () => ({
  useBackShortcut: vi.fn(),
}));



vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ user: { userId: 88, role: 'DRIVER' } }),
}));

vi.mock('../hooks/useEpodConfig', () => ({
  useEpodConfig: useEpodConfigMock,
  useAdminEpodConfig: vi.fn(),
  useSaveEpodConfig: vi.fn(),
}));

vi.mock('../components/shared/Toast', () => ({
  useToast: () => ({ toast: toastMock }),
}));

vi.mock('../components/trip/TripPodSubmission', () => ({
  default: podSubmissionMock,
}));

vi.mock('../lib/idempotency', () => ({
  buildIdempotencyKey: (...parts: Array<string | number>) => parts.join(':'),
}));

import { DriverTripPodPage } from './DriverTripPodPage';

// Card 071026141570: the route `/my-trips/:id/pod` carries a TRIP id, but every
// e-POD endpoint is FULFILLMENT-scoped. These two must stay numerically
// distinct in every fixture below, otherwise a page that (wrongly) hands the
// route id straight to the fulfillment endpoint still renders green.
const TRIP_ID = 88;
const FULFILLMENT_ID = 4242;

function makePod(files: Array<{ fileType: string }>) {
  return {
    id: 22,
    tripId: 55,
    fulfillmentId: FULFILLMENT_ID,
    submissionVersion: 1,
    status: TripPodStatus.DRAFT,
    sourceTripVersion: 3,
    version: 2,
    createdAt: '2026-08-01T01:00:00.000Z',
    updatedAt: '2026-08-01T01:00:00.000Z',
    submittedAt: null,
    reviewedAt: null,
    rejectedAt: null,
    rejectionReason: null,
    acceptedAt: null,
    supersedesSubmissionId: null,
    files: files.map((file, index) => ({
      id: index + 1,
      fileType: file.fileType,
      originalFileName: `${file.fileType.toLowerCase()}.jpg`,
      storageKey: `k${index + 1}`,
      createdAt: '2026-08-01T01:05:00.000Z',
    })),
  };
}

function makeTaskDetail(overrides: Record<string, unknown> = {}) {
  return {
    id: 55,
    version: 3,
    tripCode: 'TRIP-55',
    status: 'IN_TRANSIT',
    routeName: 'Cảng Cát Lái → Nhà máy Bình Dương',
    customerName: 'SilverSea',
    cargoTypeName: 'Hàng nhập',
    notes: null,
    accountingLock: null,
    fulfillment: {
      id: FULFILLMENT_ID,
      documentNumber: ' BILL-POD-55 ',
      driverNotes: null,
    },
    currentPod: makePod([]),
    podHistory: [],
    ...overrides,
  };
}

function renderPage(
  client: QueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  tripPayload: { id: number; fulfillmentId: number | null } = { id: TRIP_ID, fulfillmentId: FULFILLMENT_ID },
) {
  // The page resolves the fulfillment id from the TRIP payload. Seed that
  // payload into the cache so the resolution happens without a network round
  // trip and the existing synchronous assertions keep their meaning.
  client.setQueryData(qk.driver.tripBasic(TRIP_ID), tripPayload);
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/my-trips/${TRIP_ID}/pod`]}>
        <Routes>
          <Route path="/my-trips/:id/pod" element={<DriverTripPodPage />} />
          <Route path="/my-trips" element={<div data-testid="driver-journey-board" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('DriverTripPodPage', () => {
  beforeEach(() => {
    useEpodConfigMock.mockReset().mockReturnValue({ data: undefined });
    refetchMock.mockReset();
    refetchMock.mockResolvedValue(undefined);
    toastMock.mockReset();
    submitPodMock.mockReset().mockResolvedValue({});
    completeTripMock.mockReset().mockResolvedValue({});
    podSubmissionMock.mockClear();
    getDriverTripMock.mockReset().mockResolvedValue({ id: TRIP_ID, fulfillmentId: FULFILLMENT_ID });
    // Default: no recorded milestones — the dispatch-started lane where
    // Hoàn tất stays reachable (SIL-817 inference on the BE).
    useDriverTaskProgressMock.mockReset().mockReturnValue({
      data: { items: [] },
      isLoading: false,
      error: null,
      refetch: vi.fn().mockResolvedValue(undefined),
    });
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail(),
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });
  });

  // Card 071026141570 (P2, driver e-POD hard error on staging trip 79).
  //
  // The route `/my-trips/:id/pod` carries a TRIP id. Every e-POD endpoint is
  // FULFILLMENT-scoped (`DRIVER_TASK.DETAIL = /driver/me/fulfillments/{id}`).
  // The page used to hand the route id straight to that endpoint, so every trip
  // 404'd and fell into the hard-error branch. The fulfillment id must come
  // from the TRIP payload instead.
  it('resolves the fulfillment id from the trip payload, never from the route trip id', async () => {
    renderPage();

    // The pod screen renders from the fulfillment's task detail...
    expect(await screen.findByTestId('trip-pod-submission')).toBeTruthy();
    expect(screen.queryByText('Không tải được chuyến. Vui lòng thử lại.')).toBeNull();
    // ...and the fulfillment id it holds is the one from the trip payload.
    expect(screen.getByText('BILL-POD-55')).toBeInTheDocument();
  });

  it('does not query the fulfillment endpoint with the route trip id (regression pin, card 071026141570)', async () => {
    // Both mandatory photos present so the completion gate opens and the write
    // actually fires — that write is the observable proof of which id the page holds.
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({
        currentPod: makePod([
          { fileType: 'YARD_OR_DROP_RECEIPT' },
          { fileType: 'SIGNED_DELIVERY_NOTE' },
        ]),
      }),
      isLoading: false, error: null, isError: false, refetch: refetchMock,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Deliberately do NOT seed the cache: this test asserts the page's own
    // trip→fulfillment resolution by observing what it asks the API for.
    renderPage(client);

    expect(await screen.findByTestId('trip-pod-submission')).toBeTruthy();
    expect(screen.queryByText('Không tải được chuyến. Vui lòng thử lại.')).toBeNull();

    // The trip was fetched BY TRIP id...
    expect(getDriverTripMock).toHaveBeenCalledWith(TRIP_ID);
    // ...and the completion write carries the FULFILLMENT id, never the route id.
    fireEvent.click(screen.getByRole('button', { name: 'HOÀN THÀNH CHUYẾN' }));
    await waitFor(() => expect(completeTripMock).toHaveBeenCalled());
    expect(completeTripMock.mock.calls[0][0]).toBe(FULFILLMENT_ID);
    expect(completeTripMock.mock.calls[0][0]).not.toBe(TRIP_ID);
  });

  it('shows the no-fulfillment guard (not a hard error) when the trip has no fulfillment', async () => {
    renderPage(new QueryClient({ defaultOptions: { queries: { retry: false } } }), {
      id: TRIP_ID,
      fulfillmentId: null,
    });

    // Ad-hoc trips carry fulfillmentId: null — they have no e-POD surface at all.
    expect(await screen.findByText('Không thể xác định chuyến đi từ liên kết này.')).toBeTruthy();
    expect(screen.queryByText('Không tải được chuyến. Vui lòng thử lại.')).toBeNull();
  });

  it('QA-AUDIT-DRV-POD-01 uses the business reference in the header and document panel', () => {
    renderPage();
    expect(screen.getByText('BILL-POD-55')).toBeInTheDocument();
    expect(screen.queryByText('TRIP-55')).toBeNull();
    expect(podSubmissionMock.mock.calls.at(-1)?.[0].documentNumber).toBe('BILL-POD-55');
  });

  it.each([null, '   '])('QA-AUDIT-DRV-POD-01 names a missing document number (%s)', (documentNumber) => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({ fulfillment: { id: FULFILLMENT_ID, documentNumber, driverNotes: null } }),
      isLoading: false, error: null, isError: false, refetch: refetchMock,
    });
    renderPage();
    expect(screen.getByText('Chưa có số Bill/Booking')).toBeInTheDocument();
    expect(screen.queryByText('TRIP-55')).toBeNull();
    expect(podSubmissionMock.mock.calls.at(-1)?.[0].documentNumber).toBe('Chưa có số Bill/Booking');
  });

  it('SIL-697 re-open (owner 27/11): both file types missing blocks — no submit, no complete, the gap is named', async () => {
    renderPage();

    expect(await screen.findByTestId('trip-pod-submission')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /e-POD giao hàng/ })).toBeTruthy();
    // The section label lives inside TripPodSubmission's own eyebrow — the
    // page must not stack a second "e-POD bắt buộc" head above it.
    expect(screen.queryByText('e-POD bắt buộc')).toBeNull();
    // The missing types are named and the footer states the BẮT BUỘC law.
    expect(screen.getByText('Chưa có Phiếu bãi / phiếu hạ')).toBeTruthy();
    expect(screen.getByText('Chưa có Biên bản giao nhận có ký nhận')).toBeTruthy();
    expect(screen.getByText(/bắt buộc — thiếu nhóm nào thì chưa nộp và chưa hoàn thành được/)).toBeTruthy();
    // SIL-697 RE-OPEN: the gate blocks BEFORE any write — the button is
    // disabled, so the open DRAFT never submits and the trip never completes.
    const complete = screen.getByRole('button', { name: 'HOÀN THÀNH CHUYẾN' });
    expect(complete).toBeDisabled();
    fireEvent.click(complete);
    expect(submitPodMock).not.toHaveBeenCalled();
    expect(completeTripMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('driver-journey-board')).toBeNull();
  });

  it('still completes with both photos on the draft and names the ready state', async () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({
        currentPod: makePod([
          { fileType: 'YARD_OR_DROP_RECEIPT' },
          { fileType: 'SIGNED_DELIVERY_NOTE' },
        ]),
      }),
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });

    renderPage();

    const complete = await screen.findByRole('button', { name: 'HOÀN THÀNH CHUYẾN' });
    expect(complete.hasAttribute('disabled')).toBe(false);
    expect(screen.getByText('Đủ điều kiện hoàn thành chuyến.')).toBeTruthy();
  });

  it('QA 28/11 finding 05: documents complete but milestones open — names the missing milestones beside the disabled action, never "eligible"', async () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({
        currentPod: makePod([
          { fileType: 'YARD_OR_DROP_RECEIPT' },
          { fileType: 'SIGNED_DELIVERY_NOTE' },
        ]),
      }),
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });
    // e-POD 100% but the journey milestones deliberately unfinished — the
    // trip-699 repro: the driver saw the green "eligible" line beside a dead
    // button and had to hover to learn why.
    useDriverTaskProgressMock.mockReturnValue({
      data: {
        items: [
          { eventType: DriverProgressEventType.ORDER_RECEIVED },
        ],
      },
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });

    renderPage();

    const complete = await screen.findByRole('button', { name: 'HOÀN THÀNH CHUYẾN' });
    expect(complete).toBeDisabled();
    expect(screen.queryByText('Đủ điều kiện hoàn thành chuyến.')).toBeNull();
    // The missing milestones are named right beside the disabled action —
    // no hover needed (acceptance: identify the next step at 100% e-POD).
    expect(screen.getByText(/Còn thiếu:/)).toBeTruthy();
  });

  it('shows the operational note from cus/điều vận above the upload card', async () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({
        notes: 'Hàng dễ vỡ, bốc cẩn thận.',
        fulfillment: { id: FULFILLMENT_ID, driverNotes: 'Vào cổng số 2.' },
      }),
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });

    renderPage();

    // fulfillment.driverNotes wins over trip.notes (same chain as the detail page).
    expect(await screen.findByText('Vào cổng số 2.')).toBeTruthy();
    expect(screen.queryByText('Hàng dễ vỡ, bốc cẩn thận.')).toBeNull();
  });

  // Spec A7 (re-homed from the trip detail): only a confirmed-online
  // completion navigates; the command carries the fulfillment id + trip version.
  it('navigates back to the journey board after an online completion', async () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({
        currentPod: makePod([
          { fileType: 'YARD_OR_DROP_RECEIPT' },
          { fileType: 'SIGNED_DELIVERY_NOTE' },
        ]),
      }),
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });
    renderPage();

    const complete = await screen.findByRole('button', { name: 'HOÀN THÀNH CHUYẾN' });
    fireEvent.click(complete);

    expect(await screen.findByTestId('driver-journey-board')).toBeTruthy();
    // Card 071026141570: both writes carry the FULFILLMENT id from the trip
    // payload (4242), never the route's trip id (88).
    expect(submitPodMock).toHaveBeenCalledWith(FULFILLMENT_ID, 22, { expectedVersion: 2 }, expect.any(String));
    expect(completeTripMock).toHaveBeenCalledWith(FULFILLMENT_ID, { expectedVersion: 3 }, expect.any(String));
    expect(submitPodMock.mock.invocationCallOrder[0]).toBeLessThan(completeTripMock.mock.invocationCallOrder[0]);
    expect(toastMock).toHaveBeenCalledWith({ kind: 'success', message: 'Đã lưu chứng từ giao hàng.' });
  });

  // SIL-697 RE-OPEN (owner 07:42 27/11): thiếu bộ chứng từ → chặn trước
  // (KB §4.2.4/§4.2.6) — không nộp nháp, không hoàn thành.
  it('SIL-697 re-open: no submission at all blocks completion — disabled button, nothing writes', async () => {
    useDriverTaskDetailMock.mockReturnValue({
      // No currentPod at all: the driver never opened the e-POD screen.
      data: makeTaskDetail({ currentPod: null, podHistory: [] }),
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });
    renderPage();

    const complete = await screen.findByRole('button', { name: 'HOÀN THÀNH CHUYẾN' });
    expect(complete).toBeDisabled();
    fireEvent.click(complete);

    // No submission exists and the evidence set is missing — nothing
    // submits and the trip never completes.
    expect(submitPodMock).not.toHaveBeenCalled();
    expect(completeTripMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('driver-journey-board')).toBeNull();
  });

  // SIL-918 (KB §3.5.2, audit 24/11): hàng lẻ carries no container — its
  // evidence set is the biên bản alone, so an uploaded phiếu bãi does not
  // satisfy anything and the grid receives the LCL mode.
  it('SIL-918: an LCL trip without its biên bản blocks completion and feeds the POD grid cargoMode=LCL', async () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({
        currentPod: makePod([{ fileType: 'YARD_OR_DROP_RECEIPT' }]),
        podHistory: [],
        fulfillment: { id: FULFILLMENT_ID, documentNumber: 'BILL-LCL-55', driverNotes: null, modeLabel: 'LCL' },
      }),
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });
    renderPage();

    // The footer copy names the LCL set only — no phiếu bãi wording anywhere.
    expect(screen.queryByText(/Phiếu bãi \/ phiếu hạ/)).toBeNull();
    // React's render pass carries a trailing ref slot — assert the props arg.
    expect(podSubmissionMock.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ cargoMode: 'LCL' }));

    // The out-of-set phiếu bãi satisfies nothing (SIL-1110): the biên bản
    // is missing, so the gate blocks — no submit, no complete.
    const complete = await screen.findByRole('button', { name: 'HOÀN THÀNH CHUYẾN' });
    expect(complete).toBeDisabled();
    fireEvent.click(complete);
    expect(submitPodMock).not.toHaveBeenCalled();
    expect(completeTripMock).not.toHaveBeenCalled();
  });

  // SIL-1515 (EPOD-01) — OFF law on the standalone e-POD view ("trang tải
  // chứng từ"): with require_epod_on_complete off the completion card reads
  // TÙY CHỌN, no blocking wording survives, and Hoàn tất opens with 0 files.
  it('EPOD-01 OFF (FCL): the e-POD view reads optional everywhere and Hoàn tất opens with 0 files', async () => {
    useEpodConfigMock.mockReturnValue({ data: { requireEpodOnComplete: false, updatedAt: null } });
    renderPage();

    expect(await screen.findByTestId('trip-pod-submission')).toBeTruthy();
    // The completion card states the optional status…
    expect(screen.getByText(/TÙY CHỌN theo cấu hình giai đoạn này/)).toBeTruthy();
    // …no blocking wording and no missing-category list survives…
    expect(screen.queryByText(/bắt buộc — thiếu nhóm nào/)).toBeNull();
    expect(screen.queryByText(/cần bổ sung đủ trước khi nộp/)).toBeNull();
    expect(screen.queryByText('Chưa có Phiếu bãi / phiếu hạ')).toBeNull();
    expect(screen.queryByText('Chưa có Biên bản giao nhận có ký nhận')).toBeNull();
    // …the evidence card receives the switch so its badges flip too…
    expect(podSubmissionMock.mock.calls.at(-1)?.[0].epodRequired).toBe(false);
    // …and the CTA is OPEN with zero files.
    const complete = screen.getByRole('button', { name: 'HOÀN THÀNH CHUYẾN' });
    expect(complete).toBeEnabled();
    fireEvent.click(complete);
    await waitFor(() => expect(completeTripMock).toHaveBeenCalled());
  });

  it('EPOD-01 OFF (LCL): the biên bản-only view reads optional and passes the switch to the evidence card', async () => {
    useEpodConfigMock.mockReturnValue({ data: { requireEpodOnComplete: false, updatedAt: null } });
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({
        currentPod: makePod([]),
        podHistory: [],
        fulfillment: { id: FULFILLMENT_ID, documentNumber: 'BILL-LCL-55', driverNotes: null, modeLabel: 'LCL' },
      }),
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });
    renderPage();

    await screen.findByTestId('trip-pod-submission');
    expect(screen.getByText(/TÙY CHỌN theo cấu hình giai đoạn này/)).toBeTruthy();
    expect(screen.queryByText(/bắt buộc — thiếu nhóm nào/)).toBeNull();
    expect(screen.queryByText(/cần bổ sung đủ trước khi nộp/)).toBeNull();
    expect(screen.queryByText(/Phiếu bãi \/ phiếu hạ/)).toBeNull();
    expect(podSubmissionMock.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({ cargoMode: 'LCL', epodRequired: false }),
    );
    expect(screen.getByRole('button', { name: 'HOÀN THÀNH CHUYẾN' })).toBeEnabled();
  });

  // SIL-697 re-open (owner 27/11): thiếu 1 trong 2 loại file → không nộp
  // nháp + thông báo cần đủ file (QA repro R8B-697-B).
  it('SIL-697 re-open: yard-receipt-only draft (1/2) never submits or completes — the gap is named', async () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({ currentPod: makePod([{ fileType: 'YARD_OR_DROP_RECEIPT' }]), podHistory: [] }),
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });
    renderPage();

    const complete = await screen.findByRole('button', { name: 'HOÀN THÀNH CHUYẾN' });
    expect(complete).toBeDisabled();
    fireEvent.click(complete);

    // The missing group is named on screen and nothing writes.
    expect(screen.getByText('Chưa có Biên bản giao nhận có ký nhận')).toBeTruthy();
    expect(submitPodMock).not.toHaveBeenCalled();
    expect(completeTripMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('driver-journey-board')).toBeNull();
  });

  // SIL-638 TC9 (id 742): unlock must happen the moment the driver confirms
  // completion — even through the DRAFT path. SIL-697: the draft must carry
  // BOTH required file types; the submit-then-complete chain and the board
  // invalidation (Lệnh 2 unlock) stay pinned on a compliant draft.
  it('TC9: completes through a both-files DRAFT — submit then complete, board invalidated for the unlock', async () => {
    useDriverTaskDetailMock.mockReturnValue({
      // A DRAFT exists with both required file types uploaded.
      data: makeTaskDetail({ currentPod: makePod([{ fileType: 'YARD_OR_DROP_RECEIPT' }, { fileType: 'SIGNED_DELIVERY_NOTE' }]), podHistory: [] }),
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    renderPage(client);

    const complete = await screen.findByRole('button', { name: 'HOÀN THÀNH CHUYẾN' });
    expect(complete.hasAttribute('disabled')).toBe(false);
    fireEvent.click(complete);

    expect(await screen.findByTestId('driver-journey-board')).toBeTruthy();
    expect(submitPodMock).toHaveBeenCalledWith(FULFILLMENT_ID, 22, { expectedVersion: 2 }, expect.any(String));
    expect(completeTripMock).toHaveBeenCalledWith(FULFILLMENT_ID, { expectedVersion: 3 }, expect.any(String));
    expect(submitPodMock.mock.invocationCallOrder[0]).toBeLessThan(completeTripMock.mock.invocationCallOrder[0]);
    expect(toastMock).toHaveBeenCalledWith({ kind: 'success', message: 'Hoàn tất chuyến hàng thành công!' });
    // The unlock channel: the board + day view refetch BEFORE navigating back,
    // so the Lệnh 2 card reads unlocked immediately (no 5-minute stale mask).
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.driver.journeyBoard });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.driver.pairedOrders });
  });

  it.each(['submit', 'complete'])('keeps the driver on the POD screen when %s fails', async (stage) => {
    const error = new Error('Không thể lưu, vui lòng thử lại.');
    (stage === 'submit' ? submitPodMock : completeTripMock).mockRejectedValue(error);
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({ currentPod: makePod([{ fileType: 'YARD_OR_DROP_RECEIPT' }, { fileType: 'SIGNED_DELIVERY_NOTE' }]) }),
      isLoading: false, error: null, isError: false, refetch: refetchMock,
    });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'HOÀN THÀNH CHUYẾN' }));
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith({ kind: 'error', message: error.message }));
    expect(screen.queryByTestId('driver-journey-board')).toBeNull();
    expect(screen.getByTestId('trip-pod-submission')).toBeTruthy();
    if (stage === 'submit') expect(completeTripMock).not.toHaveBeenCalled();
  });

  it('shows the accounting-lock banner and disables completion while locked', async () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({
        accountingLock: {
          billingDocumentId: 7,
          billingDocumentNumber: 'DN-0007',
          activatedByName: 'Kế toán Anh',
          activatedAt: '2026-08-01T02:00:00.000Z',
          reason: 'Chốt kỳ tháng 7',
        },
        currentPod: makePod([
          { fileType: 'YARD_OR_DROP_RECEIPT' },
          { fileType: 'SIGNED_DELIVERY_NOTE' },
        ]),
      }),
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });

    renderPage();

    expect(await screen.findByRole('status', { name: 'Lô hàng đã khóa kế toán' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'HOÀN THÀNH CHUYẾN' }).hasAttribute('disabled')).toBe(true);
    expect(podSubmissionMock.mock.lastCall?.[0].readOnlyReason).toBe('Lô hàng đã khóa kế toán. Không thể thay đổi chứng từ.');
  });

  it('parses the dispatch note — task tags render as chips, manual text as the note', () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({
        knownTagLabels: ['BỐC HÀNG'],
        fulfillment: { id: FULFILLMENT_ID, driverNotes: 'BỐC HÀNG\nGọi cổng 2' },
      }),
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });
    renderPage();

    expect(screen.getByTestId('pod-operation-chips')).toBeTruthy();
    expect(screen.getByTestId('pod-operation-chips').textContent).toContain('BỐC HÀNG');
    expect(screen.getByText('Gọi cổng 2')).toBeTruthy();
    // The composed raw note must never leak as a literal blob.
    expect(screen.queryByText('BỐC HÀNG\nGọi cổng 2')).toBeNull();
  });

  it('renders a tags-only dispatch note as chips without an empty note paragraph', () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({
        knownTagLabels: ['BỐC HÀNG'],
        fulfillment: { id: FULFILLMENT_ID, driverNotes: 'BỐC HÀNG' },
      }),
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });
    renderPage();

    expect(screen.getByTestId('pod-operation-chips')).toBeTruthy();
    // Exactly one rendering of the tag (the chip) — no raw note paragraph.
    expect(screen.getAllByText('BỐC HÀNG')).toHaveLength(1);
    expect(document.querySelector('.driver-trip-pod-note p')).toBeNull();
  });

  it('DRV-FOLLOWUP-001 blocks completion during document preparation and enables it after the operation ends', () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({ currentPod: makePod([{ fileType: 'YARD_OR_DROP_RECEIPT' }, { fileType: 'SIGNED_DELIVERY_NOTE' }]) }),
      isLoading: false, error: null, isError: false, refetch: refetchMock,
    });
    renderPage();
    const complete = screen.getByRole('button', { name: 'HOÀN THÀNH CHUYẾN' });
    expect(complete).toBeEnabled();
    act(() => podSubmissionMock.mock.lastCall?.[0].onBusyChange?.(true));
    expect(complete).toBeDisabled();
    expect(complete).toHaveTextContent('Đang lưu chứng từ…');
    fireEvent.click(complete);
    expect(submitPodMock).not.toHaveBeenCalled();
    expect(completeTripMock).not.toHaveBeenCalled();
    act(() => podSubmissionMock.mock.lastCall?.[0].onBusyChange?.(false));
    expect(complete).toBeEnabled();
  });

  it.each([
    [TripStatus.CANCELED, 'Chuyến đã hủy. Không thể thay đổi chứng từ.'],
  ])('DRV-FOLLOWUP-001 makes %s documents read-only and removes completion controls', (status, reason) => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({ status }),
      isLoading: false, error: null, isError: false, refetch: refetchMock,
    });
    renderPage();
    expect(podSubmissionMock.mock.lastCall?.[0].readOnlyReason).toBe(reason);
    expect(document.querySelector('.driver-task-footer')).toBeNull();
  });

  // SIL-684 (id 796): a COMPLETED trip with no e-POD at all must keep the
  // upload path open — the settlement chain blocks on a valid e-POD, and
  // completion no longer requires one. Read-only only starts once the
  // submission is frozen (SUBMITTED/ACCEPTED).
  it('SIL-684 keeps POD upload unlocked on a completed trip that has no submission yet', () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({ status: TripStatus.COMPLETED, currentPod: null, podHistory: [] }),
      isLoading: false, error: null, isError: false, refetch: refetchMock,
    });
    renderPage();
    expect(podSubmissionMock.mock.lastCall?.[0].readOnlyReason).toBeNull();
    expect(document.querySelector('.driver-task-footer')).toBeNull();
  });

  it('SIL-684 keeps POD upload unlocked on a completed trip with a live DRAFT and offers the submit CTA', async () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({
        status: TripStatus.COMPLETED,
        currentPod: makePod([{ fileType: 'YARD_OR_DROP_RECEIPT' }, { fileType: 'SIGNED_DELIVERY_NOTE' }]),
      }),
      isLoading: false, error: null, isError: false, refetch: refetchMock,
    });
    submitPodMock.mockResolvedValueOnce({});
    renderPage();
    expect(podSubmissionMock.mock.lastCall?.[0].readOnlyReason).toBeNull();
    const submit = screen.getByRole('button', { name: 'NỘP CHỨNG TỪ E-POD' });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(submitPodMock).toHaveBeenCalledTimes(1));
    expect(submitPodMock).toHaveBeenCalledWith(
      FULFILLMENT_ID,
      22,
      { expectedVersion: 2 },
      expect.any(String),
    );
    // Completion already happened before this screen; submit must never re-complete.
    expect(completeTripMock).not.toHaveBeenCalled();
  });

  // SIL-697 re-open (owner 27/11): nút nộp nháp cũng bị chặn khi thiếu file —
  // không nộp bản nháp thiếu chứng từ.
  it('SIL-697 re-open: the completed-trip submit CTA blocks a zero-file draft — no submit', async () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({
        status: TripStatus.COMPLETED,
        currentPod: makePod([]),
      }),
      isLoading: false, error: null, isError: false, refetch: refetchMock,
    });
    renderPage();
    const submit = screen.getByRole('button', { name: 'NỘP CHỨNG TỪ E-POD' });
    expect(submit).toBeDisabled();
    // The footer names what is missing instead of leaving a dead button.
    expect(screen.getByText('Chưa có Phiếu bãi / phiếu hạ')).toBeTruthy();
    expect(screen.getByText('Chưa có Biên bản giao nhận có ký nhận')).toBeTruthy();
    fireEvent.click(submit);
    expect(submitPodMock).not.toHaveBeenCalled();
    // Completion already happened before this screen; submit must never re-complete.
    expect(completeTripMock).not.toHaveBeenCalled();
  });

  it('SIL-684 still locks the POD form once the completed trip has a SUBMITTED submission', () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({
        status: TripStatus.COMPLETED,
        currentPod: { ...makePod([{ fileType: 'YARD_OR_DROP_RECEIPT' }]), status: TripPodStatus.SUBMITTED, submittedAt: '2026-11-06T01:00:00.000Z' },
      }),
      isLoading: false, error: null, isError: false, refetch: refetchMock,
    });
    renderPage();
    expect(podSubmissionMock.mock.lastCall?.[0].readOnlyReason).toBe('Chuyến đã hoàn thành. Bạn có thể xem hoặc tải lại chứng từ.');
    expect(document.querySelector('.driver-task-footer')).toBeNull();
  });

  it('AC-CP-KT-22 lets the API determine availability without closing the POD form', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({ currentPod: makePod([{ fileType: 'YARD_OR_DROP_RECEIPT' }, { fileType: 'SIGNED_DELIVERY_NOTE' }]) }),
      isLoading: false, error: null, isError: false, refetch: refetchMock,
    });
    submitPodMock.mockRejectedValueOnce(new Error('Máy chủ không khả dụng'));
    renderPage();
    expect(podSubmissionMock.mock.lastCall?.[0].readOnlyReason).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'HOÀN THÀNH CHUYẾN' }));
    await waitFor(() => expect(submitPodMock).toHaveBeenCalledTimes(1));
    expect(completeTripMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('trip-pod-submission')).toBeTruthy();
  });

  // Offline queue conflict/recovery tests removed — completion now uses direct API calls.
  it('UI-DC-22 warns on Back only while unsent evidence remains and preserves it on cancel', async () => {
    renderPage();
    const props = podSubmissionMock.mock.calls.at(-1)![0];
    await act(async () => props.onPendingChange?.(true));
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại' }));
    expect(await screen.findByText('Còn tệp chưa gửi. Bỏ tệp và rời trang?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Hủy|Ở lại/ }));
    expect(screen.getByTestId('trip-pod-submission')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Còn tệp chưa gửi. Bỏ tệp và rời trang?')).toBeNull());
    await act(async () => props.onPendingChange?.(false));
    fireEvent.click(screen.getByRole('button', { name: 'Quay lại' }));
    expect(screen.queryByText('Còn tệp chưa gửi. Bỏ tệp và rời trang?')).toBeNull();
  });

  it('UI-DC-25 does not silently discard a failed supplementary file when completing saved evidence', async () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({ currentPod: makePod([
        { fileType: 'YARD_OR_DROP_RECEIPT' }, { fileType: 'SIGNED_DELIVERY_NOTE' },
      ]) }), isLoading: false, isError: false, refetch: refetchMock,
    });
    renderPage();
    await act(async () => podSubmissionMock.mock.calls.at(-1)![0].onPendingChange?.(true));
    fireEvent.click(screen.getByRole('button', { name: 'HOÀN THÀNH CHUYẾN' }));
    expect(await screen.findByText('Còn tệp bổ sung chưa gửi. Bỏ tệp này và hoàn thành với chứng từ đã lưu?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(submitPodMock).not.toHaveBeenCalled();
    expect(completeTripMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('trip-pod-submission')).toBeInTheDocument();
  });

  // Card 051026230654 — completion moves the trip NEW/RUNNING → HISTORY, but
  // the journey board (list + "Lệnh mới" badge) kept its pre-completion
  // cache: the global 5-minute staleTime masked the remount refetch, so the
  // driver saw stale counts until the 15 s poll or a manual tab flip. The
  // completion must invalidate its consumers BEFORE navigating back so
  // /my-trips refetches on mount.
  it('invalidates the journey board and day view when the trip completes', async () => {
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({
        currentPod: makePod([
          { fileType: 'YARD_OR_DROP_RECEIPT' },
          { fileType: 'SIGNED_DELIVERY_NOTE' },
        ]),
      }),
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    renderPage(client);

    fireEvent.click(await screen.findByRole('button', { name: 'HOÀN THÀNH CHUYẾN' }));
    expect(await screen.findByTestId('driver-journey-board')).toBeTruthy();

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.driver.journeyBoard });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: qk.driver.pairedOrders });
  });

  it('does not invalidate the board when the completion fails', async () => {
    completeTripMock.mockRejectedValueOnce(new Error('Không thể hoàn thành chuyến.'));
    useDriverTaskDetailMock.mockReturnValue({
      data: makeTaskDetail({
        currentPod: makePod([
          { fileType: 'YARD_OR_DROP_RECEIPT' },
          { fileType: 'SIGNED_DELIVERY_NOTE' },
        ]),
      }),
      isLoading: false,
      error: null,
      isError: false,
      refetch: refetchMock,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(client, 'invalidateQueries');
    renderPage(client);

    fireEvent.click(await screen.findByRole('button', { name: 'HOÀN THÀNH CHUYẾN' }));
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith({ kind: 'error', message: 'Không thể hoàn thành chuyến.' }));
    expect(screen.queryByTestId('driver-journey-board')).toBeNull();
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: qk.driver.journeyBoard });
    expect(invalidateSpy).not.toHaveBeenCalledWith({ queryKey: qk.driver.pairedOrders });
  });

  // ─── SIL-1053 (r28d): the /pod path carries the same completion gate as
  // the strip — no more bypassing the K2.42 milestones through this footer.
  describe('SIL-1053 milestone gate on the pod completion footer', () => {
    it('thiếu mốc trên luồng lái xe tự ghi: HOÀN THÀNH CHUYẾN khóa + tooltip nêu mốc còn thiếu', async () => {
      useDriverTaskProgressMock.mockReturnValue({
        data: { items: [{ id: 1, eventType: DriverProgressEventType.ORDER_RECEIVED, occurredAt: '2026-08-29T02:45:00.000Z' }] },
        isLoading: false,
        error: null,
        refetch: vi.fn().mockResolvedValue(undefined),
      });
      renderPage();

      const button = await screen.findByRole('button', { name: 'HOÀN THÀNH CHUYẾN' });
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('title', expect.stringContaining('Còn thiếu: Lấy vỏ / Lấy hàng'));
      fireEvent.click(button);
      expect(completeTripMock).not.toHaveBeenCalled();
    });

    it('giữ nguyên lối hoàn tất suy-ra: không mốc nào ghi (chuyến điều phối khởi động) thì không bị gate', async () => {
      // SIL-697 RE-OPEN: evidence-complete fixture — this pins the milestone
      // gate's inference lane only.
      useDriverTaskDetailMock.mockReturnValue({
        data: makeTaskDetail({
          currentPod: makePod([
            { fileType: 'YARD_OR_DROP_RECEIPT' },
            { fileType: 'SIGNED_DELIVERY_NOTE' },
          ]),
        }),
        isLoading: false, error: null, isError: false, refetch: refetchMock,
      });
      renderPage();

      expect(await screen.findByRole('button', { name: 'HOÀN THÀNH CHUYẾN' })).toBeEnabled();
    });

    it('đủ 4 mốc: HOÀN THÀNH CHUYẾN mở', async () => {
      useDriverTaskProgressMock.mockReturnValue({
        data: {
          items: [
            { id: 1, eventType: DriverProgressEventType.ORDER_RECEIVED, occurredAt: '2026-08-29T02:45:00.000Z' },
            { id: 2, eventType: DriverProgressEventType.PICKED_UP, occurredAt: '2026-08-29T03:10:00.000Z' },
            { id: 3, eventType: DriverProgressEventType.LOADING_OR_RETURNING, occurredAt: '2026-08-29T05:40:00.000Z' },
            { id: 4, eventType: DriverProgressEventType.DELIVERED, occurredAt: '2026-08-29T07:05:00.000Z' },
          ],
        },
        isLoading: false,
        error: null,
        refetch: vi.fn().mockResolvedValue(undefined),
      });
      // SIL-697 RE-OPEN: evidence-complete fixture — this pins the milestone
      // gate's full-strip release only.
      useDriverTaskDetailMock.mockReturnValue({
        data: makeTaskDetail({
          currentPod: makePod([
            { fileType: 'YARD_OR_DROP_RECEIPT' },
            { fileType: 'SIGNED_DELIVERY_NOTE' },
          ]),
        }),
        isLoading: false, error: null, isError: false, refetch: refetchMock,
      });
      renderPage();

      const button = await screen.findByRole('button', { name: 'HOÀN THÀNH CHUYẾN' });
      expect(button).toBeEnabled();
      expect(button).not.toHaveAttribute('title');
    });
  });

});
