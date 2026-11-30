import { createHash } from 'node:crypto';

import sharp from 'sharp';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  DRIVER_FULFILLMENT_PROGRESS_SEQUENCE,
  DRIVER_PROGRESS_EVENT_LABELS,
  DriverProgressEventType,
  TripPodFileType,
  TripPodStatus,
  TRIP_POD_FILE_LABELS,
  TRIP_POD_REQUIRED_FILE_TYPES,
  requiredPodFileTypes,
} from '@tingting/shared';

import { db } from '../db';
import * as s from '../db/schema';
import { ApiError } from '../errors';
import { sniffImageType } from '../lib/format';
import { enqueueStorageDelete, STORAGE_DELETE_MODE } from './durable-effect.service';
import { IDEMPOTENCY_ENDPOINTS, runIdempotent } from './idempotency.service';
import { storageService } from './storage.service';
import type { Tx } from './trip-shared';
import { completionEvidenceReady } from './trip-pair-rules.service';
import { isFulfillmentRequired } from './shipment-fulfillment.service';
import { assertTripShipmentAccountingUnlocked } from './shipment-accounting-lock.service';

const MAX_POD_IMAGE_DIMENSION = 2048;
const PDF_MIME_TYPE = 'application/pdf';

export interface DriverPodFileView {
  id: number;
  fileType: TripPodFileType;
  label: string;
  originalFileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  downloadUrl: string;
}

/** SIL-1086 (K2.57) — one superseded version of a saved e-POD file. */
export interface DriverPodFileRevisionView {
  id: number;
  fileId: number;
  fileType: TripPodFileType;
  label: string;
  originalFileName: string;
  mimeType: string;
  sizeBytes: number;
  revision: number;
  uploadedAt: string;
  uploadedByName: string | null;
  replacedAt: string;
  replacedByName: string | null;
  downloadUrl: string;
}

export interface DriverPodSubmissionView {
  id: number;
  tripId: number;
  fulfillmentId: number;
  submissionVersion: number;
  status: TripPodStatus;
  version: number;
  createdAt: string;
  submittedAt: string | null;
  submittedBy: number | null;
  reviewedAt: string | null;
  reviewedBy: number | null;
  rejectionReason: string | null;
  supersedesSubmissionId: number | null;
  sourceTripVersion: number;
  missingRequiredFileTypes: TripPodFileType[];
  isReadyForReview: boolean;
  files: DriverPodFileView[];
  /**
   * SIL-1086 — replaced-out versions of this submission's files, newest
   * first. Attached ONLY on the driver view path (listPodSubmissionsForDriver);
   * the shipment review views keep the leaner shape.
   */
  fileRevisions?: DriverPodFileRevisionView[];
}

export interface ShipmentPodReviewItemView {
  fulfillmentId: number;
  fulfillmentVersion: number;
  shipmentId: number;
  fulfillmentType: typeof s.shipmentFulfillments.$inferSelect.fulfillmentType;
  cargoMode: typeof s.shipmentFulfillments.$inferSelect.cargoMode;
  shipmentContainerId: number | null;
  containerNumber: string | null;
  canceledAt: string | null;
  cancellationDisposition: typeof s.shipmentFulfillments.$inferSelect.cancellationDisposition;
  replacementFulfillmentId: number | null;
  notRequiredReason: string | null;
  required: boolean;
  tripId: number | null;
  tripCode: string | null;
  tripStatus: typeof s.trips.$inferSelect.status | null;
  tripVersion: number | null;
  driverName: string | null;
  currentSubmission: DriverPodSubmissionView | null;
  history: DriverPodSubmissionView[];
}

export interface DriverCompletionEvidenceStatus {
  ready: boolean;
  missing: string[];
  hasDeliveredMilestone: boolean;
  hasSubmittedPod: boolean;
  hasRequiredPodFiles: boolean;
  latestSubmissionId: number | null;
  latestSubmissionStatus: TripPodStatus | null;
}

export interface OwnedFulfillmentTrip {
  tripId: number;
  tripCode: string | null;
  tripStatus: typeof s.trips.$inferSelect.status;
  tripVersion: number;
  paperOrderCollectedAt: Date | null;
  paperOrderCollectedBy: number | null;
  /** Dispatch-frozen factory label (MDN-13) — the trip-surface name authority. */
  factorySiteName: string | null;
  fulfillmentId: number;
  shipmentId: number;
  driverId: number;
}

type UploadFileLike = {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
};

type NormalizedPodUpload = {
  buffer: Buffer;
  extension: 'jpg' | 'pdf';
  mimeType: 'image/jpeg' | 'application/pdf';
  sha256: string;
  sizeBytes: number;
  originalFileName: string;
};

function hashBuffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function isPdfBuffer(buffer: Buffer): boolean {
  return buffer.subarray(0, 5).toString('utf8') === '%PDF-';
}

function hasPdfTrailer(buffer: Buffer): boolean {
  const tail = buffer.subarray(Math.max(0, buffer.length - 1024)).toString('utf8');
  return tail.includes('%%EOF');
}

function fileTypeLabel(fileType: TripPodFileType): string {
  return TRIP_POD_FILE_LABELS[fileType];
}

function buildUploadAttemptSuffix(idempotencyKey: string): string {
  return createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 16);
}

function podFileDownloadUrl(fulfillmentId: number, fileId: number): string {
  return `/api/driver/me/fulfillments/${fulfillmentId}/pod-files/${fileId}`;
}

function podRevisionDownloadUrl(fulfillmentId: number, revisionId: number): string {
  return `/api/driver/me/fulfillments/${fulfillmentId}/pod-file-revisions/${revisionId}`;
}

function shipmentPodFileDownloadUrl(shipmentId: number, fileId: number): string {
  return `/api/shipments/${shipmentId}/pod-files/${fileId}`;
}

function projectSiteSnapshot(snapshot: Record<string, unknown>): Record<string, unknown> {
  const projectSite = (value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const site = value as Record<string, unknown>;
    return {
      id: site.id,
      code: site.code,
      name: site.name,
      siteType: site.siteType,
      address: site.address,
      contactName: site.contactName,
      contactPhone: site.contactPhone,
      contacts: site.contacts,
      googleMapsUrl: site.googleMapsUrl,
      strictRules: site.strictRules,
      sourceVersion: site.sourceVersion,
    };
  };
  return {
    deliverySite: projectSite(snapshot.deliverySite),
    pickupWarehouse: projectSite(snapshot.pickupWarehouse),
  };
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new ApiError(400, `${label} không hợp lệ.`);
  }
}

async function normalizePodUpload(file: UploadFileLike): Promise<NormalizedPodUpload> {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw new ApiError(400, 'Không có tệp e-POD hợp lệ.');
  }
  if (file.size <= 0) {
    throw new ApiError(400, 'Tệp e-POD không hợp lệ.');
  }

  const declaredPdf = file.mimetype === PDF_MIME_TYPE;
  const signedPdf = isPdfBuffer(file.buffer);
  if (declaredPdf || signedPdf) {
    if (!declaredPdf || !signedPdf || !hasPdfTrailer(file.buffer)) {
      throw new ApiError(400, 'Tệp PDF e-POD không hợp lệ hoặc không khớp định dạng khai báo.');
    }
    return {
      buffer: file.buffer,
      extension: 'pdf',
      mimeType: PDF_MIME_TYPE,
      sha256: hashBuffer(file.buffer),
      sizeBytes: file.buffer.length,
      originalFileName: file.originalname.trim() || 'epod.pdf',
    };
  }

  const sniffed = sniffImageType(file.buffer);
  if (!sniffed) {
    throw new ApiError(400, 'Chỉ hỗ trợ ảnh hoặc PDF cho e-POD.');
  }

  try {
    const buffer = await sharp(file.buffer)
      .rotate()
      .resize(MAX_POD_IMAGE_DIMENSION, MAX_POD_IMAGE_DIMENSION, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality: 90 })
      .toBuffer();

    return {
      buffer,
      extension: 'jpg',
      mimeType: 'image/jpeg',
      sha256: hashBuffer(buffer),
      sizeBytes: buffer.length,
      originalFileName: file.originalname.trim() || 'epod.jpg',
    };
  } catch {
    throw new ApiError(400, 'Không thể xử lý tệp e-POD đã tải lên.');
  }
}

