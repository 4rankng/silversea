import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DriverJourneyCard } from '../api/driverClient';

const { useDriverJourneyBoardMock, navigateMock, refetchMock } = vi.hoisted(() => ({
  useDriverJourneyBoardMock: vi.fn(),
  navigateMock: vi.fn(),
  refetchMock: vi.fn(),
}));

vi.mock('../hooks/useDriverQueries', () => ({
  useDriverJourneyBoard: useDriverJourneyBoardMock,
}));

vi.mock('../hooks/useMonth', () => ({
  useMonth: () => ({ month: 8, year: 2026 }),
}));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => navigateMock };
});

import DriverTripsPage from './DriverTripsPage';

/** The board wire shape: cards + the embedded tag pool (ticket 53a536f9). */
function board(cards: DriverJourneyCard[], knownTagLabels: string[] = []) {
  return {
    data: { items: cards, knownTagLabels },
    isLoading: false,
    error: null,
    refetch: refetchMock,
    isFetching: false,
  };
}

function card(overrides: Partial<DriverJourneyCard> = {}): DriverJourneyCard {
  return {
    fulfillmentId: 88,
    tripId: 55,
    shipmentId: 1,
    tripCode: 'TRIP-55',
    shipmentCode: 'SHP-1',
    blNumber: null,
    bookingRef: null,
    isAdHoc: false,
    bucket: 'NEW',
    classification: 'SINGLE',
    pairId: null,
    pairKind: null,
    pairOrder: null,
    pairLocked: false,
    linked: false,
    scheduledAt: '2026-08-01T07:30:00.000Z',
    factoryName: 'Nhà máy Bình Dương',
    factoryShortName: null,
    factoryAddress: null,
    loadingPortName: 'Cát Lái',
    routeName: 'Cát Lái → Bình Dương',
    dropPortName: 'Sóng Thần',
    returnDepotName: null,
    containerNumber: 'MSCU1234561',
    containerTypeName: "40'HC",
    sealNumber: 'SL001',
    cargoWeightKg: null,
    loadingType: null,
    tradeDirection: null,
    contactName: 'Nguyễn Văn A',
    contactPhone: '0901234567',
    truckPlate: '51C-12345',
    trailerPlate: '51R-67890',
    operationalNotes: null,
    ...overrides,
  };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<DriverTripsPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('DriverTripsPage', () => {
  it('journey card shows the container weight when the payload carries it (card 356)', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ cargoWeightKg: '15000' }),
    ]));
    renderPage();
    const weight = screen.getByTestId('cont-weight');
    // SIL-733: formatted in tons (standard CUS-08)
    expect(weight.textContent).toBe('15 tấn');
  });

  // SIL-815 (id 943, UAT 12/11) — the card strip is the trip's OWN container
  // list (the exact list the Chi tiết lệnh screen renders). Driver 15H-104.03:
  // card R3P-677-R showed 1 cont while the trip (and the detail) carried 2.
  // K10.22 (SIL-947, KB §10.4.5): a 2-cont trip renders ONE CARD PER
  // CONTAINER — number/type/seal/weight on each, the pair tag on EVERY card,
  // each carries its own "Sửa số cont i/n" button AND its own
  // "Xem chi tiết & Nhận lệnh" footer (the FAIL repro: both containers used
  // to share one card with a single receive button).
  it('renders a 2-cont trip as one card per container, each with its own Sửa số cont button', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({
        blNumber: 'R3P-677-R',
        // The accept footer must stay enabled: this test clicks it (SIL-1346
        // gates the CTA on missing direction/factory data).
        tradeDirection: 'EXPORT',
        containers: [
          { containerNumber: 'RTAU4011047', containerTypeName: '20DC', sealNumber: 'SL-1', cargoWeightKg: '5000' },
          { containerNumber: 'RTAU4011052', containerTypeName: null, sealNumber: null, cargoWeightKg: null },
        ],
      }),
    ]));
    renderPage();
    expect(screen.getByText('RTAU4011047')).toBeTruthy();
    expect(screen.getByText('RTAU4011052')).toBeTruthy();
    // SIL-847: a trip carrying 2 cont is the ghép-kẹp clamp — the badge reads
    // KẸP and rides EVERY per-container card (KB: "2 thẻ liền kề có dấu hiệu
    // cùng cặp").
    expect(screen.getAllByText('KẸP').length).toBe(2);
    expect(screen.queryByText('ĐƠN')).toBeNull();
    // KB §10.4.5: seal + weight on each card — a missing seal states the gap.
    expect(screen.getByText('Seal SL-1')).toBeTruthy();
    expect(screen.getByText('Chưa có số chì')).toBeTruthy();
    expect(screen.getByText('5 tấn')).toBeTruthy();
    // One edit button per container, numbered — deep-links with ?cont=N.
    expect(screen.getByRole('button', { name: /Sửa số cont 1\/2/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Sửa số cont 2\/2/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Sửa số cont 2\/2/ }));
    expect(navigateMock).toHaveBeenCalledWith('/my-trips/55?cont=2');
    // FAIL repro (Muse 25/11, SIL-947): "chỉ 1 nút nhận lệnh" — each
    // per-container card owns its own receive footer, and each lands on the
    // shared trip.
    const receiveButtons = screen.getAllByRole('button', { name: /Xem chi tiết & Nhận lệnh/ });
    expect(receiveButtons).toHaveLength(2);
    fireEvent.click(receiveButtons[1]!);
    expect(navigateMock).toHaveBeenLastCalledWith('/my-trips/55');
  });

  it('hides the per-container edit buttons on a pair-locked 2-cont card (read-only)', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({
        pairLocked: true,
        containers: [
          { containerNumber: 'RTAU4011047', containerTypeName: null, sealNumber: null, cargoWeightKg: null },
          { containerNumber: 'RTAU4011052', containerTypeName: null, sealNumber: null, cargoWeightKg: null },
        ],
      }),
    ]));
    renderPage();
    expect(screen.getByText('RTAU4011047')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Sửa số cont/ })).toBeNull();
    // TC8 law: the locked card hides the footer too.
    expect(screen.queryByRole('button', { name: /Xem chi tiết/ })).toBeNull();
  });

  it('renders the single-cont strip unchanged for a 1-cont trip (no cont cards)', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([card({ containerNumber: 'MSCU1234561', sealNumber: 'SL001' })]));
    renderPage();
    expect(screen.getByText('MSCU1234561')).toBeTruthy();
    expect(screen.queryByTestId('driver-journey-cont-cards')).toBeNull();
    expect(screen.queryByRole('button', { name: /Sửa số cont/ })).toBeNull();
  });

  // K10.22 (SIL-947, KB §10.4.5): "2 thẻ liền kề có dấu hiệu cùng cặp" — a
  // Kẹp pair of two ORDERS (R3P-677-P1 / R3P-677-P2) renders as two cards,
  // and each names its position in the pair so the driver reads them as one
  // load instead of two unrelated orders.
  it('marks the two cards of a Kẹp pair with their position in the pair', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({
        fulfillmentId: 310, tripId: 310, blNumber: 'R3P-677-P1',
        classification: 'DOUBLE', linked: true, pairId: 28, pairKind: 'KEP', pairOrder: 1,
        containerNumber: 'RTAU4011026',
      }),
      card({
        fulfillmentId: 311, tripId: 311, blNumber: 'R3P-677-P2',
        classification: 'DOUBLE', linked: true, pairId: 28, pairKind: 'KEP', pairOrder: 2,
        containerNumber: 'RTAU4011031',
      }),
    ]));
    renderPage();
    const badges = screen.getAllByTestId('pair-badge').map((el) => el.textContent);
    expect(badges).toEqual(['Cặp 1/2', 'Cặp 2/2']);
    // The pair tag still rides both cards — the position marker complements
    // it, it never replaces it.
    expect(screen.getAllByText('KẸP').length).toBe(2);
  });

  // K10.22 (SIL-947, KB §10.4.5): the per-container cards of a ghép-kẹp trip
  // carry the same pair position, so the two cards read as one clamp —
  // adjacent, in one stuck-together group, no other card between them.
  it('marks each per-container card with its position in the Kẹp pair', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({
        blNumber: 'R3P-677-R',
        containers: [
          { containerNumber: 'RTAU4011047', containerTypeName: '20DC', sealNumber: null, cargoWeightKg: '5000' },
          { containerNumber: 'RTAU4011052', containerTypeName: '20DC', sealNumber: null, cargoWeightKg: '5000' },
        ],
      }),
    ]));
    renderPage();
    const cards = Array.from(document.querySelectorAll('.driver-journey-card'));
    expect(cards.length).toBe(2);
    expect(cards[0]!.querySelector('.driver-journey-card__pair-badge')?.textContent).toBe('Cặp 1/2');
    expect(cards[1]!.querySelector('.driver-journey-card__pair-badge')?.textContent).toBe('Cặp 2/2');
    // "2 thẻ liền kề" — both cards sit in ONE clamp group (stuck together,
    // nothing between them), the same treatment a Kẹp pair of two orders gets.
    expect(cards[0]!.parentElement).toBe(cards[1]!.parentElement);
    expect(cards[0]!.parentElement!.className).toContain('driver-journey-group--clamp');
  });

  // K10.19 (SIL-946, KB §10.4.2 ⑥): nhiệm vụ/ghi chú owns a line on every
  // card — a card with no dispatch note names the gap instead of omitting
  // the row.
  it('renders the Ghi chú line with a named fallback when no dispatch note exists', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([card({ operationalNotes: null })]));
    const { container } = renderPage();
    const note = container.querySelector('.driver-journey-card__ops-note')!;
    expect(note.textContent).toBe('Ghi chú Chưa có ghi chú');
  });

  it('a board wire without the containers field renders the singular strip unchanged (skew-safe)', () => {
    const legacy = card({ containerNumber: 'MSCU1234561' }) as DriverJourneyCard & { containers?: unknown };
    delete legacy.containers;
    useDriverJourneyBoardMock.mockReturnValue(board([legacy]));
    renderPage();
    expect(screen.getByText('MSCU1234561')).toBeTruthy();
    expect(screen.queryByText('Chưa có số container')).toBeNull();
  });

  it('journey card omits the weight segment when the container is unweighted (card 356)', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ cargoWeightKg: null }),
    ]));
    renderPage();
    expect(screen.queryByTestId('cont-weight')).toBeNull();
  });
  it('journey card leads with the bill/booking code; the internal shipment code never shows (CHIEF 26/09)', () => {
    // Card 261022201006c: the app lái xe BỎ hiển thị mã chuyến (REQ-07 cũ) —
    // NO trip-code row renders at all (raw or formatted). The bill/booking
    // still leads as the display key, and the internal SHP-/QADRV- shipment
    // key still never surfaces.
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ tripCode: 'TRP-202609-0019', blNumber: 'BILL-2026-0777', shipmentCode: 'QADRV-SHP-9999' }),
    ]));
    renderPage();
    expect(screen.getByText('BILL-2026-0777')).toBeTruthy();
    expect(screen.queryByTestId('trip-code')).toBeNull();
    expect(screen.queryByText(/Mã chuyến/)).toBeNull();
    expect(screen.queryByText('TRP-202609-0019')).toBeNull();
    expect(screen.queryByText(/TRP 2026-09/)).toBeNull();
    expect(screen.queryByText('TRIP-55')).toBeNull();
    expect(screen.queryByText('QADRV-SHP-9999')).toBeNull();
  });

  it('never shows the trip code on any card — canonical, legacy or missing (card 261022201006c)', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 1, tripCode: null }),
      card({ fulfillmentId: 2, tripCode: '  TRP-C12-53-1791212851260-gvr4vb  ' }),
      card({ fulfillmentId: 3, tripCode: 'TRP-202610-0007' }),
    ]));
    renderPage();
    expect(screen.queryByTestId('trip-code')).toBeNull();
    expect(screen.queryByText(/Mã chuyến/)).toBeNull();
    expect(screen.queryByText(/TRP-C12-53/)).toBeNull();
    expect(screen.queryByText(/TRP 2026-10/)).toBeNull();
  });

  it('journey card never titles itself with the internal shipment code when no bill/booking was captured', () => {
    // The chip used to fall through to shipmentCode (SHP-YYMM-NNNNN) whenever
    // blNumber and bookingRef were empty, putting a system key where the driver
    // scans for their document number. The card now states the gap instead,
    // mirroring DriverTripHeader's rule and the app-wide pending copy.
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ blNumber: null, bookingRef: null, shipmentCode: 'SHP-2609-00042' }),
    ]));
    renderPage();
    expect(screen.getByText('Chưa có Bill/Booking')).toBeTruthy();
    expect(screen.queryByText('SHP-2609-00042')).toBeNull();
  });

  beforeEach(() => {
    navigateMock.mockReset();
    refetchMock.mockReset();
  });

  it('POLISH-DRV-02 keeps journey tabs keyboard reachable and labels the visible panel', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 1, bucket: 'NEW' }),
      card({ fulfillmentId: 2, bucket: 'RUNNING' }),
      card({ fulfillmentId: 3, bucket: 'HISTORY' }),
    ]));
    renderPage();
    const first = screen.getByRole('tab', { name: /Lệnh mới/ });
    const running = screen.getByRole('tab', { name: /Đã nhận/ });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(running).toHaveFocus();
    expect(running).toHaveAttribute('aria-selected', 'true');
    expect(first).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('tabpanel', { name: 'Đã nhận' })).toBeVisible();
    fireEvent.keyDown(running, { key: 'End' });
    expect(screen.getByRole('tab', { name: /Lịch sử/ })).toHaveFocus();
    expect(screen.getByRole('tabpanel', { name: 'Lịch sử' })).toBeVisible();
  });

  it('QA-2026-09-26-24 renders journey tab counts as plain text — no badge dot', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 1, bucket: 'NEW' }),
      card({ fulfillmentId: 2, bucket: 'NEW' }),
      card({ fulfillmentId: 3, bucket: 'HISTORY' }),
    ]));
    renderPage();
    const newTab = screen.getByRole('tab', { name: /Lệnh mới/ });
    expect(newTab.textContent).toContain('2');
    expect(newTab.querySelector('[class*="badge" i], [class*="dot" i]')).toBeNull();
    const history = screen.getByRole('tab', { name: /Lịch sử/ });
    expect(history.querySelector('[class*="badge" i], [class*="dot" i]')).toBeNull();
  });

  it('renders the card time VN-pinned — a 17:30Z trip reads 00:30 on the NEXT day', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([card({ scheduledAt: '2026-08-06T17:30:00.000Z' })]));
    renderPage();

    expect(await screen.findByText('07/08/2026 00:30')).toBeTruthy();
  });

  it('filters history by the completion month rather than the planned departure month', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ tripId: 51, fulfillmentId: 91, bucket: 'HISTORY', factoryName: 'Completed in August', scheduledAt: '2026-07-31T02:00:00Z', historyAt: '2026-08-01T02:00:00Z' }),
      card({ tripId: 52, fulfillmentId: 92, bucket: 'HISTORY', factoryName: 'Completed in July', scheduledAt: '2026-08-01T02:00:00Z', historyAt: '2026-07-31T02:00:00Z' }),
    ]));
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /Lịch sử/ }));
    expect(screen.getByText('Completed in August')).toBeVisible();
    expect(screen.queryByText('Completed in July')).toBeNull();
  });

  it('keeps out-of-month cards of every bucket off the board (belt parity with the server month scope)', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ tripId: 53, fulfillmentId: 93, bucket: 'NEW', factoryName: 'Late July order', scheduledAt: '2026-07-30T01:00:00Z', historyAt: '2026-07-30T01:00:00Z' }),
      card({ tripId: 54, fulfillmentId: 94, bucket: 'RUNNING', factoryName: 'January run', scheduledAt: '2027-01-22T01:00:00Z', historyAt: '2027-01-22T01:00:00Z' }),
      card({ tripId: 55, fulfillmentId: 95, bucket: 'NEW', factoryName: 'August order', scheduledAt: '2026-08-05T01:00:00Z', historyAt: '2026-08-05T01:00:00Z' }),
    ]));
    renderPage();
    expect(screen.queryByText('Late July order')).toBeNull();
    expect(screen.getByText('August order')).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: /Đã nhận/ }));
    expect(screen.queryByText('January run')).toBeNull();
  });

  it('VID-DRV-05 clearly identifies an unconfirmed schedule instead of an ambiguous dash', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([card({ scheduledAt: null, historyAt: '2026-08-05T02:00:00.000Z' })]));
    renderPage();
    expect(screen.getByText('Chưa chốt lịch')).toBeTruthy();
  });

  it('renders the Trả rỗng port line when the card carries a distinct return depot', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([card({ returnDepotName: 'Bãi JJ LOGISTICS' })]));
    renderPage();

    const depotLine = await screen.findByText(/Bãi JJ LOGISTICS/);
    expect(depotLine.textContent).toContain('Trả rỗng');
  });

  it.each([
    ['Bãi trả rỗng', 'Nhà máy nhận hàng', 'Bãi trả rỗng'],
    ['Cùng một cảng', 'Cùng một cảng', 'Cùng một cảng'],
    // Card 091026190530 (FB-082): no distinct depot → the drop point IS the
    // Hạ value (the old "Chưa có nơi trả rỗng" pin superseded by the
    // 2026-09-18 delivery-stage ruling — the return-depot stage is dead).
    [null, 'Nhà máy nhận hàng', 'Nhà máy nhận hàng'],
  ])('IMPORT Hạ resolves to %s without a duplicate return row (card 091026190530)', (depot, delivery, expected) => {
    useDriverJourneyBoardMock.mockReturnValue(board([card({ tradeDirection: 'IMPORT', returnDepotName: depot, dropPortName: delivery })]));
    renderPage();
    const drop = screen.getByText('Hạ').parentElement!;
    expect(drop.textContent).toBe(`Hạ ${expected}`);
    expect(screen.queryByText('Trả rỗng')).toBeNull();
    // Card 121026141020 (FB-082 retest): the "Giao hàng" chip is gone — a
    // drop-chain-fed chip could only repeat the Hạ chip beside it; the
    // delivery destination is the factory, which the card headline names.
    expect(screen.queryByText('Giao hàng')).toBeNull();
  });

  it('DRV-R01 keeps uppercase tasks and multiline driver notes on separate rows', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([card({ operationalNotes: 'Đảo vỏ; Kiểm hóa\nGọi chị An trước khi đến\nKiểm tra seal tại kho' })], ['Đảo vỏ', 'Kiểm hóa']));
    const { container } = renderPage();
    const tasks = container.querySelector('.driver-journey-card__ops')!;
    expect(tasks.textContent).toBe('Tác vụĐẢO VỎKIỂM HÓA');
    const note = container.querySelector('.driver-journey-card__ops-note')!;
    expect(note.textContent).toBe('Ghi chú Gọi chị An trước khi đến\nKiểm tra seal tại kho');
    expect(note.previousElementSibling).toBe(tasks);
  });

  it('shows the New Orders tab by default with tab counts', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([card({ fulfillmentId: 1, bucket: 'NEW' }), card({ fulfillmentId: 2, bucket: 'RUNNING' }), card({ fulfillmentId: 3, bucket: 'HISTORY' })]));
    renderPage();

    expect(await screen.findByText('Nhà máy Bình Dương')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Lệnh mới/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('renders each Layer-1 card field per the spec layout', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([card()]));
    renderPage();

    // Card time is pinned to Vietnam wall-clock (Asia/Ho_Chi_Minh) — the
    // assertion is a fixed string, NOT device-local, so a runner in any
    // timezone proves the pin: 07:30Z = 14:30 VN on 01/08.
    const expectedTime = '01/08/2026 14:30';

    expect(await screen.findByText('ĐƠN')).toBeTruthy();
    expect(screen.getByText('Giờ chạy:')).toBeTruthy();
    expect(screen.getByText(expectedTime)).toBeTruthy();
    expect(screen.getByText(/Nhà máy Bình Dương/)).toBeTruthy();
    expect(screen.getByText(/Cát Lái → Bình Dương/)).toBeTruthy();
    // Compact card per mockup: contact + Đầu kéo/Mooc live on the detail
    // page, not the Layer-1 card.
    expect(screen.queryByText(/Nguyễn Văn A/)).toBeNull();
    expect(screen.queryByText(/0901234567/)).toBeNull();
    expect(screen.queryByText(/51C-12345/)).toBeNull();
    expect(screen.queryByText(/51R-67890/)).toBeNull();
    expect(screen.getByText(/MSCU1234561/)).toBeTruthy();
    expect(screen.getByText(/Seal SL001/)).toBeTruthy();
  });

  it('navigates to the trip detail by TRIP id when a card footer is pressed (20260915_1)', async () => {
    // Direction + factory present: the SIL-1346 accept gate stays open.
    useDriverJourneyBoardMock.mockReturnValue(board([card({ tripId: 55, fulfillmentId: 42, tradeDirection: 'EXPORT' })]));
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /Xem chi tiết & Nhận lệnh/ }));
    // Card 20260915_1: the detail route carries the TRIP id; the page resolves
    // fulfillmentId from the trip payload (works for ad-hoc trips too).
    expect(navigateMock).toHaveBeenCalledWith('/my-trips/55');
  });

  // SIL-1346 (audit 28/11): the Tháng chip scopes the board SERVER-side — the
  // page passes its month/year into the fetch hook so out-of-month lô
  // (30/10/2026, 22/01/2027 under Tháng 11) never load at all.
  it('scopes the journey board fetch with the selected month and year', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([]));
    renderPage();
    expect(useDriverJourneyBoardMock).toHaveBeenCalledWith(8, 2026);
  });

  // SIL-1346 (audit 28/11): a lệnh whose data dispatch never filled — no
  // chiều (the same field that drives the "Chưa xác định chiều chuyến"
  // guidance) or no factory headline — cannot be accepted. The CTA disables
  // with a muted reason instead of a click that strands the driver mid-flow.
  it('disables the accept CTA with a dispatch hint when direction and factory are missing', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ factoryName: null, factoryShortName: null, tradeDirection: null }),
    ]));
    renderPage();

    const footer = await screen.findByRole('button', { name: /Xem chi tiết & Nhận lệnh/ });
    expect(footer).toBeDisabled();
    const hint = screen.getByTestId('driver-journey-accept-gate');
    expect(hint.textContent).toContain('chưa xác định chiều chuyến (nhập/xuất)');
    expect(hint.textContent).toContain('chưa có tên nhà máy');
    expect(hint.textContent).toContain('liên hệ điều phối viên');
    // The gate hint rides ABOVE the CTA (footer group pin): a tail below the
    // button un-pins it and drifted row-8 buttons 62px apart (fail 29/11).
    expect(hint.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // A gated CTA cannot navigate: the click stays a no-op.
    fireEvent.click(footer);
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('disables the accept CTA for an undirected trip even when the factory is present', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ tradeDirection: null }),
    ]));
    renderPage();

    const footer = await screen.findByRole('button', { name: /Xem chi tiết & Nhận lệnh/ });
    expect(footer).toBeDisabled();
    expect(screen.getByTestId('driver-journey-accept-gate').textContent).not.toContain('nhà máy');
  });

  it('keeps the accept CTA enabled once direction and factory data are present', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ tradeDirection: 'IMPORT' }),
    ]));
    renderPage();

    const footer = await screen.findByRole('button', { name: /Xem chi tiết & Nhận lệnh/ });
    expect(footer).toBeEnabled();
    expect(screen.queryByTestId('driver-journey-accept-gate')).toBeNull();
  });

  it('never gates the view-only footer of accepted or history cards', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 1, bucket: 'RUNNING', tradeDirection: null, factoryName: null }),
      card({ fulfillmentId: 2, bucket: 'HISTORY', tradeDirection: null, factoryName: null }),
    ]));
    renderPage();

    fireEvent.click(screen.getByRole('tab', { name: /Đã nhận/ }));
    expect(await screen.findByRole('button', { name: /^Xem chi tiết$/ })).toBeEnabled();
    fireEvent.click(screen.getByRole('tab', { name: /Lịch sử/ }));
    expect(await screen.findByRole('button', { name: /^Xem chi tiết$/ })).toBeEnabled();
    expect(screen.queryByTestId('driver-journey-accept-gate')).toBeNull();
  });

  it('tags sibling linked cards with KẸP and groups them visually', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 10, shipmentId: 5, linked: true, containerNumber: 'CONT-A' }),
      card({ fulfillmentId: 11, shipmentId: 5, linked: true, containerNumber: 'CONT-B' }),
    ]));
    renderPage();

    expect(await screen.findAllByText('KẸP')).toHaveLength(2);
    expect(screen.getByText(/CONT-A/)).toBeTruthy();
    expect(screen.getByText(/CONT-B/)).toBeTruthy();
  });

  // SIL-1135 (KB Ch.4 §4.2.2) — supersedes the SIL-636 strip ruling: the
  // ĐƠN/KẸP/KẾT HỢP label LEADS the card in the identity block (beside Bill
  // + Giờ chạy) and never rides the container line again.
  it('SIL-1135: the KẸP label leads the identity block of both pair cards, off the container strip', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 10, tripId: 70, pairId: 9, pairKind: 'KEP', containerNumber: 'KEPA1234567' }),
      card({ fulfillmentId: 11, tripId: 71, pairId: 9, pairKind: 'KEP', containerNumber: 'KEPB1234567' }),
    ]));
    renderPage();

    const tags = await screen.findAllByText('KẸP');
    expect(tags).toHaveLength(2);
    for (const tag of tags) {
      // "đứng đầu thẻ trong khối nhận diện ① cùng lịch chạy": the tag's row
      // is the card header (Bill + Giờ chạy), before the factory line.
      expect(tag.closest('div')?.className).toContain('driver-journey-card__header');
      // First element of the card — ahead of the bill chip.
      expect(tag.parentElement?.firstElementChild).toBe(tag);
      // Never container data: no tag inside the strip anymore.
      expect(tag.closest('p.driver-journey-card__container')).toBeNull();
    }
    // Both pair members carry it (never a Trip_ID-based identity).
    expect(screen.getByText('KEPA1234567')).toBeTruthy();
    expect(screen.getByText('KEPB1234567')).toBeTruthy();
  });

  it('tags COMBINED classifications as KẾT HỢP and LCL as LẺ', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 20, classification: 'COMBINED' }),
      card({ fulfillmentId: 21, classification: 'LCL' }),
    ]));
    renderPage();

    expect(await screen.findByText('KẾT HỢP')).toBeTruthy();
    expect(screen.getByText('LẺ')).toBeTruthy();
  });

  it('tags LCL_PICKUP as LẤY LẺ, and keeps it off the KẸP linked fallback', async () => {
    // An LCL row is never a kẹp member, so without its own branch the
    // `linked` fallback would mislabel the empty-shell run as KẸP.
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 22, classification: 'LCL_PICKUP', linked: true }),
    ]));
    renderPage();

    expect(await screen.findByText('LẤY LẺ')).toBeTruthy();
    expect(screen.queryByText('KẸP')).toBeNull();
  });

  // SIL-638 TC8 (id 742): the locked Lệnh 2 card renders the DOC's own
  // unlock sentence and is READ-ONLY — its action footer is hidden, while
  // the active Lệnh 1 card keeps its affordance (BE still 409s as the hard
  // sequencing backstop; the FE must not offer the fight).
  it('locks the KẾT HỢP second card read-only with the unlock sentence until Lệnh 1 completes', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 60, tripId: 80, pairId: 7, pairKind: 'KET_HOP', pairOrder: 1, pairLocked: false, containerNumber: 'KEPA1234567' }),
      card({ fulfillmentId: 61, tripId: 81, pairId: 7, pairKind: 'KET_HOP', pairOrder: 2, pairLocked: true, containerNumber: 'KEPB1234567' }),
    ]));
    renderPage();

    // Both pair members carry the [KẾT HỢP] tag (SIL-636 ruling).
    expect(await screen.findAllByText('KẾT HỢP')).toHaveLength(2);
    // The DOC's exact unlock sentence on the locked card.
    expect(screen.getByText('Cần hoàn thành trả hàng lệnh trước để mở khóa')).toBeTruthy();
    expect(screen.queryByText('Đang chờ Lệnh 1 hoàn thành trả hàng')).toBeNull();
    // Lệnh 1 (active) keeps its action; Lệnh 2 (locked) has none — exactly
    // one footer exists across the pair, and it is Lệnh 1's accept CTA.
    expect(screen.getAllByRole('button', { name: /Xem chi tiết & Nhận lệnh/ })).toHaveLength(1);
    expect(document.querySelectorAll('.driver-journey-card__footer')).toHaveLength(1);
    // The locked card's content still identifies the order (read-only ≠
    // hidden): the cont number renders without any control beside it.
    expect(screen.getByText('KEPB1234567')).toBeTruthy();
  });

  // SIL-638 TC4 (id 742): both Kẹp cards render as ONE stuck-together combo
  // in the day list, both ACTIVE — no lock note, both footers navigable — and
  // the driver may act on Cont B before Cont A without any order enforcement.
  it('TC4: renders the Kẹp pair as one active combo — order-free footers, no lock', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      // Both footers get clicked — the SIL-1346 accept gate must stay open.
      card({ fulfillmentId: 10, tripId: 70, pairId: 9, pairKind: 'KEP', containerNumber: 'KEPA1234567', tradeDirection: 'EXPORT' }),
      card({ fulfillmentId: 11, tripId: 71, pairId: 9, pairKind: 'KEP', containerNumber: 'KEPB1234567', tradeDirection: 'EXPORT' }),
    ]));
    renderPage();

    // One clamp group holds exactly the two pair cards (the combo).
    const groups = document.querySelectorAll('.driver-journey-group--clamp');
    expect(groups).toHaveLength(1);
    expect(groups[0].querySelectorAll('.driver-journey-card')).toHaveLength(2);
    // [KẸP] rides the container row on BOTH cards (SIL-636).
    expect(await screen.findAllByText('KẸP')).toHaveLength(2);
    // Neither card is locked or muted: no lock note anywhere.
    expect(screen.queryByText('Cần hoàn thành trả hàng lệnh trước để mở khóa')).toBeNull();
    // Order-free: the driver taps Cont B's card FIRST and still lands on ITS
    // trip — the same freedom in reverse for Cont A.
    const footers = screen.getAllByRole('button', { name: /Xem chi tiết & Nhận lệnh/ });
    expect(footers).toHaveLength(2);
    fireEvent.click(footers[1]);
    expect(navigateMock).toHaveBeenLastCalledWith('/my-trips/71');
    fireEvent.click(footers[0]);
    expect(navigateMock).toHaveBeenLastCalledWith('/my-trips/70');
  });

  it('labels ad-hoc lots "Chạy ngoài" next to the tag and leaves regular lots unlabeled', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 30, isAdHoc: true }),
      card({ fulfillmentId: 31, isAdHoc: false }),
    ]));
    renderPage();

    expect(await screen.findByText('Chạy ngoài')).toBeTruthy();
    expect(screen.getAllByText('Chạy ngoài')).toHaveLength(1);
  });

  it('footer CTA follows the card bucket per the prod mockup (8d8e224a)', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([card({ fulfillmentId: 30, bucket: 'RUNNING' }), card({ fulfillmentId: 31, bucket: 'HISTORY' }), card({ fulfillmentId: 32, bucket: 'NEW' })]));
    renderPage();

    // NEW cards carry the accept CTA; accepted/history cards show plain detail.
    expect(await screen.findByRole('button', { name: /Xem chi tiết & Nhận lệnh/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /Đã nhận/ }));
    expect(await screen.findByRole('button', { name: /^Xem chi tiết$/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /Lịch sử/ }));
    expect(await screen.findByRole('button', { name: /^Xem chi tiết$/ })).toBeTruthy();
  });

  it('renders operation task chips from the board-embedded tag pool', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board(
      [card({ operationalNotes: 'ĐẶT ĐẦU; ĐẢO VỎ; ghi chú thêm' })],
      ['ĐẶT ĐẦU', 'ĐẢO VỎ'],
    ));
    renderPage();

    expect(await screen.findByText('ĐẶT ĐẦU')).toBeTruthy();
    expect(screen.getByText('ĐẢO VỎ')).toBeTruthy();
    // Free text renders as a separate line, not a chip
    expect(screen.getByText('ghi chú thêm')).toBeTruthy();
  });

  it('renders v2 two-line notes as chips + free text (851e8f7d)', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board(
      [card({ operationalNotes: 'ĐẶT ĐẦU; ĐẢO VỎ\nvào kho mang mũ bảo hộ, cân tại cầu 3' })],
      ['ĐẶT ĐẦU', 'ĐẢO VỎ'],
    ));
    renderPage();

    expect(await screen.findByText('ĐẶT ĐẦU')).toBeTruthy();
    expect(screen.getByText('ĐẢO VỎ')).toBeTruthy();
    // The free-text line renders without the tag line glued to it.
    expect(screen.getByText('vào kho mang mũ bảo hộ, cân tại cầu 3')).toBeTruthy();
    expect(screen.queryByText(/ĐẶT ĐẦU; ĐẢO VỖ/)).toBeNull();
  });

  it('hides operation tasks section when operationalNotes is null', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([card({ operationalNotes: null })]));
    renderPage();

    await screen.findByText('Nhà máy Bình Dương');
    expect(screen.queryByText('ĐẶT ĐẦU')).toBeNull();
  });

  it('prefers factoryShortName over factoryName when present', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([card({ factoryName: 'Nhà máy Rất Dài Hà Nội', factoryShortName: 'Hà Nội' })]));
    renderPage();

    expect(await screen.findByText('Hà Nội')).toBeTruthy();
    expect(screen.queryByText('Nhà máy Rất Dài Hà Nội')).toBeNull();
  });

  it('shows the empty-state message when a tab has no cards', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([]));
    renderPage();

    expect(await screen.findByText(/Chưa có lệnh mới nào được giao\./)).toBeTruthy();
  });

  it('switches tabs and shows the Running bucket', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([card({ fulfillmentId: 1, bucket: 'NEW', factoryName: 'Nhà máy A' }), card({ fulfillmentId: 2, bucket: 'RUNNING', factoryName: 'Nhà máy B' })]));
    renderPage();

    fireEvent.click(await screen.findByRole('tab', { name: /Đã nhận/ }));
    expect(await screen.findByText('Nhà máy B')).toBeTruthy();
    expect(screen.queryByText('Nhà máy A')).toBeNull();
  });

  // Container-row 3rd column: ĐÓNG/TRẢ from shipments.trade_direction
  // (EXPORT → ĐÓNG, IMPORT → TRẢ, unknown → em-dash). The leg handling-type
  // loadingType is a DIFFERENT axis and must not drive the pill.
  it('renders the ĐÓNG / TRẢ pill from tradeDirection with an em-dash fallback', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 1, tradeDirection: 'EXPORT' }),
      card({ fulfillmentId: 2, tradeDirection: 'IMPORT' }),
      // Axis guard: a loadingType without a trade direction still shows '—'.
      card({ fulfillmentId: 3, loadingType: 'HANG', tradeDirection: null }),
    ]));
    renderPage();

    expect(await screen.findByText('ĐÓNG')).toBeTruthy();
    expect(screen.getByText('TRẢ')).toBeTruthy();
    const pills = screen.getAllByTestId('load-type');
    expect(pills).toHaveLength(3);
    expect(pills[2].textContent).toBe('—');
  });

  // The pill also surfaces on the Đã nhận tab (same card component) — and
  // stands alone without a cont (number, seal AND type all unknown, else the
  // known type would keep the strip rendered).
  it('shows the TRẢ pill on an accepted cont-less card', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 7, bucket: 'RUNNING', tradeDirection: 'IMPORT', containerNumber: null, sealNumber: null, containerTypeName: null }),
    ]));
    renderPage();

    fireEvent.click(await screen.findByRole('tab', { name: /Đã nhận/ }));
    expect(await screen.findByText('TRẢ')).toBeTruthy();
    expect(screen.getAllByTestId('load-type')).toHaveLength(1);
  });

  // Unassigned number with a known type: the strip still renders — the type
  // carries the container identity and the concise pending label holds the
  // number slot until dispatch saves one.
  it('renders the container type with "Chưa có số container" while the number is unassigned', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ containerNumber: null, sealNumber: null, containerTypeName: "40'HC", tradeDirection: 'EXPORT' }),
    ]));
    renderPage();

    expect(await screen.findByText('Chưa có số container')).toBeTruthy();
    expect(screen.getByText("40'HC")).toBeTruthy();
    expect(screen.queryByText(/MSCU1234561/)).toBeNull();
    // The pill rides the strip as its 3rd column while the number is pending.
    expect(screen.getAllByTestId('load-type')).toHaveLength(1);
    expect(screen.getByTestId('load-type').textContent).toBe('ĐÓNG');
  });

  // Honest empty state: number AND type unknown → no identifier strip at
  // all — a pending label alone would promise a type that doesn't exist.
  it('renders no container strip when both number and type are unknown', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ containerNumber: null, sealNumber: null, containerTypeName: null }),
    ]));
    renderPage();

    await screen.findByText(/Nhà máy Bình Dương/);
    expect(screen.queryByText('Chưa có số container')).toBeNull();
    expect(document.querySelector('.driver-journey-card__container')).toBeNull();
    // tradeDirection is null on this card → not even the pill-only row.
    expect(screen.queryByTestId('load-type')).toBeNull();
  });

  // Criteria 1+2: the factory abbreviation is a bold standalone header and
  // the ROUTE a standalone line right under it — no inline "NHÀ MÁY:"/
  // "TUYẾN:" label prefixes, and never the factory street address (that
  // renders in the detail factory block, not on the compact card).
  it('renders factory as the bold standalone header and route as its own line', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({
        factoryShortName: 'ASKEY-2',
        factoryName: 'Công ty TNHH Askey - Nhà máy 2',
        factoryAddress: 'Đường HS7, KCN Việt Nam - Singapore II',
        routeName: 'Cát Lái → Bình Dương',
      }),
    ]));
    renderPage();

    const factory = await screen.findByText(/ASKEY-2/);
    const header = factory.closest('.driver-journey-card__factory--headline');
    expect(header).toBeTruthy();
    expect(header!.textContent).not.toContain('NHÀ MÁY:');

    const route = document.querySelector('.driver-journey-card__route');
    expect(route).toBeTruthy();
    expect(route!.textContent).toContain('Cát Lái → Bình Dương');
    expect(route!.textContent).not.toContain('Đường HS7');
    // The street address renders nowhere on the card at all.
    expect(screen.queryByText(/Đường HS7/)).toBeNull();
  });

  // Criterion 4: the ports row carries the NÂNG/HẠ labels with the lift and
  // drop port names beside them.
  it('renders the NÂNG/HẠ ports row with lift and drop port names', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([card({})]));
    renderPage();

    const lift = await screen.findByText('Nâng');
    expect(lift.closest('.driver-journey-card__port')!.textContent).toContain('Cát Lái');
    const drop = screen.getByText('Hạ');
    expect(drop.closest('.driver-journey-card__port')!.textContent).toContain('Sóng Thần');
  });

  // K4.42 (SIL-1136, QA R5 28/11 build deb08aa9): a trip whose cảng nâng/hạ
  // are genuinely undetermined (null/null, chiều null) used to render NO
  // ports row at all — the driver saw the container line jump straight to
  // GHI CHÚ. The card now mirrors the detail screen's SIL-1069 law: both
  // points read "Chưa có thông tin" and the supplementary guidance (driver
  // has no lot-edit right) points at dispatch.
  it('renders the undetermined-direction card with "Chưa có thông tin" ports and dispatch guidance (K4.42, SIL-1136)', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ loadingPortName: null, dropPortName: null, returnDepotName: null, tradeDirection: null }),
    ]));
    renderPage();

    const lift = await screen.findByText('Nâng');
    expect(lift.closest('.driver-journey-card__port')!.textContent).toBe('Nâng Chưa có thông tin');
    const drop = screen.getByText('Hạ');
    expect(drop.closest('.driver-journey-card__port')!.textContent).toBe('Hạ Chưa có thông tin');
    expect(screen.getByText('Chưa xác định chiều chuyến (nhập/xuất) — liên hệ điều phối viên để được cập nhật cảng nâng/hạ.')).toBeTruthy();
  });

  // SIL-672: the journey board IS the driver's day view (tabs + in-day
  // cards), so the header no longer carries a "Lệnh trong ngày" shortcut —
  // it redirected to the paired-orders screen under the same name. The
  // paired-orders route itself stays alive for direct links/redirect.
  it('drops the paired-orders shortcut from the journey header (SIL-672)', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([card()]));
    renderPage();

    expect(screen.queryByRole('link', { name: /Lệnh trong ngày/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Lệnh ghép/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /paired-orders/ })).toBeNull();
    // The day view the screen already is keeps working: tabs render and the
    // in-day card content is intact.
    expect(screen.getByRole('tab', { name: /Lệnh mới/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Đã nhận/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Lịch sử/ })).toBeTruthy();
    expect(document.querySelector('.driver-journey-card__footer')).toBeTruthy();
  });

  // Card 20260922_30: the primitive's own count chip floated above the label
  // baseline and read as a superscript. The count now rides the shared Badge
  // inside the label.
  it('renders tab counts as plain text riding the label — no badge chrome', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 1, bucket: 'NEW' }),
      card({ fulfillmentId: 2, bucket: 'RUNNING' }),
    ]));
    renderPage();

    const running = screen.getByRole('tab', { name: /Đã nhận/ });
    // The count is a plain span, secondary color, no status dot and no badge
    // chrome — a tab count is a number, not a status (Chief 26/09).
    const count = running.querySelector('.driver-journey__tab-count') as HTMLElement;
    expect(count).not.toBeNull();
    expect(count.textContent).toBe('1');
    expect(running.querySelector('[class*="badge" i], [class*="dot" i]')).toBeNull();
  });

  // Card 20260922_30(a): one small line on a blank page gave the driver no
  // illustration and no way to recover a stale board.
  it('renders the shared illustrated empty state with a working refresh', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([]));
    const { container } = renderPage();

    const empty = container.querySelector('.ds-empty-state')!;
    expect(empty).toBeTruthy();
    expect(empty.querySelector('.ds-empty-state__illustration')).toBeTruthy();
    expect(screen.getByText('Chưa có lệnh mới nào được giao.')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    expect(refetchMock).toHaveBeenCalledTimes(1);
  });
});

