import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { QuickIssueOrderButton } from './QuickIssueOrderButton';
import type { DispatchShipmentResponse } from '../../../api/shipmentClient';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';

const listFleet = vi.hoisted(() => vi.fn());
vi.mock('../../../api/dispatchPlanningClient', () => ({ listDispatchFleetResources: listFleet }));
const ownTruck = { id: 12, licensePlate: '15H-012.34', assignedDriverId: 34, assignedDriverName: 'Anh Bình' };
const row = (carrierType: 'OWN' | 'EXTERNAL' = 'OWN') => ({
  fulfillmentId: 1, version: 3, shipmentId: 4, shipmentCode: 'VID-DSP', taskStatus: 'READY',
  container: { containerNumber: 'CSQU3054383' }, docs: { billNumber: 'VID-DSP-BL' },
  time: { deliveryDate: '2026-09-15', runHour: 14, runAt: '2026-09-15T07:17:00.000Z' },
  dispatch: { carrierType, assignedPlate: '15H-012.34', externalCarrierId: carrierType === 'EXTERNAL' ? 8 : null, externalCarrierVehicleId: null },
} as DispatchDetailPlanRow);

beforeEach(() => { vi.clearAllMocks(); listFleet.mockResolvedValue({ items: [ownTruck] }); });