function buildPodStorageKey(args: {
  tripId: number;
  submissionId: number;
  fileType: TripPodFileType;
  extension: 'jpg' | 'pdf';
  idempotencyKey: string;
}): string {
  const base = `trip-pod/${args.tripId}/submission-${args.submissionId}`;
  const suffix = buildUploadAttemptSuffix(args.idempotencyKey);
  const slotName = args.fileType === TripPodFileType.TOLL_TICKET
    ? 'toll-ticket'
    : args.fileType.toLowerCase();
  return `${base}/${slotName}-${suffix}.${args.extension}`;
}

function hashStorageKey(storageKey: string): string {
  return createHash('sha256').update(storageKey).digest('hex').slice(0, 32);
}

function buildPodFinalDeleteDedupeKey(fileId: number, storageKey: string): string {
  return `trip-pod-file-final:${fileId}:${hashStorageKey(storageKey)}`;
}

export async function loadOwnedFulfillmentTrip(
  executor: Tx | typeof db,
  fulfillmentId: number,
  driverId: number,
  options: { forUpdate?: boolean; includeCanceled?: boolean; canceledConflict?: string } = {},
): Promise<OwnedFulfillmentTrip> {
  // Driver-visible reads must include the driver's OWN canceled fulfillments
  // (20260916_7: the canceled-trip banner and read-only document views died
  // in a 404 because this scope excluded them). Mutations pass
  // canceledConflict so a canceled row yields one coherent 409 instead of a
  // stray 404/400 depending on which guard ran first.
  const includeCanceled = options.includeCanceled || Boolean(options.canceledConflict);
  const query = executor.select({
    tripId: s.trips.id,
    tripCode: s.trips.tripCode,
    tripStatus: s.trips.status,
    tripVersion: s.trips.version,
    paperOrderCollectedAt: s.trips.paperOrderCollectedAt,
    paperOrderCollectedBy: s.trips.paperOrderCollectedBy,
    factorySiteName: s.trips.factorySiteName,
    fulfillmentId: s.shipmentFulfillments.id,
    shipmentId: s.shipmentFulfillments.shipmentId,
    fulfillmentCanceledAt: s.shipmentFulfillments.canceledAt,
    driverId: s.trips.driverId,
  }).from(s.shipmentFulfillments)
    .innerJoin(s.trips, and(
      eq(s.trips.fulfillmentId, s.shipmentFulfillments.id),
      ...(includeCanceled ? [] : [ne(s.trips.status, 'CANCELED')]),
      isNull(s.trips.deletedAt),
    ))
    .where(and(
      eq(s.shipmentFulfillments.id, fulfillmentId),
      ...(includeCanceled ? [] : [isNull(s.shipmentFulfillments.canceledAt)]),
      eq(s.trips.driverId, driverId),
    ))
    // Card 347 rework (staging probe 05/10): a fulfillment can hold several
    // trips — a CANCELED original plus a live replacement after reassignment.
    // The old unordered .limit(1) let the canceled sibling win, so a live
    // order's detail showed "Chuyến đã hủy". Live trips resolve first
    // (newest first); a canceled trip resolves only when it is all that
    // remains (20260916_7's canceled-trip banner contract).
    .orderBy(asc(sql`(${s.trips.status} = 'CANCELED')`), desc(s.trips.id))
    .limit(1);

  const rows = options.forUpdate ? await query.for('update') : await query;
  const row = rows[0];
  if (!row) {
    throw new ApiError(404, 'Không tìm thấy tác vụ được giao.');
  }
  if (options.canceledConflict && (row.fulfillmentCanceledAt !== null || row.tripStatus === 'CANCELED')) {
    throw new ApiError(409, options.canceledConflict);
  }
  return {
    ...row,
    driverId: row.driverId ?? driverId,
  };
}

async function listOrderedMilestoneTypesTx(
  executor: Tx | typeof db,
  tripId: number,
): Promise<DriverProgressEventType[]> {
  const rows = await executor.select({
    eventType: s.driverProgressEvents.eventType,
    occurredAt: s.driverProgressEvents.occurredAt,
    id: s.driverProgressEvents.id,
  }).from(s.driverProgressEvents)
    .where(and(
      eq(s.driverProgressEvents.tripId, tripId),
      inArray(s.driverProgressEvents.eventType, [...DRIVER_FULFILLMENT_PROGRESS_SEQUENCE]),
    ))
    .orderBy(asc(s.driverProgressEvents.occurredAt), asc(s.driverProgressEvents.id));

  return rows.map((row) => row.eventType as DriverProgressEventType);
}

export async function getDriverCompletionEvidenceStatus(
  tripId: number,
  executor: Tx | typeof db = db,
): Promise<DriverCompletionEvidenceStatus> {
  const milestoneTypes = await listOrderedMilestoneTypesTx(executor, tripId);
  const seen = new Set(milestoneTypes);
  const hasDeliveredMilestone = DRIVER_FULFILLMENT_PROGRESS_SEQUENCE.every((eventType) => seen.has(eventType));

  const [latestSubmission] = await executor.select({
    id: s.tripPodSubmissions.id,
    status: s.tripPodSubmissions.status,
  }).from(s.tripPodSubmissions)
    .where(eq(s.tripPodSubmissions.tripId, tripId))
    .orderBy(desc(s.tripPodSubmissions.submissionVersion))
    .limit(1);

  const requiredFiles = latestSubmission
    ? await executor.select({
      fileType: s.tripPodFiles.fileType,
    }).from(s.tripPodFiles)
      .where(and(
        eq(s.tripPodFiles.submissionId, latestSubmission.id),
        inArray(s.tripPodFiles.fileType, [...TRIP_POD_REQUIRED_FILE_TYPES]),
      ))
    : [];
  const requiredFileTypes = new Set(requiredFiles.map((row) => row.fileType as TripPodFileType));
  const hasRequiredPodFiles = TRIP_POD_REQUIRED_FILE_TYPES.every((fileType) => requiredFileTypes.has(fileType));
  const latestStatus = latestSubmission?.status as TripPodStatus | undefined;
  const hasSubmittedPod = latestStatus === TripPodStatus.SUBMITTED || latestStatus === TripPodStatus.ACCEPTED;

  // Card 261022213755a (TiepVu 22/10-2, owner ruling "let us keep them
  // optional, not compulsory to have image"): the e-POD photos are OPTIONAL
  // driver evidence — `ready` no longer requires the two file types or a
  // submitted e-POD, so a trip can complete without any photo (QA needs to
  // finish lots quickly). The photo facts stay in the payload for the
  // informational counters; only the recorded milestones gate completion.
  // SIL-638 TC9 — the law is unit-pinned as completionEvidenceReady
  // (trip-pair-rules.service); this site only assembles its facts.
  const missing: string[] = [];
  for (const eventType of DRIVER_FULFILLMENT_PROGRESS_SEQUENCE) {
    if (!seen.has(eventType)) {
      missing.push(DRIVER_PROGRESS_EVENT_LABELS[eventType]);
    }
  }

  return {
    ready: completionEvidenceReady({ hasDeliveredMilestone }),
    missing,
    hasDeliveredMilestone,
    hasSubmittedPod,
    hasRequiredPodFiles,
    latestSubmissionId: latestSubmission?.id ?? null,
      latestSubmissionStatus: latestStatus ?? null,
  };
}