// SIL-797 (KB Ch4 §4.2.2): nhiệm vụ viết hoa TRÊN DÒNG RIÊNG. QA 10/11 (build
// dc930964): the ĐÓNG/TRẢ pill rode the container strip ("KFPQ3112046 [KẸP]
// 20'RF 12 tấn [ĐÓNG]") — the task read as container data. It now owns the
// line between the strip and the ports on every card shape.
describe('SIL-797 — task pill owns its line', () => {
  it('renders the task pill OUTSIDE the container strip', async () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 9, tradeDirection: 'EXPORT' }),
    ]));
    renderPage();

    const pill = await screen.findByTestId('load-type');
    expect(pill.textContent).toBe('ĐÓNG');
    expect(pill.closest('p')!.className).toContain('driver-journey-card__task');
    expect(pill.closest('.driver-journey-card__container')).toBeNull();
  });
});

// SIL-1203 / SIL-1204 (QA wave a8f059c0, /my-trips, 1440px) — the journey
// board's 2-column card grid.
//
// SIL-1203: the cards of a row had different heights, so their "Xem chi tiết"
// buttons sat up to 30px apart. SIL-1204: a short card floated above a ~354px
// hole in the Lịch sử tab (a KẸP pair stacked left, one LẺ card right).
//
// The DOM preconditions the layout law rests on (the geometry itself lives in
// DriverTripsPage.css — see DriverTripsPage.grid-pack.styles.test.ts):
//   - the footer GROUP (gate hint + CTA) is the card's LAST child and the CTA
//     is the group's last child, so the group's margin-top: auto pin lands on
//     the card's bottom edge, the footers of a row share ONE line, and the
//     gate hint never renders below the CTA (62px drift, fail 29/11);
//   - every card hangs off a group of the journey list, so the row-fill
//     (the list stretches its items, the group stretches its card) reaches the
//     card instead of stopping at the group;
//   - the groups keep the board order — the reading order never flips.
describe('SIL-1203 / SIL-1204 — the journey grid rows are equal and packed', () => {
  it('ends every card with its action footer, so the footers of a row share one line', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 1, bucket: 'NEW', tradeDirection: 'EXPORT' }),
      card({
        fulfillmentId: 2,
        bucket: 'NEW',
        tradeDirection: 'EXPORT',
        blNumber: 'R3P-677-R',
        containers: [
          { containerNumber: 'RTAU4011047', containerTypeName: '20DC', sealNumber: 'SL-1', cargoWeightKg: '5000' },
          { containerNumber: 'RTAU4011052', containerTypeName: '20DC', sealNumber: 'SL-2', cargoWeightKg: '5000' },
        ],
      }),
    ]));
    renderPage();

    const cards = Array.from(document.querySelectorAll('.driver-journey-card'));
    // 1 single card + the 2-container clamp split into one card per container.
    expect(cards.length).toBe(3);
    for (const journeyCard of cards) {
      const last = journeyCard.lastElementChild!;
      expect(last.classList.contains('driver-journey-card__footer-group')).toBe(true);
      const cta = last.lastElementChild!;
      expect(cta.classList.contains('driver-journey-card__footer')).toBe(true);
    }
  });

  it('hangs every card off a group of the journey list, so the row-fill reaches the card', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 1, bucket: 'NEW' }),
      card({
        fulfillmentId: 2,
        bucket: 'NEW',
        blNumber: 'R3P-677-R',
        containers: [
          { containerNumber: 'RTAU4011047', containerTypeName: '20DC', sealNumber: 'SL-1', cargoWeightKg: '5000' },
          { containerNumber: 'RTAU4011052', containerTypeName: '20DC', sealNumber: 'SL-2', cargoWeightKg: '5000' },
        ],
      }),
    ]));
    renderPage();

    const list = document.querySelector('.driver-journey__list')!;
    const cards = Array.from(document.querySelectorAll('.driver-journey-card'));
    expect(cards.length).toBe(3);
    for (const journeyCard of cards) {
      const group = journeyCard.parentElement!;
      expect(group.classList.contains('driver-journey-group')).toBe(true);
      expect(group.parentElement).toBe(list);
    }
    // The Kẹp pair stays glued in ONE group — the two per-container cards are
    // adjacent siblings, never split across the columns.
    const clamp = document.querySelector('.driver-journey-group--clamp')!;
    expect(clamp.querySelectorAll('.driver-journey-card').length).toBe(2);
  });

  it('keeps the board order — the groups are the list children, newest first', () => {
    useDriverJourneyBoardMock.mockReturnValue(board([
      card({ fulfillmentId: 11, tripId: 11, bucket: 'HISTORY', blNumber: 'NEWEST' }),
      card({ fulfillmentId: 12, tripId: 12, bucket: 'HISTORY', blNumber: 'MIDDLE' }),
      card({ fulfillmentId: 13, tripId: 13, bucket: 'HISTORY', blNumber: 'OLDEST' }),
    ]));
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: /Lịch sử/ }));

    const list = document.querySelector('.driver-journey__list')!;
    const groups = Array.from(list.children);
    expect(groups.length).toBe(3);
    expect(groups.every((group) => group.classList.contains('driver-journey-group'))).toBe(true);
    // The columns pack, the reading order never flips: the board order is the
    // DOM order.
    expect(groups.map((group) => group.textContent)).toEqual([
      expect.stringContaining('NEWEST'),
      expect.stringContaining('MIDDLE'),
      expect.stringContaining('OLDEST'),
    ]);
  });
});

