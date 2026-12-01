/**
 * DriverTripPodPage — separate e-POD submission screen for the driver app.
 *
 * Phần 4 ticket 2026-08-28 customer feedback: the e-POD section used to live
 * inline in the trip detail page alongside the cost form. The customer asked
 * for e-POD to move to its OWN screen that the driver sees AFTER the trip is
 * accepted. Driver expenses remain on trip detail. This page owns the e-POD
 * lifecycle: ensure-draft, upload files, submit, and complete the trip.
 *
 * The trip detail page (`DriverTripDetailPage`) keeps the task info, the
 * container card, the fuel image, and a "Hoàn tất" CTA that
 * navigates here while the trip is IN_TRANSIT. The `HOÀN THÀNH CHUYẾN` action
 * that used to live on the trip detail is the footer button of THIS page.
 */
import { useCallback, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  FileCheck2,
  Loader2,
  StickyNote,
} from 'lucide-react';
import { parseDriverTaskNote, TRIP_STATUS_LABELS, TripPodFileType, TripPodStatus, TripStatus } from '@tingting/shared';
import { StatusPill, useConfirm } from '../components/UI';
import TripPodSubmission from '../components/trip/TripPodSubmission';
import { tripStatusVariant } from '../lib/tripStatus';
import { missingPodFilesMessage, podRequiredFilesReady } from '../lib/podReadiness';
import { stripInternalCodeFromFileName } from '../lib/internalCode';
import { usePageAnimations } from '../hooks/animations';
import { usePageLeaveGuard } from '../hooks/usePageLeaveGuard';
import { useDriverScreenEntry } from '../features/driver/useDriverScreenEntry';
import { useDriverTaskDetail, useDriverTaskProgress } from '../hooks/useDriverQueries';
import { useEpodConfig } from '../hooks/useEpodConfig';
import { driverClient, type DriverTaskDetail, type DriverTaskPodSubmission } from '../api/driverClient';
import { qk } from '../api/keys';
import { buildIdempotencyKey } from '../lib/idempotency';
import { useToast } from '../components/shared/Toast';
import { toastActionError } from '../lib/api/action-error';
import { AccountingLockBanner } from '../components/shipment/AccountingLockBanner';
import { completionMilestoneGate, podCompleteCtaLabel } from '../features/driver/driver-trip-model';
import './DriverTripDetailPage.css';
import './DriverTripPodPage.css';