/** CR12-05 (SIL-1466) — the mode-aware e-POD gap for the completion gate.
 *  The default completion law is milestone-only (photos optional — card
 *  261022213755a); the `require_epod_on_complete` switch (app_settings
 *  `epod.require_on_complete`) is the one path that re-arms the two-group
 *  photo requirement, and this helper is its check. Reads the latest
 *  submission's files against the lot's OWN required set (SIL-1110
 *  mode-aware — hàng lẻ owes the biên bản alone), mirroring the verdict
 *  buildSubmissionViewsTx reports to the driver's screen, so the server and
 *  the app can never disagree about what is missing. */
export async function getMissingRequiredPodTypesForCompletion(
  tripId: number,
  fulfillmentId: number,
  executor: Tx | typeof db = db,
): Promise<TripPodFileType[]> {
  const [fulfillment] = await executor.select({ cargoMode: s.shipmentFulfillments.cargoMode })
    .from(s.shipmentFulfillments)
    .where(eq(s.shipmentFulfillments.id, fulfillmentId))
    .limit(1);
  const required = requiredPodFileTypes(fulfillment?.cargoMode ?? null);
  if (required.length === 0) return [];
  const [latestSubmission] = await executor.select({ id: s.tripPodSubmissions.id })
    .from(s.tripPodSubmissions)
    .where(eq(s.tripPodSubmissions.tripId, tripId))
    .orderBy(desc(s.tripPodSubmissions.submissionVersion))
    .limit(1);
  if (!latestSubmission) return [...required];
  const files = await executor.select({ fileType: s.tripPodFiles.fileType })
    .from(s.tripPodFiles)
    .where(eq(s.tripPodFiles.submissionId, latestSubmission.id));
  const present = new Set(files.map((row) => row.fileType as TripPodFileType));
  return required.filter((fileType) => !present.has(fileType));
}

async function loadSubmissionTx(
  tx: Tx,
  args: {
    tripId: number;
    submissionId: number;
  },
) {
  const [submission] = await tx.select().from(s.tripPodSubmissions)
    .where(and(
      eq(s.tripPodSubmissions.id, args.submissionId),
      eq(s.tripPodSubmissions.tripId, args.tripId),
    ))
    .limit(1)
    .for('update');
  if (!submission) {
    throw new ApiError(404, 'Không tìm thấy phiên bản e-POD.');
  }
  return submission;
}

async function buildSubmissionViewsTx(
  tx: Tx,
  requests: Array<{ submissionId: number; fulfillmentId: number; shipmentId?: number | null }>,
): Promise<Map<number, DriverPodSubmissionView>> {
  const submissionIds = [...new Set(requests.map((request) => request.submissionId))];
  if (submissionIds.length === 0) {
    return new Map();
  }

  const submissions = await tx.select().from(s.tripPodSubmissions)
    .where(inArray(s.tripPodSubmissions.id, submissionIds));
  const submissionById = new Map(submissions.map((submission) => [submission.id, submission]));

  const files = await tx.select().from(s.tripPodFiles)
    .where(inArray(s.tripPodFiles.submissionId, submissionIds))
    .orderBy(asc(s.tripPodFiles.submissionId), asc(s.tripPodFiles.createdAt), asc(s.tripPodFiles.id));
  const filesBySubmissionId = new Map<number, Array<typeof s.tripPodFiles.$inferSelect>>();
  for (const file of files) {
    const existing = filesBySubmissionId.get(file.submissionId) ?? [];
    existing.push(file);
    filesBySubmissionId.set(file.submissionId, existing);
  }

  const requestBySubmissionId = new Map(requests.map((request) => [request.submissionId, request]));

  // The required set is MODE-AWARE (shared `requiredPodFileTypes`, KB
  // §3.5.2/§3.6.1): hàng lẻ owes no "Phiếu bãi / phiếu hạ" — the biên bản
  // giao nhận is its whole evidence set. The verdict the API reports must
  // read that same law the driver's screen renders, or an LCL submission
  // with the biên bản alone is reported incomplete (isReadyForReview false)
  // while the app correctly calls it complete.
  const fulfillmentModes = await tx.select({
    id: s.shipmentFulfillments.id,
    cargoMode: s.shipmentFulfillments.cargoMode,
  }).from(s.shipmentFulfillments)
    .where(inArray(s.shipmentFulfillments.id, [...new Set(requests.map((request) => request.fulfillmentId))]));
  const modeByFulfillmentId = new Map(fulfillmentModes.map((row) => [row.id, row.cargoMode]));
  const views = new Map<number, DriverPodSubmissionView>();
  for (const submissionId of submissionIds) {
    const submission = submissionById.get(submissionId);
    if (!submission) {
      throw new ApiError(404, 'Không tìm thấy phiên bản e-POD.');
    }
    const request = requestBySubmissionId.get(submissionId);
    if (!request) {
      continue;
    }
    const submissionFiles = filesBySubmissionId.get(submission.id) ?? [];
    const fileTypes = new Set(submissionFiles.map((file) => file.fileType as TripPodFileType));
    const missingRequiredFileTypes = requiredPodFileTypes(modeByFulfillmentId.get(request.fulfillmentId) ?? null)
      .filter((fileType) => !fileTypes.has(fileType));

    views.set(submission.id, {
      id: submission.id,
      tripId: submission.tripId,
      fulfillmentId: submission.fulfillmentId,
      submissionVersion: submission.submissionVersion,
      status: submission.status as TripPodStatus,
      version: submission.version,
      createdAt: submission.createdAt.toISOString(),
      submittedAt: submission.submittedAt?.toISOString() ?? null,
      submittedBy: submission.submittedBy ?? null,
      reviewedAt: submission.reviewedAt?.toISOString() ?? null,
      reviewedBy: submission.reviewedBy ?? null,
      rejectionReason: submission.rejectionReason ?? null,
      supersedesSubmissionId: submission.supersedesSubmissionId ?? null,
      sourceTripVersion: submission.sourceTripVersion,
      missingRequiredFileTypes,
      isReadyForReview: submission.status === TripPodStatus.SUBMITTED && missingRequiredFileTypes.length === 0,
      files: submissionFiles.map((file) => ({
        id: file.id,
        fileType: file.fileType as TripPodFileType,
        label: fileTypeLabel(file.fileType as TripPodFileType),
        originalFileName: file.originalFileName,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        createdAt: file.createdAt.toISOString(),
        downloadUrl: request.shipmentId != null
          ? shipmentPodFileDownloadUrl(request.shipmentId, file.id)
          : podFileDownloadUrl(request.fulfillmentId, file.id),
      })),
    });
  }

  return views;
}

async function buildSubmissionViewTx(
  tx: Tx,
  args: { submissionId: number; fulfillmentId: number; shipmentId?: number | null },
): Promise<DriverPodSubmissionView> {
  const views = await buildSubmissionViewsTx(tx, [args]);
  const view = views.get(args.submissionId);
  if (!view) {
    throw new ApiError(404, 'Không tìm thấy phiên bản e-POD.');
  }
  return view;
}

/**
 * SIL-1086 — replaced-out versions for the given submissions, newest revision
 * first, grouped by submission id. Uploader/replacer display names resolve
 * through users.full_name with the username fallback (audit-log convention).
 * Driver-path only: the shipment review views never pay for this query.
 */