describe('VID-DSP-02 direct release', () => {
  it.each([
    { container: ' CSQU3054383 ', bill: 'VID-DSP-BL', expected: 'CSQU3054383' },
    { container: null, bill: ' VID-DSP-BL ', expected: 'VID-DSP-BL' },
    { container: ' ', bill: ' BOOK-2026-001 ', expected: 'BOOK-2026-001' },
    { container: null, bill: null, expected: 'Chưa có số Bill/Booking' },
    { container: ' ', bill: ' ', expected: 'Chưa có số Bill/Booking' },
  ])('UI52-B release name uses $expected while preserving the exact row/appointment payload', async ({ container, bill, expected }) => {
    const original = row('EXTERNAL');
    original.container = { ...original.container, containerNumber: container };
    original.docs = { ...original.docs, billNumber: bill };
    const issue = vi.fn().mockResolvedValue({});
    render(<QuickIssueOrderButton row={original} onIssueOrder={issue} />);
    fireEvent.click(screen.getByRole('button', { name: `Phát lệnh · ${expected}` }));
    await waitFor(() => expect(issue).toHaveBeenCalledTimes(1));
    expect(issue).toHaveBeenCalledWith(original, expect.objectContaining({ carrierType: 'EXTERNAL', externalCarrierId: 8, externalPlateNumber: '15H-012.34' }));
    // Past fixture schedule: KB LoHangKepKetHop §3.2 (48ca6352) anchors the
    // issue to the wall clock — never the stale slot day (a95769f1 pin law).
    expect(new Date(issue.mock.calls[0][1].plannedStartAt).getTime()).toBeGreaterThanOrEqual(Date.now() - 60_000);
    expect(await screen.findByRole('button', { name: `Phát lệnh · ${expected}` })).not.toBeDisabled();
    expect(listFleet).not.toHaveBeenCalled();
  });

  it('VID-DSP-05 presents one icon-only action with a descriptive accessible name and tooltip', () => {
    render(<QuickIssueOrderButton row={row()} onIssueOrder={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Phát lệnh · CSQU3054383' });
    expect(button.textContent).toBe('');
    expect(button).toHaveAttribute('title', 'Phát lệnh ngay theo thông tin điều phối đã lưu');
    expect(button.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(button).toHaveAttribute('aria-busy', 'false');
    expect(button).not.toBeDisabled();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('VID-DSP-05 keeps a compact square desktop target and a square touch target on phones and tablets', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/features/dispatch/detailed-plan/DetailedPlanGrid.css'), 'utf8');
    const iconRule = css.match(/\.detailed-plan-grid__note-action--icon\s*\{([^}]+)\}/)?.[1] ?? '';
    // K4.65 (SIL-1033): the desktop square rides the WCAG 2.5.8 24px floor —
    // the stacked rail pair (icon + 30px ⋯ trigger) stops double-charging
    // the row. The touch band still lifts the square to the 44px floor.
    expect(iconRule).toMatch(/width:\s*24px/);
    expect(iconRule).toMatch(/min-height:\s*24px/);
    expect(css).toMatch(/@media\s*\(max-width:\s*768px\),\s*\(pointer:\s*coarse\)\s*\{\s*\.detailed-plan-grid__note-action--icon\s*\{[^}]*width:\s*var\(--control-touch-h\)/);
    expect(css).toMatch(/@media\s*\(max-width:\s*768px\),\s*\(pointer:\s*coarse\)\s*\{\s*\.detailed-plan-grid__note-action--icon\s*\{[^}]*min-height:\s*var\(--control-touch-h\)/);
  });

  it('issues with one click and resolves fleet only on demand, preserving exact planned appointment', async () => {
    const issue = vi.fn().mockResolvedValue({});
    render(<QuickIssueOrderButton row={row()} onIssueOrder={issue} />);
    expect(listFleet).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Phát lệnh · CSQU3054383' }));
    await waitFor(() => expect(issue).toHaveBeenCalledTimes(1));
    expect(issue.mock.calls[0][1]).toMatchObject({ truckId: 12, driverId: 34 });
    // Past fixture schedule anchors to the wall clock (KB LoHangKepKetHop
    // §3.2, 48ca6352) — assert the anchor, not the stale slot instant.
    expect(new Date(issue.mock.calls[0][1].plannedStartAt).getTime()).toBeGreaterThanOrEqual(Date.now() - 60_000);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('a finished trip staged slot warn offers Vẫn lưu? and the confirmed retry carries the flag (SIL-1539)', async () => {
    // SIL-1539 (KB Ch.4 §4.1.6): the finished trip's staged slot rejoined the
    // warn-once family — the distinct RIG_OVERLAP_FINISHED_TRIP code maps onto
    // the same rigOverlapCompletedConfirmed retry the other overlap arms ride.
    const overlap = Object.assign(
      new Error('Đầu xe 15H-052.82 có 1 chuyến đã hoàn thành trùng khung giờ phân công này — trùng lịch thực với khung giờ chuyến đã hoàn thành. Vẫn lưu?'),
      { status: 409, raw: { code: 'RIG_OVERLAP_FINISHED_TRIP' } },
    );
    const issue = vi.fn()
      .mockRejectedValueOnce(overlap)
      .mockResolvedValue({});
    render(<QuickIssueOrderButton row={row()} onIssueOrder={issue} />);
    fireEvent.click(screen.getByRole('button', { name: 'Phát lệnh · CSQU3054383' }));

    const confirm = await screen.findByRole('button', { name: 'Xác nhận' });
    fireEvent.click(confirm);
    await waitFor(() => expect(issue).toHaveBeenCalledTimes(2));
    expect(issue.mock.calls[1][1]).toMatchObject({ rigOverlapCompletedConfirmed: true });
  });

  it('a plate-less external issue warns once, and the confirmed retry carries the flag (card B 18/10, B.2)', async () => {
    const deferred = Object.assign(
      new Error('Phát lệnh chưa có biển số xe nhà xe ngoài — chuyến sẽ ghi nhận "chưa có biển" '
        + 'cho đến khi bổ sung qua Cập nhật biển số (và không thể hoàn thành trước khi có biển). Vẫn phát lệnh?'),
      { status: 409, raw: { code: 'PLATE_DEFERRED_CONFIRM' } },
    );
    const plateless = row('EXTERNAL');
    plateless.dispatch = { ...plateless.dispatch, assignedPlate: null };
    const issue = vi.fn()
      .mockRejectedValueOnce(deferred)
      .mockResolvedValue({});
    render(<QuickIssueOrderButton row={plateless} onIssueOrder={issue} />);
    fireEvent.click(screen.getByRole('button', { name: 'Phát lệnh · CSQU3054383' }));

    const confirm = await screen.findByRole('button', { name: 'Xác nhận' });
    fireEvent.click(confirm);
    await waitFor(() => expect(issue).toHaveBeenCalledTimes(2));
    expect(issue.mock.calls[1][1]).toMatchObject({ plateDeferredConfirmed: true });
  });

  it('a KEP_WEIGHT_WARNING confirms and retries the issue with kepWeightWarningConfirmed (SIL-674)', async () => {
    // SIL-674 (QA staging 5b0bdad3): the Kẹp pair weight 409 reached this
    // release path only as a dead-end error — "dialog KHÔNG có nút vượt qua".
    // The soft warn-once law (SIL-638 TC6(2)) must offer the confirm here,
    // exactly like the overlap/plate arms above.
    const weight = Object.assign(
      new Error('Tổng tải trọng hàng ước tính có thể vượt tải trọng cho phép của phương tiện, Điều vận vui lòng kiểm tra lại'),
      { status: 409, raw: { code: 'KEP_WEIGHT_WARNING' } },
    );
    const issue = vi.fn()
      .mockRejectedValueOnce(weight)
      .mockResolvedValue({});
    render(<QuickIssueOrderButton row={row()} onIssueOrder={issue} />);
    fireEvent.click(screen.getByRole('button', { name: 'Phát lệnh · CSQU3054383' }));

    // The dialog carries the DOC verbatim message and a real bypass control.
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).toContain('vượt tải trọng cho phép');
    fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận' }));
    await waitFor(() => expect(issue).toHaveBeenCalledTimes(2));
    expect(issue.mock.calls[1][1]).toMatchObject({ kepWeightWarningConfirmed: true });
  });

  it('declining the KEP_WEIGHT_WARNING dialog keeps the row unissued without a retry (SIL-674)', async () => {
    const weight = Object.assign(
      new Error('Tổng tải trọng hàng ước tính có thể vượt tải trọng cho phép của phương tiện, Điều vận vui lòng kiểm tra lại'),
      { status: 409, raw: { code: 'KEP_WEIGHT_WARNING' } },
    );
    const issue = vi.fn().mockRejectedValue(weight);
    render(<QuickIssueOrderButton row={row()} onIssueOrder={issue} />);
    fireEvent.click(screen.getByRole('button', { name: 'Phát lệnh · CSQU3054383' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Hủy' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('vượt tải trọng cho phép'));
    expect(issue).toHaveBeenCalledTimes(1);
  });

  it('declining the plate-less warning keeps the row unissued', async () => {
    const deferred = Object.assign(
      new Error('Phát lệnh chưa có biển số xe nhà xe ngoài. Vẫn phát lệnh?'),
      { status: 409, raw: { code: 'PLATE_DEFERRED_CONFIRM' } },
    );
    const plateless = row('EXTERNAL');
    plateless.dispatch = { ...plateless.dispatch, assignedPlate: null };
    const issue = vi.fn().mockRejectedValue(deferred);
    render(<QuickIssueOrderButton row={plateless} onIssueOrder={issue} />);
    fireEvent.click(screen.getByRole('button', { name: 'Phát lệnh · CSQU3054383' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Hủy' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Phát lệnh chưa có biển số xe'));
    expect(issue).toHaveBeenCalledTimes(1);
  });

  it('uses Vietnam time for a legacy date/hour row independently of the browser timezone', async () => {
    const issue = vi.fn().mockResolvedValue({});
    const legacy = row('EXTERNAL');
    // A FUTURE schedule rides the appointment unchanged (KB LoHangKepKetHop
    // §3.2) — build the fixture from a rolling +90d date so the VN-hour →
    // UTC conversion stays testable without the past-slot anchor kicking in.
    const day = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
    legacy.time = { deliveryDate: day, runHour: 14, runAt: null };
    render(<QuickIssueOrderButton row={legacy} onIssueOrder={issue} />);
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(issue).toHaveBeenCalledTimes(1));
    expect(issue.mock.calls[0][1].plannedStartAt).toBe(`${day}T07:00:00.000Z`);
  });

  it('keeps synchronous repeated clicks and pending lookup/mutation to one request', async () => {
    let finishLookup!: (value: { items: typeof ownTruck[] }) => void;
    let finishIssue!: (value: DispatchShipmentResponse) => void;
    listFleet.mockImplementation(() => new Promise((resolve) => { finishLookup = resolve; }));
    const issue = vi.fn(() => new Promise<DispatchShipmentResponse>((resolve) => { finishIssue = resolve; }));
    render(<QuickIssueOrderButton row={row()} onIssueOrder={issue} />);
    const button = screen.getByRole('button');
    act(() => { button.click(); button.click(); });
    expect(listFleet).toHaveBeenCalledTimes(1);
    // Sweep card 20261008_1: the busy reason mounts the DisabledActionTip
    // wrapper, which remounts the button — re-query instead of holding the
    // stale node.
    const issuingButton = screen.getByRole('button');
    expect(issuingButton).toHaveAttribute('aria-disabled', 'true');
    expect(issuingButton).toHaveAccessibleName('Đang phát lệnh · CSQU3054383');
    expect(issuingButton).toHaveAttribute('aria-busy', 'true');
    expect(issuingButton.textContent).toBe('');
    expect(issuingButton.querySelector('svg.tt-animate-spin')).not.toBeNull();
    await act(async () => finishLookup({ items: [ownTruck] }));
    expect(issue).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button'));
    await act(async () => finishIssue({
      fulfillmentId: 1, version: 4,
      trip: { id: 55, version: 1, tripCode: 'VID-DSP', status: 'CREATED', plannedStartAt: null, plannedEndAt: null, carrierType: 'OWN', truckId: 12, trailerId: 2, driverId: 34, externalCarrierId: null, externalPlateNumber: null, externalDriverName: null, externalDriverPhone: null },
      notification: { type: 'TRIP_DISPATCHED', deliveredInApp: true, pushAttempted: true }, replayed: false,
    }));
    expect(issue).toHaveBeenCalledTimes(1);
    const idleButton = screen.getByRole('button');
    expect(idleButton).not.toBeDisabled();
    expect(idleButton).toHaveAccessibleName('Phát lệnh · CSQU3054383');
    expect(idleButton).toHaveAttribute('aria-busy', 'false');
    expect(idleButton.querySelector('svg.tt-animate-spin')).toBeNull();
  });

  it('issues an external saved assignment without mandatory driver or extra confirmation', async () => {
    const issue = vi.fn().mockResolvedValue({});
    render(<QuickIssueOrderButton row={row('EXTERNAL')} onIssueOrder={issue} />);
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(issue).toHaveBeenCalledTimes(1));
    expect(listFleet).not.toHaveBeenCalled();
    expect(issue.mock.calls[0][1]).toMatchObject({ carrierType: 'EXTERNAL', externalCarrierId: 8, externalPlateNumber: '15H-012.34' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows actionable readiness error without mutation when truck has no driver, then allows retry', async () => {
    listFleet.mockResolvedValueOnce({ items: [{ ...ownTruck, assignedDriverId: null }] });
    const issue = vi.fn().mockResolvedValue({});
    render(<QuickIssueOrderButton row={row()} onIssueOrder={issue} />);
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Xe chưa gán tài xế');
    expect(issue).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(issue).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('retains a failed release error in the row and retries the same assignment', async () => {
    const issue = vi.fn().mockRejectedValueOnce(new Error('Xe đầu kéo đã bị trùng lịch kế hoạch.')).mockResolvedValueOnce({});
    render(<QuickIssueOrderButton row={row()} onIssueOrder={issue} />);
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Xe đầu kéo đã bị trùng lịch kế hoạch.');
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(issue).toHaveBeenCalledTimes(2));
    expect(issue.mock.calls[1][0]).toEqual(row());
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('issue payload carries the saved "Giờ trả hàng" (card 350)', () => {
  // User report 04/10 (P1): after Phát lệnh the /dispatch overview showed a
  // phantom 14:44 (= runAt 12:44 + 2h) while /dispatch-detail kept the saved
  // 14:30. The issue draft synthesized plannedEndAt and never read
  // row.plannedEndAt ("Giờ trả hàng — staged pre-issuance on the
  // fulfillment"); since card 343 the overview column prefers the trip's end,
  // so the synthetic value became visible and persisted.
  it('the issued plannedEndAt is the stored return time, not runAt + 2h', async () => {
    const original = row('EXTERNAL');
    // FUTURE schedule (rolling +90d): the appointment rides unchanged and a
    // stored Giờ trả hàng still in the future keeps through the anchor
    // (KB LoHangKepKetHop §3.2 law comment in useIssueOrder.ts). The past
    // fixture would be wall-clock anchored, masking the card-350 semantics.
    const runAt = new Date(Date.now() + 90 * 86_400_000);
    runAt.setUTCHours(7, 17, 0, 0);
    const runAtIso = runAt.toISOString();
    const storedEndIso = new Date(runAt.getTime() + 73 * 60_000).toISOString();
    original.time = { deliveryDate: runAtIso.slice(0, 10), runHour: 14, runAt: runAtIso };
    original.plannedEndAt = storedEndIso;
    const issue = vi.fn().mockResolvedValue({});
    render(<QuickIssueOrderButton row={original} onIssueOrder={issue} />);
    fireEvent.click(screen.getByRole('button', { name: 'Phát lệnh · CSQU3054383' }));
    await waitFor(() => expect(issue).toHaveBeenCalledTimes(1));
    expect(issue.mock.calls[0][1].plannedEndAt).toBe(storedEndIso);
    expect(issue.mock.calls[0][1].plannedStartAt).toBe(runAtIso);
  });

  it('rows without a stored return keep the runAt + 2h estimate', async () => {
    const original = row('EXTERNAL');
    // FUTURE schedule (rolling +90d): no stored return → end = runAt + 2h
    // (the +2h estimate law) with the past-slot anchor never interfering.
    const runAt = new Date(Date.now() + 90 * 86_400_000);
    runAt.setUTCHours(7, 17, 0, 0);
    const runAtIso = runAt.toISOString();
    original.time = { deliveryDate: runAtIso.slice(0, 10), runHour: 14, runAt: runAtIso };
    original.plannedEndAt = null;
    const issue = vi.fn().mockResolvedValue({});
    render(<QuickIssueOrderButton row={original} onIssueOrder={issue} />);
    fireEvent.click(screen.getByRole('button', { name: 'Phát lệnh · CSQU3054383' }));
    await waitFor(() => expect(issue).toHaveBeenCalledTimes(1));
    expect(issue.mock.calls[0][1].plannedEndAt).toBe(new Date(runAt.getTime() + 2 * 3_600_000).toISOString());
  });
});

describe('SIL-1534 R3 C4 — the row error rides the host surface, never the pinned actions cell', () => {
  const PLATE_LAW_MESSAGE = 'Biển số 50H-939.91 đã được điều vào lô hàng lẻ QA-R39-UI-H1 trong khung giờ trùng lặp. Vẫn lưu?';

  it('with onError, a failed release reports to the host and renders no inline paragraph', async () => {
    const issue = vi.fn().mockRejectedValue(new Error(PLATE_LAW_MESSAGE));
    const onError = vi.fn();
    const { container } = render(<QuickIssueOrderButton row={row('EXTERNAL')} onIssueOrder={issue} onError={onError} />);
    fireEvent.click(screen.getByRole('button', { name: 'Phát lệnh · CSQU3054383' }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith(PLATE_LAW_MESSAGE));
    // The inline role="alert" paragraph is the narrow-cell geometry the R3
    // defect measured (+243px viewport overflow, plate-cell overlap) — with a
    // host surface wired, the cell must stay clean.
    expect(container.querySelector('.dispatch-assignment-dialog__error')).toBeNull();
  });

  it('with onError, the host receives null when the error resets on the next attempt', async () => {
    const issue = vi.fn()
      .mockRejectedValueOnce(new Error(PLATE_LAW_MESSAGE))
      .mockResolvedValueOnce({} as DispatchShipmentResponse);
    const onError = vi.fn();
    render(<QuickIssueOrderButton row={row('EXTERNAL')} onIssueOrder={issue} onError={onError} />);
    const button = screen.getByRole('button', { name: 'Phát lệnh · CSQU3054383' });
    fireEvent.click(button);
    await waitFor(() => expect(onError).toHaveBeenCalledWith(PLATE_LAW_MESSAGE));
    fireEvent.click(button);
    await waitFor(() => expect(onError).toHaveBeenCalledWith(null));
    expect(onError).toHaveBeenCalledTimes(2);
  });
});