export function DriverTripPodPage() {
  const { id: tripIdParam } = useParams<{ id: string }>();
  useDriverScreenEntry(tripIdParam);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [pendingFiles, setPendingFiles] = useState(false);

  const tripId = Number(tripIdParam);
  const validTripId = Number.isInteger(tripId) && tripId > 0 ? tripId : undefined;

  // Card 071026141570: the route `/my-trips/:id/pod` carries a TRIP id, but every
  // e-POD endpoint is FULFILLMENT-scoped. This page used to feed the route id
  // straight into `useDriverTaskDetail`, so every trip 404'd on
  // `/driver/me/fulfillments/{id}` and the screen fell into the hard-error
  // branch. Resolve the fulfillment id from the trip payload first — the same
  // shape the sibling DriverTripDetailPage uses since card 20260915_1.
  // Ad-hoc trips carry `fulfillmentId: null` and correctly render the
  // no-fulfillment guard instead.
  const tripQuery = useQuery({
    queryKey: qk.driver.tripBasic(validTripId),
    queryFn: () => driverClient.getDriverTrip(validTripId as number),
    enabled: validTripId != null,
  });
  const fulfillmentId = tripQuery.data?.fulfillmentId ?? undefined;
  const validFulfillmentId = Number.isInteger(fulfillmentId) && Number(fulfillmentId) > 0
    ? fulfillmentId
    : undefined;

  const taskDetail = useDriverTaskDetail(validFulfillmentId);
  const progress = useDriverTaskProgress(validFulfillmentId);

  const { rootRef } = usePageAnimations({
    ready: !tripQuery.isLoading && !taskDetail.isLoading,
  });

  const [creatingDraft, setCreatingDraft] = useState(false);
  const [uploadingPod, setUploadingPod] = useState(false);
  const [preparingPod, setPreparingPod] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [completing, setCompleting] = useState(false);

  const refetchDetail = taskDetail.refetch;
  const refreshAll = useCallback(async () => {
    await refetchDetail();
  }, [refetchDetail]);

  const trip = taskDetail.data as DriverTaskDetail | undefined;
  const currentSubmission = (trip?.currentPod ?? null) as DriverTaskPodSubmission | null;
  const podHistory = trip?.podHistory ?? [];
  const documentNumber = trip?.fulfillment?.documentNumber?.trim() || 'Chưa có số Bill/Booking';
  // SIL-684: a COMPLETED trip is read-only ONLY once its e-POD is frozen
  // (SUBMITTED/ACCEPTED — TripPodSubmission locks those itself). With no
  // submission, a DRAFT, or a REJECTED one, the driver must keep the upload
  // path: the settlement chain blocks on a valid e-POD, and completion no
  // longer requires one first. BE agrees — ensure-draft refuses only
  // DRAFT/SUBMITTED/ACCEPTED latest versions and submit accepts DRAFT only.
  const podFrozen = currentSubmission?.status === TripPodStatus.SUBMITTED
    || currentSubmission?.status === TripPodStatus.ACCEPTED;
  const documentReadOnlyReason = trip?.accountingLock
    ? 'Lô hàng đã khóa kế toán. Không thể thay đổi chứng từ.'
    : trip?.status === TripStatus.COMPLETED
      ? (podFrozen ? 'Chuyến đã hoàn thành. Bạn có thể xem hoặc tải lại chứng từ.' : null)
      : trip?.status === TripStatus.CANCELED
        ? 'Chuyến đã hủy. Không thể thay đổi chứng từ.'
        : null;
  // The dispatch note is tag-composed (format v2): parse it like the detail
  // page does — tags become chips, manual text the note — so the raw
  // tag-line structure never leaks to the driver. The trip.memo fallback was
  // never tag-composed and renders verbatim.
  const parsedDriverNote = trip?.fulfillment?.driverNotes != null
    ? parseDriverTaskNote(trip.fulfillment.driverNotes, trip?.knownTagLabels ?? [])
    : null;
  const noteChips = parsedDriverNote?.selectedLabels ?? [];
  const operationalNote = parsedDriverNote
    ? (parsedDriverNote.manualText || null)
    : (trip?.notes ?? null);

  const { hasYardReceipt, hasSignedNote, podReady } = podRequiredFilesReady(currentSubmission, trip?.fulfillment?.modeLabel);
  const documentBusy = preparingPod || creatingDraft || uploadingPod;
  // SIL-697 RE-OPEN (owner 07:42 27/11 — Frank 06/11 law, KB Ch.4 §4.2.4/
  // §4.2.6 BẮT BUỘC): the lot's own evidence set (SIL-1110 mode-aware) gates
  // BOTH the submit and the completion — missing types block BEFORE any
  // write, with a message naming what is missing. `podWarning` is that
  // message. CR12-05 (SIL-1466): the gate is runtime-switchable via
  // require_epod_on_complete — false (UAT default) leaves completion
  // milestone-only WITH photos optional on both FE and the server gate;
  // true re-arms the two-group block end to end. Loading/failure keeps the
  // REQUIRED law armed (fail-safe default).
  const { data: epodConfig } = useEpodConfig();
  const epodRequired = epodConfig ? epodConfig.requireEpodOnComplete : true;
  const podWarning = epodRequired ? missingPodFilesMessage(currentSubmission, trip?.fulfillment?.modeLabel) : null;
  const completionBlocked = !validFulfillmentId
    || Boolean(trip?.accountingLock)
    || trip?.status !== 'IN_TRANSIT'
    || documentBusy
    || (epodRequired && !podReady);
  // SIL-1053 (r28d) — the /my-trips/:id/pod path used to bypass the milestone
  // strip: the footer completed regardless of the driver's own K2.42
  // progress. Same law as the detail page: on the self-recorded flow
  // (Nhận lệnh đã ghi) Hoàn tất waits for the full strip and its tooltip names
  // what is missing; a dispatch-started trip keeps the SIL-817 inference
  // lane (BE infers the missing stages there).
  const milestoneGate = completionMilestoneGate((progress.data?.items ?? []).map((item) => item.eventType));

  async function handleEnsureDraft(): Promise<DriverTaskPodSubmission> {
    if (!trip || !validFulfillmentId) {
      throw new Error('Không tìm thấy chuyến để tạo e-POD.');
    }
    if (documentReadOnlyReason) throw new Error(documentReadOnlyReason);
    if (currentSubmission?.status === 'DRAFT') {
      return currentSubmission;
    }
    setCreatingDraft(true);
    try {
      const nextSubmissionVersion = Math.max(
        currentSubmission?.submissionVersion ?? 0,
        ...podHistory.map((submission) => submission.submissionVersion),
      ) + 1;
      const idempotencyKey = buildIdempotencyKey(
        'driver', 'task', validFulfillmentId,
        'pod-draft', 'trip-version', trip.version,
        'submission-version', nextSubmissionVersion,
      );
      const created = await driverClient.createPodSubmission(
        validFulfillmentId,
        { expectedVersion: trip.version },
        idempotencyKey,
      );
      await refreshAll();
      toast({ kind: 'success', message: 'Đã tạo hồ sơ chứng từ giao hàng.' });
      return created;
    } finally {
      setCreatingDraft(false);
    }
  }

  async function handleRemovePodFile(
    submission: DriverTaskPodSubmission,
    fileId: number,
  ) {
    if (!trip || !validFulfillmentId) {
      throw new Error('Không tìm thấy chuyến để gỡ ảnh e-POD.');
    }
    if (documentReadOnlyReason) throw new Error(documentReadOnlyReason);
    const target = submission.files.find((item) => item.id === fileId);
    try {
      await driverClient.removePodFile({
        fulfillmentId: validFulfillmentId,
        submissionId: submission.id,
        fileId,
        expectedVersion: submission.version,
        idempotencyKey: buildIdempotencyKey(
          'driver', 'pod-file', validFulfillmentId, submission.id, fileId,
          'version', submission.version,
        ),
      });
      await refreshAll();
      // PRD ruling (card 261022201006c): the driver never sees a raw internal
      // code — a stored name may carry one (seeded e-POD names do).
      const removedLabel = stripInternalCodeFromFileName(target?.originalFileName);
      toast({ kind: 'success', message: `Đã gỡ tệp ${removedLabel ?? 'chứng từ'}.` });
    } catch (error) {
      // A submitted submission is frozen by design; say so in the driver's own
      // words rather than surfacing a bare 409 they cannot act on.
      const message = error instanceof Error ? error.message : '';
      if (/trạng thái nháp/i.test(message)) {
        throw new Error('Chỉ gỡ được chứng từ khi e-POD còn ở trạng thái nháp. Đã nộp thì không gỡ được nữa.');
      }
      throw error;
    }
  }

  async function handleUploadPodFile(
    submission: DriverTaskPodSubmission,
    fileType: TripPodFileType,
    file: File,
  ) {
    if (!trip || !validFulfillmentId) {
      throw new Error('Không tìm thấy chuyến để tải ảnh e-POD.');
    }
    if (documentReadOnlyReason) throw new Error(documentReadOnlyReason);
    setUploadingPod(true);
    try {
      const uploaded = await driverClient.attachPodFile({
        tripId: validFulfillmentId,
        submissionId: submission.id,
        fileType,
        expectedVersion: submission.version,
        file,
      });
      await refreshAll();
      // PRD ruling (card 261022201006c): strip a leading internal code from the
      // name the driver sees in the toast.
      const label = stripInternalCodeFromFileName(
        uploaded.files.find((item) => item.fileType === fileType)?.originalFileName ?? file.name,
      ) ?? 'chứng từ';
      toast({ kind: 'success', message: `Đã lưu tệp ${label}.` });
    } finally {
      setUploadingPod(false);
    }
  }

  /**
   * SIL-1086 (K2.57) — replace a file of a SAVED e-POD submission. The server
   * moves the old version into the append-only history (who uploaded, who
   * replaced, when) and keeps its blob downloadable, so the driver corrects
   * an already-handed-in phiếu bãi/biên bản without destroying evidence.
   * Wired ONLY while the trip is not canceled and the lot is not
   * accounting-locked — those contexts stay frozen, matching the BE guards.
   */
  const canReplaceSavedPodFile = Boolean(trip && !trip.accountingLock && trip.status !== TripStatus.CANCELED);

  async function handleReplacePodFile(
    submission: DriverTaskPodSubmission,
    fileId: number,
    file: File,
  ) {
    if (!trip || !validFulfillmentId) {
      throw new Error('Không tìm thấy chuyến để thay thế ảnh e-POD.');
    }
    if (documentReadOnlyReason && trip.status === TripStatus.CANCELED) {
      throw new Error(documentReadOnlyReason);
    }
    const target = submission.files.find((item) => item.id === fileId);
    setUploadingPod(true);
    try {
      await driverClient.replacePodFile({
        fulfillmentId: validFulfillmentId,
        submissionId: submission.id,
        fileId,
        expectedVersion: submission.version,
        file,
      });
      await refreshAll();
      const label = stripInternalCodeFromFileName(
        target?.originalFileName ?? file.name,
      ) ?? 'chứng từ';
      toast({ kind: 'success', message: `Đã thay thế tệp ${label}. Bản cũ còn trong lịch sử thay thế.` });
    } finally {
      setUploadingPod(false);
    }
  }

  async function handleSubmitPod(submission: DriverTaskPodSubmission): Promise<boolean> {
    if (!trip || !validFulfillmentId) return false;
    // SIL-697 RE-OPEN (owner 07:42 27/11): missing required evidence BLOCKS
    // the submit BEFORE any write — the draft is never sent short of the
    // lot's own evidence set, and the message names what is missing.
    // CR12-05: skipped while require_epod_on_complete is off (optional).
    const blockReason = epodRequired ? missingPodFilesMessage(submission, trip?.fulfillment?.modeLabel) : null;
    if (blockReason) {
      toast({ kind: 'warning', message: blockReason });
      return false;
    }
    setSubmitting(true);
    try {
      const idempotencyKey = buildIdempotencyKey(
        'driver', 'task', validFulfillmentId,
        'pod-submit', submission.id, 'version', submission.version,
      );
      await driverClient.submitPod(validFulfillmentId, submission.id, { expectedVersion: submission.version }, idempotencyKey);
      await refreshAll();
      toast({ kind: 'success', message: 'Đã lưu chứng từ giao hàng.' });
      return true;
    } catch (error) {
      toastActionError(toast, 'gửi chứng từ e-POD', error, 'Không thể gửi e-POD. Vui lòng thử lại.');
      return false;
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCompleteTrip() {
    if (!trip || !validFulfillmentId || documentBusy || submitting || completing) return;
    if (trip.status !== 'IN_TRANSIT') {
      toast({ kind: 'warning', message: 'Chuyến không ở trạng thái đang chạy để hoàn thành.' });
      return;
    }
    if (completionBlocked) {
      // The remaining blocks are contextual (lock/read-only/busy) and each
      // already has its own surface.
      toast({ kind: 'warning', message: documentReadOnlyReason ?? 'Chưa thể hoàn thành chuyến lúc này. Vui lòng thử lại.' });
      return;
    }
    if (milestoneGate.gated) {
      // SIL-1053 (r28d) — the strip gate stands on the handler too, not only
      // the disabled button: a racing double-tap names what is missing.
      toast({ kind: 'warning', message: milestoneGate.reason ?? 'Ghi đủ các mốc tiến độ trước khi hoàn tất chuyến.' });
      return;
    }
    // SIL-697 RE-OPEN (owner 07:42 27/11 — Frank 06/11 law stands, KB Ch.4
    // §4.2.4/§4.2.6 BẮT BUỘC): the lot's own evidence set (SIL-1110
    // mode-aware) must be complete BEFORE submit + complete. Missing types
    // block here first with a message naming them; the disabled footer
    // button is the same gate rendered up front.
    if (podWarning) {
      toast({ kind: 'warning', message: podWarning });
      return;
    }
    setCompleting(true);
    try {
      if (pendingFiles && !await confirm('Còn tệp bổ sung chưa gửi. Bỏ tệp này và hoàn thành với chứng từ đã lưu?', { variant: 'warning', confirmLabel: 'Bỏ tệp và hoàn thành' })) return;
      if (currentSubmission?.status === 'DRAFT') {
        const podSubmitted = await handleSubmitPod(currentSubmission);
        if (!podSubmitted) return;
      }
      const idempotencyKey = buildIdempotencyKey(
        'driver', 'task', validFulfillmentId, 'complete', 'version', trip.version,
      );
      await driverClient.completeTrip(validFulfillmentId, { expectedVersion: trip.version }, idempotencyKey);
      // Card 051026230654 — completion moves the trip NEW/RUNNING → HISTORY.
      // The journey board (list + tab counts) keeps its cached pre-completion
      // data otherwise: the app-wide 5-minute staleTime masks the remount
      // refetch on /my-trips, so both queries must be invalidated BEFORE
      // navigating back for the badge and list to refresh immediately
      // (paired-orders keeps its own screen fresh for the next open).
      await queryClient.invalidateQueries({ queryKey: qk.driver.journeyBoard });
      await queryClient.invalidateQueries({ queryKey: qk.driver.pairedOrders });
      toast({ kind: 'success', message: 'Hoàn tất chuyến hàng thành công!' });
      navigate('/my-trips', { replace: true });
    } catch (error) {
      toastActionError(toast, 'hoàn thành chuyến', error, 'Không thể hoàn thành chuyến. Vui lòng thử lại.');
    } finally {
      setCompleting(false);
    }
  }

  const statusLabel = useMemo(() => {
    if (!trip) return '';
    return TRIP_STATUS_LABELS[trip.status] ?? trip.status;
  }, [trip]);

  const navigateBack = useCallback(
    // The POD route is fulfillment-scoped; the detail route is trip-scoped.
    () => navigate(trip?.id ? `/my-trips/${trip.id}` : '/my-trips', { replace: true }),
    [navigate, trip?.id],
  );
  // ESC/hardware back mirrors the header back button: both return to the trip
  // detail the driver came from, not straight to the journey board.
  const handleBack = usePageLeaveGuard({
    dirty: pendingFiles, saving: documentBusy || submitting || completing,
    message: 'Còn tệp chưa gửi. Bỏ tệp và rời trang?',
    confirm: (message) => confirm(message, { variant: 'warning', confirmLabel: 'Bỏ tệp và rời trang' }),
    onBack: navigateBack,
  });

  // While the trip is still resolving we do not yet know whether this trip has
  // a fulfillment, so show the loader rather than flashing either the
  // no-fulfillment guard or the hard error.
  if (!validTripId || tripQuery.isLoading) {
    return (
      <div className="driver-task-screen driver-task-screen--feedback">
        <div className="driver-task-feedback"><Loader2 size={24} className="spin" />
          <p>Đang tải chuyến…</p>
        </div>
      </div>
    );
  }

  if (!validFulfillmentId) {
    return (
      <div className="driver-task-screen driver-task-screen--feedback">
        <div className="driver-task-feedback">
          <AlertTriangle size={28} />
          <p>Không thể xác định chuyến đi từ liên kết này.</p>
          <button type="button" className="driver-task-back" onClick={handleBack}>
            <ArrowLeft size={16} />
            <span>Quay lại danh sách</span>
          </button>
        </div>
      </div>
    );
  }

  if (taskDetail.isLoading) {
    return (
      <div className="driver-task-screen driver-task-screen--feedback">
        <div className="driver-task-feedback"><Loader2 size={24} className="spin" />
          <p>Đang tải chuyến…</p>
        </div>
      </div>
    );
  }

  if (!trip || taskDetail.isError) {
    return (
      <div className="driver-task-screen driver-task-screen--feedback">
        <div className="driver-task-feedback">
          <AlertTriangle size={28} />
          <p>Không tải được chuyến. Vui lòng thử lại.</p>
          <div className="driver-task-feedback__actions">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => void taskDetail.refetch()}
            >
              Thử lại
            </button>
            <button type="button" className="driver-task-back" onClick={handleBack}>
              <ArrowLeft size={16} />
              <span>Quay lại danh sách</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="driver-task-screen driver-trip-pod-screen">
      {confirmDialog}
      <header className="driver-task-header">
        <button
          type="button"
          className="driver-task-back"
          onClick={handleBack}
          aria-label="Quay lại"
        >
          <ArrowLeft size={18} />
        </button>
        <div className="driver-task-header__body">
          <p className="driver-task-header__eyebrow">Chứng từ giao hàng</p>
          <h1 className="driver-task-header__title">e-POD giao hàng</h1>
          <div className="driver-task-header__meta">
            <StatusPill variant={tripStatusVariant(trip.status)}>
              {statusLabel}
            </StatusPill>
            <span className="driver-task-header__customer">{documentNumber}</span>
          </div>
        </div>
      </header>

      <main className="driver-trip-pod-main">
        {trip.accountingLock && <AccountingLockBanner lock={trip.accountingLock} />}

        {/* Ghi chú from cus/điều vận (spec A3): shown read-only above the e-POD
            so the driver has the operational note in mind before uploading.
            Parsed like the detail page — tag chips + manual text. */}
        {(operationalNote || noteChips.length > 0) && (
          <section className="driver-trip-pod-note">
            <StickyNote size={18} />
            <div>
              <strong>Ghi chú giao hàng</strong>
              {noteChips.length > 0 && (
                <div className="driver-task-ops" data-testid="pod-operation-chips">
                  {noteChips.map((tag) => (
                    <span key={tag} className="driver-task-ops-chip">{tag.toLocaleUpperCase('vi-VN')}</span>
                  ))}
                </div>
              )}
              {operationalNote && <p>{operationalNote}</p>}
            </div>
          </section>
        )}

        {/* No section __head here: TripPodSubmission already opens with its
            own card head — a second copy stacks duplicate labels at the top
            of the card. */}
        <section className="driver-task-section">
          <TripPodSubmission
            key={trip.id}
            documentNumber={documentNumber}
            tripVersion={trip.version}
            cargoMode={trip.fulfillment?.modeLabel ?? null}
            epodRequired={epodRequired}
            currentSubmission={currentSubmission}
            history={podHistory}
            creatingDraft={creatingDraft}
            uploading={uploadingPod}
            disabled={submitting || completing}
            readOnlyReason={documentReadOnlyReason}
            onBusyChange={setPreparingPod}
            onPendingChange={setPendingFiles}
            onEnsureDraft={handleEnsureDraft}
            onUploadFile={handleUploadPodFile}
            onRemoveFile={handleRemovePodFile}
            onReplaceFile={canReplaceSavedPodFile ? handleReplacePodFile : undefined}
          />
        </section>
      </main>

      {/* SIL-684: after completion the completion CTA is gone, so a DRAFT e-POD
          would sit unsubmitted forever — the settlement chain stays blocked on
          "Chưa có e-POD hợp lệ". This footer is the one submit affordance left:
          it submits exactly the open DRAFT (BE accepts DRAFT only) and never
          completes the trip again. */}
      {trip.status === TripStatus.COMPLETED && currentSubmission?.status === TripPodStatus.DRAFT && (
        <footer className="driver-task-footer">
          <div className="driver-task-footer__body">
            <div className="driver-task-footer__summary">
              <strong>Nộp chứng từ e-POD</strong>
              <p>Hồ sơ chứng từ của chuyến đã hoàn thành nhưng chưa được nộp. Nộp để lô hàng đủ điều kiện quyết toán.</p>
              {/* SIL-697 RE-OPEN: nộp nháp cũng bị chặn khi thiếu file —
                  nêu rõ nhóm còn thiếu thay vì nút chết không lý do. */}
              {!podReady && epodRequired && (
                <ul className="driver-task-footer__issues">
                  {!hasYardReceipt && <li>Chưa có Phiếu bãi / phiếu hạ</li>}
                  {!hasSignedNote && <li>Chưa có Biên bản giao nhận có ký nhận</li>}
                </ul>
              )}
            </div>
            <button
              type="button"
              className="driver-task-complete"
              disabled={documentBusy || submitting || completing || (epodRequired && !podReady)}
              title={podWarning ?? undefined}
              onClick={() => void handleSubmitPod(currentSubmission)}
            >
              {submitting ? <Loader2 size={18} className="spin" /> : <FileCheck2 size={18} />}
              <span>{submitting ? 'Đang gửi…' : 'NỘP CHỨNG TỪ E-POD'}</span>
            </button>
          </div>
        </footer>
      )}

      {trip.status !== TripStatus.COMPLETED && trip.status !== TripStatus.CANCELED && <footer className="driver-task-footer">
        <div className="driver-task-footer__body">
          <div className="driver-task-footer__summary">
            <strong>Hoàn thành chuyến</strong>
            {/* SIL-697 RE-OPEN (owner 07:42 27/11): the lot's own evidence
                set is BẮT BUỘC (KB §4.2.4) — the copy says so, and names
                what is missing so the disabled button is never a mystery.
                CR12-05: with require_epod_on_complete off the copy states
                the optional status instead of a red blocker. */}
            {epodRequired ? (
              <p>
                Ảnh chứng từ ({trip.fulfillment?.modeLabel === 'LCL'
                  ? 'Biên bản giao nhận có ký nhận'
                  : 'Phiếu bãi / phiếu hạ, Biên bản giao nhận có ký nhận'}) là
                bắt buộc — thiếu nhóm nào thì chưa nộp và chưa hoàn thành được; bổ sung đủ trước khi bấm HOÀN THÀNH CHUYẾN.
              </p>
            ) : (
              <p>
                Ảnh chứng từ ({trip.fulfillment?.modeLabel === 'LCL'
                  ? 'Biên bản giao nhận có ký nhận'
                  : 'Phiếu bãi / phiếu hạ, Biên bản giao nhận có ký nhận'}) hiện là
                TÙY CHỌN theo cấu hình giai đoạn này — có thể hoàn thành chuyến
                khi chưa có ảnh; vẫn có thể tải ảnh nếu muốn.
              </p>
            )}
            {!podReady && epodRequired && (
              <ul className="driver-task-footer__issues">
                {!hasYardReceipt && <li>Chưa có Phiếu bãi / phiếu hạ</li>}
                {!hasSignedNote && <li>Chưa có Biên bản giao nhận có ký nhận</li>}
              </ul>
            )}
            {trip.status === 'IN_TRANSIT' && !trip.accountingLock && (epodRequired ? podReady : true) && (
              // QA 28/11 finding 05 — "eligible" must never sit beside a
              // disabled button: documents complete (podReady) + unfinished
              // journey milestones (milestoneGate.gated) renders the MISSING
              // milestones right here, beside the disabled action, instead of
              // the conflicting green line. A touch user needs no hover.
              milestoneGate.gated ? (
                <div className="driver-task-footer__milestone-gate" role="alert">
                  {milestoneGate.reason ?? 'Ghi đủ các mốc tiến độ trước khi hoàn tất chuyến.'}
                </div>
              ) : (
                <div className="driver-task-footer__ready">
                  <CheckCircle2 size={16} />
                  <span>Đủ điều kiện hoàn thành chuyến.</span>
                </div>
              )
            )}
          </div>
          <button
            type="button"
            className="driver-task-complete"
            // SIL-1053 (r28d) — thiếu mốc trên luồng lái xe tự ghi thì Hoàn
            // tất khóa + tooltip nêu lý do (cả qua đường pod này). SIL-697
            // RE-OPEN: thiếu chứng từ cũng khóa tại đây (completionBlocked).
            disabled={completionBlocked || submitting || completing || milestoneGate.gated}
            title={milestoneGate.reason ?? podWarning ?? undefined}
            onClick={() => void handleCompleteTrip()}
          >
            <FileCheck2 size={18} />
            <span>
              {completing || submitting ? 'Đang gửi…' : documentBusy ? 'Đang lưu chứng từ…' : podCompleteCtaLabel(trip.status)}
            </span>
          </button>
        </div>
      </footer>}
    </div>
  );
}

export default DriverTripPodPage;