async function buildFileRevisionViewsBySubmissionTx(
  tx: Tx,
  args: { submissionIds: number[]; fulfillmentId: number },
): Promise<Map<number, DriverPodFileRevisionView[]>> {
  const grouped = new Map<number, DriverPodFileRevisionView[]>();
  if (args.submissionIds.length === 0) return grouped;

  const uploader = alias(s.users, 'pod_revision_uploader');
  const replacer = alias(s.users, 'pod_revision_replacer');
  const rows = await tx.select({
    id: s.tripPodFileRevisions.id,
    fileId: s.tripPodFileRevisions.fileId,
    fileType: s.tripPodFileRevisions.fileType,
    originalFileName: s.tripPodFileRevisions.originalFileName,
    mimeType: s.tripPodFileRevisions.mimeType,
    sizeBytes: s.tripPodFileRevisions.sizeBytes,
    revision: s.tripPodFileRevisions.revision,
    uploadedAt: s.tripPodFileRevisions.uploadedAt,
    replacedAt: s.tripPodFileRevisions.replacedAt,
    uploadedByName: sql<string | null>`coalesce(${uploader.fullName}, ${uploader.username})`,
    replacedByName: sql<string | null>`coalesce(${replacer.fullName}, ${replacer.username})`,
    submissionId: s.tripPodFileRevisions.submissionId,
  }).from(s.tripPodFileRevisions)
    .leftJoin(uploader, eq(uploader.id, s.tripPodFileRevisions.uploadedBy))
    .leftJoin(replacer, eq(replacer.id, s.tripPodFileRevisions.replacedBy))
    .where(inArray(s.tripPodFileRevisions.submissionId, args.submissionIds))
    .orderBy(asc(s.tripPodFileRevisions.submissionId), desc(s.tripPodFileRevisions.revision));

  for (const row of rows) {
    const fileType = row.fileType as TripPodFileType;
    const view: DriverPodFileRevisionView = {
      id: row.id,
      fileId: row.fileId,
      fileType,
      label: fileTypeLabel(fileType),
      originalFileName: row.originalFileName,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      revision: row.revision,
      uploadedAt: row.uploadedAt.toISOString(),
      uploadedByName: row.uploadedByName ?? null,
      replacedAt: row.replacedAt.toISOString(),
      replacedByName: row.replacedByName ?? null,
      downloadUrl: podRevisionDownloadUrl(args.fulfillmentId, row.id),
    };
    const existing = grouped.get(row.submissionId) ?? [];
    existing.push(view);
    grouped.set(row.submissionId, existing);
  }
  return grouped;
}

export async function listPodSubmissionsForDriver(
  driverId: number,
  fulfillmentId: number,
): Promise<DriverPodSubmissionView[]> {
  const ownedTrip = await loadOwnedFulfillmentTrip(db, fulfillmentId, driverId, { includeCanceled: true });
  return db.transaction(async (tx) => {
    const rows = await tx.select({
      id: s.tripPodSubmissions.id,
    }).from(s.tripPodSubmissions)
      .where(eq(s.tripPodSubmissions.tripId, ownedTrip.tripId))
      .orderBy(desc(s.tripPodSubmissions.submissionVersion), desc(s.tripPodSubmissions.id));
    const requests = rows.map((row) => ({
      submissionId: row.id,
      fulfillmentId,
    }));
    const views = await buildSubmissionViewsTx(tx, requests);
    // SIL-1086 — the driver view is the only consumer of replacement history;
    // attach per-submission so the pod detail wire carries it with no extra
    // round trip.
    const revisionsBySubmission = await buildFileRevisionViewsBySubmissionTx(tx, {
      submissionIds: requests.map((request) => request.submissionId),
      fulfillmentId,
    });
    return requests.map((request) => views.get(request.submissionId)).filter((value): value is DriverPodSubmissionView => value != null)
      .map((view) => {
        const fileRevisions = revisionsBySubmission.get(view.id);
        return fileRevisions && fileRevisions.length > 0 ? { ...view, fileRevisions } : view;
      });
  });
}

export async function createPodSubmission(args: {
  driverId: number;
  actorUserId: number;
  fulfillmentId: number;
  expectedVersion: number;
  idempotencyKey: string;
}): Promise<{ submission: DriverPodSubmissionView; replayed: boolean }> {
  assertPositiveInteger(args.fulfillmentId, 'Tác vụ');
  assertPositiveInteger(args.expectedVersion, 'Phiên bản chuyến');

  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.TRIP_POD_CREATE,
    idempotencyKey: args.idempotencyKey,
    payload: {
      driverId: args.driverId,
      actorUserId: args.actorUserId,
      fulfillmentId: args.fulfillmentId,
      expectedVersion: args.expectedVersion,
    },
    createdBy: args.actorUserId,
    entityType: 'trip_pod_submission',
    responseStatusCode: 201,
    create: async (tx) => {
      let ownedTrip = await loadOwnedFulfillmentTrip(tx, args.fulfillmentId, args.driverId, { canceledConflict: 'Chuyến đi đã hủy — không thể thực hiện thao tác này.' });
      await assertTripShipmentAccountingUnlocked(tx, ownedTrip.tripId);
      ownedTrip = await loadOwnedFulfillmentTrip(tx, args.fulfillmentId, args.driverId, { forUpdate: true });
      if (ownedTrip.tripVersion !== args.expectedVersion) {
        throw new ApiError(409, 'Chuyến đi đã thay đổi. Vui lòng tải lại tác vụ.');
      }

      const [latest] = await tx.select().from(s.tripPodSubmissions)
        .where(eq(s.tripPodSubmissions.tripId, ownedTrip.tripId))
        .orderBy(desc(s.tripPodSubmissions.submissionVersion))
        .limit(1)
        .for('update');

      if (latest?.status === TripPodStatus.DRAFT || latest?.status === TripPodStatus.SUBMITTED) {
        throw new ApiError(409, 'Đã có một e-POD đang mở cho tác vụ này.');
      }
      if (latest?.status === TripPodStatus.ACCEPTED) {
        throw new ApiError(409, 'e-POD đã được xác nhận và không thể tạo phiên bản mới.');
      }
      if (latest && latest.status !== TripPodStatus.REJECTED) {
        throw new ApiError(409, 'Không thể tạo phiên bản e-POD mới cho tác vụ này.');
      }

      const [submission] = await tx.insert(s.tripPodSubmissions).values({
        tripId: ownedTrip.tripId,
        fulfillmentId: ownedTrip.fulfillmentId,
        submissionVersion: (latest?.submissionVersion ?? 0) + 1,
        sourceTripVersion: ownedTrip.tripVersion,
        supersedesSubmissionId: latest?.status === TripPodStatus.REJECTED ? latest.id : null,
      }).returning({ id: s.tripPodSubmissions.id });

      return buildSubmissionViewTx(tx, {
        submissionId: submission.id,
        fulfillmentId: ownedTrip.fulfillmentId,
      });
    },
    getEntityId: (value) => value.id,
  });

  return { submission: outcome.result, replayed: outcome.replayed };
}

export async function attachPodFile(args: {
  driverId: number;
  actorUserId: number;
  fulfillmentId: number;
  submissionId: number;
  expectedVersion: number;
  idempotencyKey: string;
  fileType: TripPodFileType;
  file: UploadFileLike;
}): Promise<{ submission: DriverPodSubmissionView; replayed: boolean }> {
  assertPositiveInteger(args.fulfillmentId, 'Tác vụ');
  assertPositiveInteger(args.submissionId, 'Phiên bản e-POD');
  assertPositiveInteger(args.expectedVersion, 'Phiên bản e-POD');

  const normalized = await normalizePodUpload(args.file);
  let uploadedStorageKey: string | null = null;

  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.TRIP_POD_FILE_ATTACH,
    idempotencyKey: args.idempotencyKey,
    payload: {
      driverId: args.driverId,
      actorUserId: args.actorUserId,
      fulfillmentId: args.fulfillmentId,
      submissionId: args.submissionId,
      expectedVersion: args.expectedVersion,
      fileType: args.fileType,
      sha256: normalized.sha256,
      sizeBytes: normalized.sizeBytes,
    },
    createdBy: args.actorUserId,
    entityType: 'trip_pod_submission',
    responseStatusCode: 200,
    create: async (tx) => {
      let ownedTrip = await loadOwnedFulfillmentTrip(tx, args.fulfillmentId, args.driverId, { canceledConflict: 'Chuyến đi đã hủy — không thể thực hiện thao tác này.' });
      await assertTripShipmentAccountingUnlocked(tx, ownedTrip.tripId);
      ownedTrip = await loadOwnedFulfillmentTrip(tx, args.fulfillmentId, args.driverId, { forUpdate: true });
      const submission = await loadSubmissionTx(tx, {
        tripId: ownedTrip.tripId,
        submissionId: args.submissionId,
      });
      if (submission.version !== args.expectedVersion) {
        throw new ApiError(409, 'Phiên bản e-POD đã thay đổi. Vui lòng tải lại.');
      }
      if (submission.status !== TripPodStatus.DRAFT) {
        throw new ApiError(409, 'Chỉ có thể cập nhật e-POD ở trạng thái nháp.');
      }

      const storageKey = buildPodStorageKey({
        tripId: ownedTrip.tripId,
        submissionId: submission.id,
        fileType: args.fileType,
        extension: normalized.extension,
        idempotencyKey: args.idempotencyKey,
      });
      uploadedStorageKey = storageKey;
      await storageService.upload(normalized.buffer, storageKey);

      const [existingRequiredSlot] = args.fileType === TripPodFileType.TOLL_TICKET
        ? []
        : await tx.select({ id: s.tripPodFiles.id, storageKey: s.tripPodFiles.storageKey }).from(s.tripPodFiles)
          .where(and(
            eq(s.tripPodFiles.submissionId, submission.id),
            eq(s.tripPodFiles.fileType, args.fileType),
          ))
          .limit(1)
          .for('update');

      if (existingRequiredSlot) {
        if (existingRequiredSlot.storageKey !== storageKey) {
          await enqueueStorageDelete(tx, {
            dedupeKey: buildPodFinalDeleteDedupeKey(existingRequiredSlot.id, existingRequiredSlot.storageKey),
            payload: {
              storageKey: existingRequiredSlot.storageKey,
              mode: STORAGE_DELETE_MODE.FINAL_DELETE,
              entityType: 'trip_pod_files',
              entityId: existingRequiredSlot.id,
            },
          });
        }
        await tx.update(s.tripPodFiles).set({
          storageKey,
          originalFileName: normalized.originalFileName,
          mimeType: normalized.mimeType,
          sizeBytes: normalized.sizeBytes,
          sha256: normalized.sha256,
          uploadedBy: args.actorUserId,
          createdAt: new Date(),
        }).where(eq(s.tripPodFiles.id, existingRequiredSlot.id));
      } else {
        await tx.insert(s.tripPodFiles).values({
          submissionId: submission.id,
          fileType: args.fileType,
          storageKey,
          originalFileName: normalized.originalFileName,
          mimeType: normalized.mimeType,
          sizeBytes: normalized.sizeBytes,
          sha256: normalized.sha256,
          uploadedBy: args.actorUserId,
        });
      }

      const [updated] = await tx.update(s.tripPodSubmissions).set({
        version: sql`${s.tripPodSubmissions.version} + 1`,
        updatedAt: new Date(),
      }).where(eq(s.tripPodSubmissions.id, submission.id))
        .returning({ id: s.tripPodSubmissions.id });

      return buildSubmissionViewTx(tx, {
        submissionId: updated.id,
        fulfillmentId: ownedTrip.fulfillmentId,
      });
    },
    getEntityId: (value) => value.id,
    onTransactionRollback: async () => {
      if (uploadedStorageKey) {
        await storageService.delete(uploadedStorageKey).catch(() => undefined);
      }
    },
  });

  return { submission: outcome.result, replayed: outcome.replayed };
}

/**
 * Card 071026212500 — let a driver take back a photo they uploaded into their
 * own DRAFT submission.
 *
 * Until this existed there was no delete path for an e-POD file at all — not for
 * the driver, not for admin/CUS — so a mis-upload was welded into its slot
 * forever. attachPodFile already replaces the file when the driver re-uploads
 * over an occupied slot and already queues the old blob for deletion, so the
 * storage machinery was in production; only the deliberate step was missing.
 *
 * The boundary is not invented here: attachPodFile refuses every status but
 * DRAFT (see above), so a draft is the driver's own editable work and a
 * submitted submission is a frozen record of what was handed in. Only the draft
 * half is opened here. Removing evidence after submission stays refused — that
 * is a business decision this card does not make.
 *
 * The row is hard-deleted because trip_pod_files has no deleted_at and carries a
 * unique (submission_id, file_type) index: keeping the row would keep the slot
 * occupied, so a soft delete would not actually free anything. The blob is
 * removed by a durable job rather than inside the transaction, so a rollback can
 * neither lose the blob nor leave the row dangling.
 */
export async function removePodFile(args: {
  driverId: number;
  actorUserId: number;
  fulfillmentId: number;
  submissionId: number;
  fileId: number;
  expectedVersion: number;
  idempotencyKey: string;
}): Promise<{ submission: DriverPodSubmissionView; replayed: boolean }> {
  assertPositiveInteger(args.fulfillmentId, 'Tác vụ');
  assertPositiveInteger(args.submissionId, 'Phiên bản e-POD');
  assertPositiveInteger(args.fileId, 'Tệp e-POD');
  assertPositiveInteger(args.expectedVersion, 'Phiên bản e-POD');

  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.TRIP_POD_FILE_DELETE,
    idempotencyKey: args.idempotencyKey,
    payload: {
      driverId: args.driverId,
      actorUserId: args.actorUserId,
      fulfillmentId: args.fulfillmentId,
      submissionId: args.submissionId,
      fileId: args.fileId,
      expectedVersion: args.expectedVersion,
    },
    createdBy: args.actorUserId,
    entityType: 'trip_pod_submission',
    responseStatusCode: 200,
    create: async (tx) => {
      let ownedTrip = await loadOwnedFulfillmentTrip(tx, args.fulfillmentId, args.driverId, { canceledConflict: 'Chuyến đi đã hủy — không thể thực hiện thao tác này.' });
      await assertTripShipmentAccountingUnlocked(tx, ownedTrip.tripId);
      ownedTrip = await loadOwnedFulfillmentTrip(tx, args.fulfillmentId, args.driverId, { forUpdate: true });
      const submission = await loadSubmissionTx(tx, {
        tripId: ownedTrip.tripId,
        submissionId: args.submissionId,
      });
      if (submission.version !== args.expectedVersion) {
        throw new ApiError(409, 'Phiên bản e-POD đã thay đổi. Vui lòng tải lại.');
      }
      // Same sentence attachPodFile uses, so the driver reads one rule, not two.
      if (submission.status !== TripPodStatus.DRAFT) {
        throw new ApiError(409, 'Chỉ có thể cập nhật e-POD ở trạng thái nháp.');
      }

      const [target] = await tx.select({
        id: s.tripPodFiles.id,
        storageKey: s.tripPodFiles.storageKey,
      }).from(s.tripPodFiles)
        .where(and(
          eq(s.tripPodFiles.id, args.fileId),
          eq(s.tripPodFiles.submissionId, submission.id),
        ))
        .limit(1);
      if (!target) {
        throw new ApiError(404, 'Không tìm thấy tệp e-POD trong phiên bản này.');
      }

      await tx.delete(s.tripPodFiles).where(eq(s.tripPodFiles.id, target.id));
      await enqueueStorageDelete(tx, {
        dedupeKey: buildPodFinalDeleteDedupeKey(target.id, target.storageKey),
        payload: {
          storageKey: target.storageKey,
          mode: STORAGE_DELETE_MODE.FINAL_DELETE,
          entityType: 'trip_pod_files',
          entityId: target.id,
        },
      });

      const [updated] = await tx.update(s.tripPodSubmissions).set({
        version: sql`${s.tripPodSubmissions.version} + 1`,
        updatedAt: new Date(),
      }).where(eq(s.tripPodSubmissions.id, submission.id))
        .returning({ id: s.tripPodSubmissions.id });

      return buildSubmissionViewTx(tx, {
        submissionId: updated.id,
        fulfillmentId: ownedTrip.fulfillmentId,
      });
    },
    getEntityId: (value) => value.id,
  });

  return { submission: outcome.result, replayed: outcome.replayed };
}

/**
 * SIL-1086 (K2.57) — replace a file in a SAVED e-POD submission (SUBMITTED or
 * ACCEPTED). Unlike the draft re-upload in attachPodFile — which deletes the
 * superseded blob — a saved replacement keeps history: the old version is
 * appended to trip_pod_file_revisions (who uploaded it, who replaced it, when)
 * and its blob STAYS in storage, so the previous file remains viewable through
 * the revision history. The slot itself still holds exactly one file:
 * trip_pod_files is updated in place, so the unique (submission_id, file_type)
 * index and every existing reader keep their shape.
 *
 * DRAFT submissions keep using attachPodFile — the driver's own editable work
 * writes no history rows and its replaced blob is deleted as before. The
 * accounting lock rides the call like every other POD mutation: once the lot's
 * finance is confirmed the evidence is frozen again.
 */
export async function replaceSavedPodFile(args: {
  driverId: number;
  actorUserId: number;
  fulfillmentId: number;
  submissionId: number;
  fileId: number;
  expectedVersion: number;
  idempotencyKey: string;
  file: UploadFileLike;
}): Promise<{ submission: DriverPodSubmissionView; replayed: boolean }> {
  assertPositiveInteger(args.fulfillmentId, 'Tác vụ');
  assertPositiveInteger(args.submissionId, 'Phiên bản e-POD');
  assertPositiveInteger(args.fileId, 'Tệp e-POD');
  assertPositiveInteger(args.expectedVersion, 'Phiên bản e-POD');

  const normalized = await normalizePodUpload(args.file);
  let uploadedStorageKey: string | null = null;

  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.TRIP_POD_FILE_REPLACE,
    idempotencyKey: args.idempotencyKey,
    payload: {
      driverId: args.driverId,
      actorUserId: args.actorUserId,
      fulfillmentId: args.fulfillmentId,
      submissionId: args.submissionId,
      fileId: args.fileId,
      expectedVersion: args.expectedVersion,
      sha256: normalized.sha256,
      sizeBytes: normalized.sizeBytes,
    },
    createdBy: args.actorUserId,
    entityType: 'trip_pod_submission',
    responseStatusCode: 200,
    create: async (tx) => {
      let ownedTrip = await loadOwnedFulfillmentTrip(tx, args.fulfillmentId, args.driverId, { canceledConflict: 'Chuyến đi đã hủy — không thể thực hiện thao tác này.' });
      await assertTripShipmentAccountingUnlocked(tx, ownedTrip.tripId);
      ownedTrip = await loadOwnedFulfillmentTrip(tx, args.fulfillmentId, args.driverId, { forUpdate: true });
      const submission = await loadSubmissionTx(tx, {
        tripId: ownedTrip.tripId,
        submissionId: args.submissionId,
      });
      if (submission.version !== args.expectedVersion) {
        throw new ApiError(409, 'Phiên bản e-POD đã thay đổi. Vui lòng tải lại.');
      }
      if (submission.status !== TripPodStatus.SUBMITTED && submission.status !== TripPodStatus.ACCEPTED) {
        throw new ApiError(409, 'Chỉ thay thế được tệp khi e-POD đã nộp. Bản nháp dùng nút tải lên bình thường.');
      }

      const [target] = await tx.select().from(s.tripPodFiles)
        .where(and(
          eq(s.tripPodFiles.id, args.fileId),
          eq(s.tripPodFiles.submissionId, submission.id),
        ))
        .limit(1)
        .for('update');
      if (!target) {
        throw new ApiError(404, 'Không tìm thấy tệp e-POD trong phiên bản này.');
      }

      const fileType = target.fileType as TripPodFileType;
      const storageKey = buildPodStorageKey({
        tripId: ownedTrip.tripId,
        submissionId: submission.id,
        fileType,
        extension: normalized.extension,
        idempotencyKey: args.idempotencyKey,
      });
      uploadedStorageKey = storageKey;
      await storageService.upload(normalized.buffer, storageKey);

      const [highest] = await tx.select({ revision: s.tripPodFileRevisions.revision })
        .from(s.tripPodFileRevisions)
        .where(eq(s.tripPodFileRevisions.fileId, target.id))
        .orderBy(desc(s.tripPodFileRevisions.revision))
        .limit(1);

      await tx.insert(s.tripPodFileRevisions).values({
        fileId: target.id,
        submissionId: submission.id,
        fileType,
        storageKey: target.storageKey,
        originalFileName: target.originalFileName,
        mimeType: target.mimeType,
        sizeBytes: target.sizeBytes,
        sha256: target.sha256,
        uploadedBy: target.uploadedBy,
        uploadedAt: target.createdAt,
        replacedBy: args.actorUserId,
        replacedAt: new Date(),
        revision: (highest?.revision ?? 0) + 1,
      });

      await tx.update(s.tripPodFiles).set({
        storageKey,
        originalFileName: normalized.originalFileName,
        mimeType: normalized.mimeType,
        sizeBytes: normalized.sizeBytes,
        sha256: normalized.sha256,
        uploadedBy: args.actorUserId,
        createdAt: new Date(),
      }).where(eq(s.tripPodFiles.id, target.id));

      // Deliberately NO enqueueStorageDelete for the superseded blob —
      // SIL-1086 keeps every replaced version viewable from the history.

      const [updated] = await tx.update(s.tripPodSubmissions).set({
        version: sql`${s.tripPodSubmissions.version} + 1`,
        updatedAt: new Date(),
      }).where(eq(s.tripPodSubmissions.id, submission.id))
        .returning({ id: s.tripPodSubmissions.id });

      return buildSubmissionViewTx(tx, {
        submissionId: updated.id,
        fulfillmentId: ownedTrip.fulfillmentId,
      });
    },
    getEntityId: (value) => value.id,
    onTransactionRollback: async () => {
      if (uploadedStorageKey) {
        await storageService.delete(uploadedStorageKey).catch(() => undefined);
      }
    },
  });

  return { submission: outcome.result, replayed: outcome.replayed };
}

export async function submitPod(args: {
  driverId: number;
  actorUserId: number;
  fulfillmentId: number;
  submissionId: number;
  expectedVersion: number;
  idempotencyKey: string;
}): Promise<{ submission: DriverPodSubmissionView; replayed: boolean }> {
  assertPositiveInteger(args.fulfillmentId, 'Tác vụ');
  assertPositiveInteger(args.submissionId, 'Phiên bản e-POD');
  assertPositiveInteger(args.expectedVersion, 'Phiên bản e-POD');

  const outcome = await runIdempotent({
    endpoint: IDEMPOTENCY_ENDPOINTS.TRIP_POD_SUBMIT,
    idempotencyKey: args.idempotencyKey,
    payload: {
      driverId: args.driverId,
      actorUserId: args.actorUserId,
      fulfillmentId: args.fulfillmentId,
      submissionId: args.submissionId,
      expectedVersion: args.expectedVersion,
    },
    createdBy: args.actorUserId,
    entityType: 'trip_pod_submission',
    responseStatusCode: 200,
    create: async (tx) => {
      let ownedTrip = await loadOwnedFulfillmentTrip(tx, args.fulfillmentId, args.driverId, { canceledConflict: 'Chuyến đi đã hủy — không thể thực hiện thao tác này.' });
      await assertTripShipmentAccountingUnlocked(tx, ownedTrip.tripId);
      ownedTrip = await loadOwnedFulfillmentTrip(tx, args.fulfillmentId, args.driverId, { forUpdate: true });
      const submission = await loadSubmissionTx(tx, {
        tripId: ownedTrip.tripId,
        submissionId: args.submissionId,
      });
      if (submission.version !== args.expectedVersion) {
        throw new ApiError(409, 'Phiên bản e-POD đã thay đổi. Vui lòng tải lại.');
      }
      if (submission.status !== TripPodStatus.DRAFT) {
        throw new ApiError(409, 'e-POD này không còn ở trạng thái nháp.');
      }

      // SIL-697 resolved (owner 09/11): the 22/10 law (card 261022213755a —
      // "0 ảnh vẫn hoàn thành chuyến", e-POD/ảnh TÙY CHỌN) plus the shipped
      // SIL-733 PASS are the newest binding decisions, so they win over the
      // 06/11 block ruling recorded earlier on this card. A draft missing
      // either evidence type MAY move to SUBMITTED: the FE warns softly
      // before sending ("Thiếu N file e-POD — nên bổ sung") and completion
      // never blocks on e-POD, so an incomplete submit no longer strands the
      // trip — files can still be attached later whenever the submission
      // state allows.

      const [updated] = await tx.update(s.tripPodSubmissions).set({
        status: TripPodStatus.SUBMITTED,
        submittedBy: args.actorUserId,
        submittedAt: new Date(),
        version: sql`${s.tripPodSubmissions.version} + 1`,
        updatedAt: new Date(),
      }).where(eq(s.tripPodSubmissions.id, submission.id))
        .returning({ id: s.tripPodSubmissions.id });

      const { recomputeShipmentCompletion } = await import('./shipment.service.js');
      await recomputeShipmentCompletion(ownedTrip.shipmentId, { changedBy: args.actorUserId }, tx);

      return buildSubmissionViewTx(tx, {
        submissionId: updated.id,
        fulfillmentId: ownedTrip.fulfillmentId,
      });
    },
    getEntityId: (value) => value.id,
  });

  return { submission: outcome.result, replayed: outcome.replayed };
}

export async function getDriverPodFileForDownload(args: {
  driverId: number;
  fulfillmentId: number;
  fileId: number;
}): Promise<{
  mimeType: string;
  originalFileName: string;
  buffer: Buffer;
}> {
  assertPositiveInteger(args.fulfillmentId, 'Tác vụ');
  assertPositiveInteger(args.fileId, 'Tệp e-POD');

  return db.transaction(async (tx) => {
    const ownedTrip = await loadOwnedFulfillmentTrip(tx, args.fulfillmentId, args.driverId, { forUpdate: false, canceledConflict: 'Chuyến đi đã hủy — không thể thực hiện thao tác này.' });
    const [fileRow] = await tx.select({
      id: s.tripPodFiles.id,
      storageKey: s.tripPodFiles.storageKey,
      mimeType: s.tripPodFiles.mimeType,
      originalFileName: s.tripPodFiles.originalFileName,
    }).from(s.tripPodFiles)
      .innerJoin(s.tripPodSubmissions, eq(s.tripPodSubmissions.id, s.tripPodFiles.submissionId))
      .where(and(
        eq(s.tripPodFiles.id, args.fileId),
        eq(s.tripPodSubmissions.tripId, ownedTrip.tripId),
      ))
      .limit(1);

    if (!fileRow) {
      throw new ApiError(404, 'Không tìm thấy tệp e-POD.');
    }
    const buffer = await storageService.read(fileRow.storageKey);
    if (!buffer) {
      throw new ApiError(404, 'Không tìm thấy tệp e-POD.');
    }

    return {
      mimeType: fileRow.mimeType,
      originalFileName: fileRow.originalFileName,
      buffer,
    };
  });
}

/**
 * SIL-1086 — stream one REPLACED-OUT e-POD version from the history. Ownership
 * chains revision → file → submission → trip owned by the caller's driver, the
 * same chain getDriverPodFileForDownload enforces for current files.
 */
export async function getDriverPodRevisionForDownload(args: {
  driverId: number;
  fulfillmentId: number;
  revisionId: number;
}): Promise<{
  mimeType: string;
  originalFileName: string;
  buffer: Buffer;
}> {
  assertPositiveInteger(args.fulfillmentId, 'Tác vụ');
  assertPositiveInteger(args.revisionId, 'Phiên bản tệp e-POD');

  return db.transaction(async (tx) => {
    const ownedTrip = await loadOwnedFulfillmentTrip(tx, args.fulfillmentId, args.driverId, { forUpdate: false, canceledConflict: 'Chuyến đi đã hủy — không thể thực hiện thao tác này.' });
    const [revisionRow] = await tx.select({
      storageKey: s.tripPodFileRevisions.storageKey,
      mimeType: s.tripPodFileRevisions.mimeType,
      originalFileName: s.tripPodFileRevisions.originalFileName,
    }).from(s.tripPodFileRevisions)
      .innerJoin(s.tripPodSubmissions, eq(s.tripPodSubmissions.id, s.tripPodFileRevisions.submissionId))
      .where(and(
        eq(s.tripPodFileRevisions.id, args.revisionId),
        eq(s.tripPodSubmissions.tripId, ownedTrip.tripId),
      ))
      .limit(1);

    if (!revisionRow) {
      throw new ApiError(404, 'Không tìm thấy phiên bản tệp e-POD.');
    }
    const buffer = await storageService.read(revisionRow.storageKey);
    if (!buffer) {
      throw new ApiError(404, 'Không tìm thấy phiên bản tệp e-POD.');
    }

    return {
      mimeType: revisionRow.mimeType,
      originalFileName: revisionRow.originalFileName,
      buffer,
    };
  });
}

export async function listShipmentPodReviewItems(
  shipmentId: number,
): Promise<ShipmentPodReviewItemView[]> {
  assertPositiveInteger(shipmentId, 'Lô hàng');

  return db.transaction(async (tx) => {
    const fulfillments = await tx.select({
      fulfillment: s.shipmentFulfillments,
      containerNumber: s.shipmentContainers.containerNumber,
      tripId: s.trips.id,
      tripCode: s.trips.tripCode,
      tripStatus: s.trips.status,
      tripVersion: s.trips.version,
      driverName: s.drivers.name,
    }).from(s.shipmentFulfillments)
      .leftJoin(s.shipmentContainers, eq(s.shipmentContainers.id, s.shipmentFulfillments.shipmentContainerId))
      .leftJoin(s.trips, and(
        eq(s.trips.fulfillmentId, s.shipmentFulfillments.id),
        isNull(s.trips.deletedAt),
      ))
      .leftJoin(s.drivers, eq(s.drivers.id, s.trips.driverId))
      .where(eq(s.shipmentFulfillments.shipmentId, shipmentId))
      .orderBy(asc(s.shipmentFulfillments.id), desc(s.trips.createdAt), desc(s.trips.id));

    const latestTripByFulfillment = new Map<number, typeof fulfillments[number]>();
    for (const row of fulfillments) {
      if (!latestTripByFulfillment.has(row.fulfillment.id)) {
        latestTripByFulfillment.set(row.fulfillment.id, row);
      }
    }

    const fulfillmentRows = [...latestTripByFulfillment.values()];
    const replacementById = new Map(
      fulfillmentRows.map((row) => [row.fulfillment.id, row.fulfillment]),
    );
    const fulfillmentIds = fulfillmentRows.map((row) => row.fulfillment.id);
    const submissionRows = fulfillmentIds.length === 0
      ? []
      : await tx.select({
        id: s.tripPodSubmissions.id,
        fulfillmentId: s.tripPodSubmissions.fulfillmentId,
      }).from(s.tripPodSubmissions)
        .where(inArray(s.tripPodSubmissions.fulfillmentId, fulfillmentIds))
        .orderBy(desc(s.tripPodSubmissions.submissionVersion), desc(s.tripPodSubmissions.id));

    const submissionIdsByFulfillment = new Map<number, number[]>();
    for (const row of submissionRows) {
      const existing = submissionIdsByFulfillment.get(row.fulfillmentId) ?? [];
      existing.push(row.id);
      submissionIdsByFulfillment.set(row.fulfillmentId, existing);
    }

    const submissionRequests = fulfillmentRows.flatMap((row) =>
      (submissionIdsByFulfillment.get(row.fulfillment.id) ?? []).map((submissionId) => ({
        submissionId,
        fulfillmentId: row.fulfillment.id,
        shipmentId,
      })),
    );
    const submissionViews = await buildSubmissionViewsTx(tx, submissionRequests);

    const items: ShipmentPodReviewItemView[] = [];
    for (const row of fulfillmentRows) {
      const submissionIds = submissionIdsByFulfillment.get(row.fulfillment.id) ?? [];
      const submissions = submissionIds
        .map((submissionId) => submissionViews.get(submissionId))
        .filter((value): value is DriverPodSubmissionView => value != null);

      items.push({
        fulfillmentId: row.fulfillment.id,
        fulfillmentVersion: row.fulfillment.version,
        shipmentId: row.fulfillment.shipmentId,
        fulfillmentType: row.fulfillment.fulfillmentType,
        cargoMode: row.fulfillment.cargoMode,
        shipmentContainerId: row.fulfillment.shipmentContainerId,
        containerNumber: row.containerNumber ?? null,
        canceledAt: row.fulfillment.canceledAt?.toISOString() ?? null,
        cancellationDisposition: row.fulfillment.cancellationDisposition,
        replacementFulfillmentId: row.fulfillment.replacementFulfillmentId,
        notRequiredReason: row.fulfillment.notRequiredReason ?? null,
        required: isFulfillmentRequired(
          row.fulfillment,
          row.fulfillment.replacementFulfillmentId != null
            ? replacementById.get(row.fulfillment.replacementFulfillmentId) ?? null
            : null,
        ),
        tripId: row.tripId ?? null,
        tripCode: row.tripCode ?? null,
        tripStatus: row.tripStatus ?? null,
        tripVersion: row.tripVersion ?? null,
        driverName: row.driverName ?? null,
        currentSubmission: submissions[0] ?? null,
        history: submissions.slice(1),
      });
    }
    return items;
  });
}

export async function getShipmentPodFileForDownload(args: {
  shipmentId: number;
  fileId: number;
}): Promise<{
  mimeType: string;
  originalFileName: string;
  buffer: Buffer;
}> {
  assertPositiveInteger(args.shipmentId, 'Lô hàng');
  assertPositiveInteger(args.fileId, 'Tệp e-POD');

  return db.transaction(async (tx) => {
    const [fileRow] = await tx.select({
      storageKey: s.tripPodFiles.storageKey,
      mimeType: s.tripPodFiles.mimeType,
      originalFileName: s.tripPodFiles.originalFileName,
    }).from(s.tripPodFiles)
      .innerJoin(s.tripPodSubmissions, eq(s.tripPodSubmissions.id, s.tripPodFiles.submissionId))
      .innerJoin(s.shipmentFulfillments, eq(s.shipmentFulfillments.id, s.tripPodSubmissions.fulfillmentId))
      .where(and(
        eq(s.tripPodFiles.id, args.fileId),
        eq(s.shipmentFulfillments.shipmentId, args.shipmentId),
      ))
      .limit(1);

    if (!fileRow) {
      throw new ApiError(404, 'Không tìm thấy tệp e-POD.');
    }

    const buffer = await storageService.read(fileRow.storageKey);
    if (!buffer) {
      throw new ApiError(404, 'Không tìm thấy tệp e-POD.');
    }

    return {
      mimeType: fileRow.mimeType,
      originalFileName: fileRow.originalFileName,
      buffer,
    };
  });
}

// ─── Driver progress-event + fulfillment-milestone shared helpers ─────────────
// Promoted from driver.service (LOC budget, 2026-09-01): used by BOTH the
// trip-level progress path (driver.service) and the fulfillment write path
// (driver-fulfillment.service). Keep this their shared home — do not re-inline.

export type DriverFulfillmentMilestoneType = typeof DRIVER_FULFILLMENT_PROGRESS_SEQUENCE[number];

export interface DriverProgressEvent {
  id: number;
  tripId: number;
  driverId: number;
  eventType: DriverProgressEventType;
  occurredAt: Date;
  note: string | null;
  recordedBy: number | null;
  createdAt: Date;
}

/**
 * Verify the trip belongs to `driverId` and return its row. Throws 404 if the
 * trip is missing, 403 if it belongs to a different driver. Used by both the
 * create and list paths so ownership is enforced consistently.
 */
export async function assertTripOwnedByDriver(tripId: number, driverId: number) {
  const [trip] = await db.select({ id: s.trips.id, driverId: s.trips.driverId, deletedAt: s.trips.deletedAt })
    .from(s.trips).where(eq(s.trips.id, tripId)).limit(1);
  if (!trip || trip.deletedAt) {
    throw new ApiError(404, 'Không tìm thấy chuyến đi');
  }
  if (trip.driverId !== driverId) {
    throw new ApiError(403, 'Bạn không được phân công chuyến đi này');
  }
  return trip;
}

export async function insertDriverProgressEventTx(
  tx: Tx,
  tripId: number,
  driverId: number,
  input: { eventType: DriverProgressEventType; occurredAt: string; note?: string },
  recordedBy: number,
): Promise<DriverProgressEvent> {
  await assertTripShipmentAccountingUnlocked(tx, tripId);
  const [row] = await tx.insert(s.driverProgressEvents).values({
    tripId,
    driverId,
    eventType: input.eventType,
    occurredAt: new Date(input.occurredAt),
    note: input.note ?? null,
    recordedBy,
  }).returning();
  return row as DriverProgressEvent;
}

export async function loadDriverProgressEventTx(tx: Tx, id: number): Promise<DriverProgressEvent> {
  const [row] = await tx.select().from(s.driverProgressEvents)
    .where(eq(s.driverProgressEvents.id, id)).limit(1);
  if (!row) throw new ApiError(404, 'Sự kiện tiến độ không tồn tại');
  return row as DriverProgressEvent;
}

export function isDriverFulfillmentMilestone(
  eventType: DriverProgressEventType,
): eventType is DriverFulfillmentMilestoneType {
  return DRIVER_FULFILLMENT_PROGRESS_SEQUENCE.includes(eventType as DriverFulfillmentMilestoneType);
}

export function nextDriverFulfillmentMilestone(
  recorded: readonly DriverProgressEventType[],
): DriverFulfillmentMilestoneType | null {
  for (const eventType of DRIVER_FULFILLMENT_PROGRESS_SEQUENCE) {
    if (!recorded.includes(eventType)) {
      return eventType;
    }
  }
  return null;
}

export function buildDriverFulfillmentSequenceError(
  recorded: readonly DriverProgressEventType[],
  attempted: DriverFulfillmentMilestoneType,
): string {
  const next = nextDriverFulfillmentMilestone(recorded);
  if (!next) {
    return 'Đã ghi nhận đủ 3 mốc thực hiện cho tác vụ này.';
  }
  if (recorded.includes(attempted)) {
    return `Mốc ${DRIVER_PROGRESS_EVENT_LABELS[attempted]} đã được ghi nhận. Mốc tiếp theo phải là ${DRIVER_PROGRESS_EVENT_LABELS[next]}.`;
  }
  return `Không thể ghi nhận ${DRIVER_PROGRESS_EVENT_LABELS[attempted]}. Mốc tiếp theo phải là ${DRIVER_PROGRESS_EVENT_LABELS[next]}.`;
}

export {
  fileTypeLabel as tripPodFileTypeLabel,
  projectSiteSnapshot,
  listOrderedMilestoneTypesTx,
};
