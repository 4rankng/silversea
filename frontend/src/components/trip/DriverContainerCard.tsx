import { useRef, useState } from 'react';
import { Camera, Loader2, Save, Package, AlertCircle, Pencil, X, Check } from 'lucide-react';
import { api, fileCommandFingerprint } from '../../lib/api';
import { formatWeight } from '../../lib/format';
import { compressImageFile } from '../../lib/imageCompression';
import { useToast } from '../shared/Toast';
import { actionErrorMessage, toastActionError } from '../../lib/api/action-error';
import { ContainerScanner, dataUrlToFile } from '../shared/ContainerScanner';
import { PhotoViewer } from '../PhotoViewer';
import { AuthedPhotoImg, renderThumb } from './DriverTripPhotos';
import { useAuthedPhotoUrls } from '../../lib/api/photo';
import { normalizeContainerNumber } from '@tingting/shared';
import { checkContainerNumber } from './container-instance-helpers';
import { Modal, TextField } from '../../design-system';
import { CopyCodeButton } from './CopyCodeButton';
import './DriverContainerCard.css';

/** Driver container/seal/evidence editor. OCR fills a draft; only explicit
 * Save writes identifiers. Container, seal and delivery-note images share
 * the same attachment area and authenticated viewer. */

interface ExistingContainer {
  id: number;
  /** Optimistic-lock token for PATCH — the backend requires If-Unmodified-Since. */
  updatedAt: string;
  containerNumber: string | null;
  sealNumber: string | null;
  containerTypeId: number | null;
  containerTypeName: string | null;
  containerTypeCode: string | null;
  cargoWeightKg: string | null;
}

interface OcrResponse {
  ok: boolean;
  containerNumbers?: string[];
  sealNumber?: string | null;
  photoUrl?: string;
  error?: string | null;
}

interface Props {
  tripId: number;
  /** Completed trips reject container edits and photo deletion in the API. */
  readOnly?: boolean;
  /** Existing containers for this trip (read-only display; refreshed by parent). */
  containers: ExistingContainer[];
  /** Storage key of the latest container photo — shown as a thumbnail once saved.
   *  SIL-1382: optional — the Kẹp partner card omits photo keys (capture
   *  zones stay on each leg's own screen). */
  contPhotoKey?: string | null;
  /** Storage key of the latest seal photo — shown as a thumbnail once saved. */
  sealPhotoKey?: string | null;
  /** Every biên bản giao hàng photo (trip_photos DELIVERY_NOTE), newest
   *  first. Each upload is its own row in storage — the card renders ALL of
   *  them, because collapsing to the latest silently hid the driver's earlier
   *  uploads (P1 data loss). Optional on the SIL-1382 partner card. */
  deliveryNotePhotoKeys?: string[];
  /** Shipment trade direction. IMPORT (trả hàng) scans are cross-checked
   *  against the declared container number (spec A6, advisory only). */
  tradeDirection: string | null;
  /** SIL-636 — ghép-chuyến pair tag ([KẸP]/[KẾT HỢP]) rendered beside the
   *  container number in the saved hero. Static text, never a button. */
  pairTagLabel?: string | null;
  /** SIL-936 (KB §7.2.5 K7.31 / Ch.4 §4.2.5) — screen-absolute container
   *  ordinals. The Kẹp pair renders TWO cards on one screen (own + partner);
   *  the partner card passes the own card's count so the rows and their edit
   *  actions read 1 / 2 across the SCREEN instead of every card restarting at
   *  1 and both actions sharing the accessible name 'Sửa số cont'. */
  contNumberBase?: number;
  /** Containers rendered on the whole screen (own card + partner card). The
   *  per-container labels are numbered whenever the screen shows more than
   *  one; a lone container keeps the plain 'Số cont' / 'Sửa số cont' names.
   *  Defaults to this card's own count (the unpaired single-card case). */
  contNumberTotal?: number;
  /** All three evidence photo categories (container, seal, biên bản) hold a
   *  photo — the strip's 3/3 is complete. Further uploads never inflate the
   *  progress and the card must say so (QA-R13: at 3 the user is guided,
   *  never silently left uploading). */
  photoLimitReached?: boolean;
  onSaved: () => void;
}

// AuthedPhotoImg + renderThumb/BentoThumb primitives live in ./DriverTripPhotos
// (structure-guard split shared across the driver photo surfaces).
export function DriverContainerCard({ tripId, readOnly = false, containers: sourceContainers, contPhotoKey, sealPhotoKey, deliveryNotePhotoKeys = [], tradeDirection, pairTagLabel, contNumberBase = 0, contNumberTotal, photoLimitReached = false, onSaved }: Props) {
  const { toast } = useToast();
  const [draft, setDraft] = useState({ containerNumber: '', sealNumber: '', containerTypeId: '' });
  const [lastPhotos, setLastPhotos] = useState<{ cont: string | null; seal: string | null }>({ cont: null, seal: null });
  const [uploading, setUploading] = useState<{ cont: boolean; seal: boolean }>({ cont: false, seal: false });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [containerError, setContainerError] = useState<string | null>(null);
  const containerFieldRef = useRef<HTMLDivElement>(null);
  const [scannerType, setScannerType] = useState<'CONTAINER' | 'SEAL' | 'DELIVERY_NOTE' | null>(null);
  // One photo menu per zone; refs keep the gallery input reachable after close.
  const [sheetType, setSheetType] = useState<'CONTAINER' | 'SEAL' | 'DELIVERY_NOTE' | null>(null);
  const fileInputs = useRef<Record<'CONTAINER' | 'SEAL' | 'DELIVERY_NOTE', HTMLInputElement | null>>({ CONTAINER: null, SEAL: null, DELIVERY_NOTE: null });
  const [editing, setEditing] = useState(false);
  const [editingContainerId, setEditingContainerId] = useState<number | null>(null);
  const [removingPhoto, setRemovingPhoto] = useState<'CONTAINER' | 'SEAL' | null>(null);
  // Biên bản giao hàng upload/delete — independent of the form lifecycle
  // (always reachable, saved row or not), same as before the unification.
  const [uploadingNote, setUploadingNote] = useState(false);
  const [removingNote, setRemovingNote] = useState<string | null>(null);
  // Full-image viewer over the populated slots (same PhotoViewer the e-POD
  // flow uses): the opener tile is remembered so closing returns focus to it.
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const viewerOpenerRef = useRef<HTMLButtonElement | null>(null);
  // Spec A6 (hàng nhập / trả hàng): the OCR'd number is compared against the
  // declared number at SCAN time — after Lưu the declared value is overwritten,
  // so a post-save comparison is meaningless. Advisory only (non-blocking).
  const [scanCheck, setScanCheck] = useState<{ scanned: string; declared: string } | null>(null);

  const containers = sourceContainers ?? [];
  const hasSaved = containers.length > 0;
  const showForm = !readOnly && (!hasSaved || editing);
  const editingExisting = hasSaved && editing;

  const enterEdit = (c?: ExistingContainer) => {
    if (!hasSaved || readOnly) return;
    const target = c ?? containers[0];
    setEditingContainerId(target.id);
    setDraft({
      // Saved rows can carry a null container number (seal-only / LCL saves) —
      // seeding the draft with null would crash the render-time ISO-6346
      // check (`.trim()` on null) the moment Sửa opens the form.
      containerNumber: target.containerNumber ?? '',
      sealNumber: target.sealNumber ?? '',
      containerTypeId: target.containerTypeId ? String(target.containerTypeId) : '',
    });
    // Seed the photo strip with the currently-saved photos so the driver can see
    // what was on file before they decide to re-capture. Re-capture overwrites
    // these in-place, and the parent refetch updates contPhotoKey/sealPhotoKey.
    setLastPhotos({ cont: contPhotoKey ?? null, seal: sealPhotoKey ?? null });
    setError(null);
    setContainerError(null);
    setScanCheck(null);
    setEditing(true);
  };

  const cancelEdit = () => {
    setEditing(false);
    setEditingContainerId(null);
    setError(null);
  };

  const targetContainer = editingContainerId != null
    ? containers.find((c) => c.id === editingContainerId) ?? containers[0]
    : containers[0];

  const onPick = async (rawFile: File | undefined, _type: 'CONTAINER' | 'SEAL', capturedAt?: Date) => {
    if (!rawFile) return;
    const key = _type === 'CONTAINER' ? 'cont' : 'seal';
    setUploading(prev => ({ ...prev, [key]: true }));
    setError(null);
    if (_type === 'CONTAINER') setScanCheck(null);
    // The IMPORT cross-check below already speaks (match or mismatch toast);
    // suppress the generic "recognized" toast in that case to avoid a double.
    let crossCheckToasted = false;
    try {
      // Only a live shutter supplies capture time; gallery selection does not.
      const file = await compressImageFile(rawFile, { timestamp: capturedAt });
      const formData = new FormData();
      formData.append('file', file);
      // The backend now uses type-specific extraction: CONTAINER photos only
      // extract container numbers, SEAL photos only extract seal numbers.
      formData.append('type', _type);
      formData.append('trip_id', String(tripId));
      const retryFingerprint = [
        'driver-container-card',
        fileCommandFingerprint(file),
        _type,
        tripId,
      ].join(':');
      const result = await api.upload('/ocr', formData, { retryFingerprint }) as OcrResponse;
      // The photo persists inside the OCR call (saveTripPhoto); refetch the
      // parent so the read-only bento reflects it immediately — same contract
      // as removePhoto (card 051026230636).
      onSaved();

      if (_type === 'CONTAINER') {
        const cn = result.containerNumbers?.[0];
        if (cn) {
          setDraft(prev => ({ ...prev, containerNumber: cn.toUpperCase() }));
          // Spec A6 IMPORT (trả hàng): cross-check the scanned number against
          // the declared one and warn on mismatch — guards against picking the
          // wrong container. Advisory only; the driver still reviews + Lưu.
          const declared = targetContainer?.containerNumber;
          if (tradeDirection === 'IMPORT' && declared) {
            crossCheckToasted = true;
            const scannedNorm = normalizeContainerNumber(cn);
            const declaredNorm = normalizeContainerNumber(declared);
            if (scannedNorm !== declaredNorm) {
              setScanCheck({ scanned: cn.toUpperCase(), declared });
              toast({ kind: 'warning', message: 'Số cont quét được khác số khai báo — kiểm tra lại trước khi lưu.' });
            } else {
              toast({ kind: 'success', message: 'Số cont quét được khớp số khai báo.' });
            }
          }
        }
      } else {
        if (result.sealNumber) {
          setDraft(prev => ({ ...prev, sealNumber: result.sealNumber!.toUpperCase() }));
        }
      }

      if (result.photoUrl) {
        setLastPhotos(prev => ({ ...prev, [key]: result.photoUrl! }));
      }

      if (result.error) {
        setError(result.error);
      } else if ((result.containerNumbers?.length ?? 0) > 0 || result.sealNumber) {
        if (!crossCheckToasted) {
          toast({ kind: 'info', message: 'Đã nhận diện số — xem lại rồi bấm Lưu.' });
        }
      } else {
        setError(_type === 'SEAL'
          ? 'Không thấy số seal trên ảnh. Hãy nhập tay hoặc chụp lại.'
          : 'Không thấy số cont trên ảnh. Hãy nhập tay hoặc chụp lại.');
      }
    } catch (e) {
      // SIL-1035 — a raw fetch TypeError surfaces as the offline sentence,
      // never engine English; server/OCR refusals stay verbatim.
      const message = actionErrorMessage('nhận diện ảnh cont/seal', e, 'Lỗi nhận diện ảnh.');
      if (message !== null) setError(message);
    } finally {
      setUploading(prev => ({ ...prev, [key]: false }));
    }
  };

  // Remove a single photo type (cont or seal) immediately — consistent with
  // capture being immediate (each capture already persists via OCR). Clears the
  // thumbnail from the strip and refetches via onSaved so the read-only view
  // stays correct even if the driver later cancels.
  const removePhoto = async (type: 'CONTAINER' | 'SEAL') => {
    const key = type === 'CONTAINER' ? 'cont' : 'seal';
    setRemovingPhoto(type);
    setError(null);
    try {
      await api.delete(`/driver/me/trips/${tripId}/photos/${type.toLowerCase()}`);
      setLastPhotos(prev => ({ ...prev, [key]: null }));
      toast({ kind: 'success', message: type === 'CONTAINER' ? 'Đã xóa ảnh cont.' : 'Đã xóa ảnh seal.' });
      onSaved();
    } catch (e) {
      toastActionError(toast, 'xóa ảnh cont hoặc seal', e, 'Không xóa được ảnh.');
    } finally {
      setRemovingPhoto(null);
    }
  };

  // Biên bản giao hàng photo — no OCR path (the /ocr route is CONTAINER/SEAL
  // specific), stored as trip_photos type DELIVERY_NOTE through POST /upload.
  const onPickNote = async (rawFile: File | undefined, capturedAt?: Date) => {
    if (!rawFile) return;
    setUploadingNote(true);
    try {
      const file = await compressImageFile(rawFile, { timestamp: capturedAt });
      const formData = new FormData();
      formData.append('file', file);
      formData.append('trip_id', String(tripId));
      formData.append('type', 'DELIVERY_NOTE');
      const retryFingerprint = [
        'driver-delivery-note-photo',
        fileCommandFingerprint(file),
        tripId,
      ].join(':');
      await api.upload('/upload', formData, { retryFingerprint });
      toast({ kind: 'success', message: 'Đã lưu ảnh biên bản giao hàng.' });
      onSaved();
    } catch (e) {
      toastActionError(toast, 'tải ảnh biên bản', e, 'Không tải được ảnh biên bản.');
    } finally {
      setUploadingNote(false);
    }
  };

  // Targeted per-photo delete (exact storage key) — unlike the delete-all-of-
  // type driver route, it can never sweep unrelated rows (incidental-cost
  // receipts still ride OTHER).
  // Targeted per-photo delete (exact storage key) — unlike the delete-all-of-
  // type driver route, it can never sweep unrelated rows (incidental-cost
  // receipts still ride OTHER). With several biên bản photos on file each
  // tile deletes only its own row.
  const removeDeliveryNote = async (storageKey: string) => {
    setRemovingNote(storageKey);
    try {
      await api.post(`/upload/trips/${tripId}/photos/delivery_note/delete`, { storage_key: storageKey }, {
        idempotencyKey: `driver-delivery-note-delete:${tripId}:${storageKey}`,
      });
      toast({ kind: 'success', message: 'Đã xóa ảnh biên bản.' });
      onSaved();
    } catch (e) {
      toastActionError(toast, 'xóa ảnh biên bản', e, 'Không xóa được ảnh biên bản.');
    } finally {
      setRemovingNote(null);
    }
  };

  const noteInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    void onPickNote(file);
    e.target.value = '';
  };

  // Fresh captures land in lastPhotos before the parent refetch delivers new
  // props (card 051026230636 — uploads from the saved bento); tiles and the
  // viewer share these effective keys so openViewer resolves the right index.
  const effectiveContKey = lastPhotos.cont ?? contPhotoKey;
  const effectiveSealKey = lastPhotos.seal ?? sealPhotoKey;

  // Populated slots only — gallery order follows the tile strip (cont, seal,
  // then every biên bản). Empty slots never imply an openable image.
  const viewerKeys = [effectiveContKey, effectiveSealKey, ...deliveryNotePhotoKeys].filter((key): key is string => key != null);
  const viewerUrls = useAuthedPhotoUrls(viewerKeys);

  const openViewer = (photoKey: string, opener: HTMLButtonElement) => {
    const index = viewerKeys.indexOf(photoKey);
    if (index < 0) return;
    viewerOpenerRef.current = opener;
    setViewerIndex(index);
  };

  /** One photo slot: a plain-tile button when populated (opens the viewer),
   *  the clickable placeholder button when empty (opens capture sheet),
   *  or static placeholder when readOnly. */
  const attachmentTile = (
    photoKey: string | null,
    label: string,
    sheetTarget?: 'CONTAINER' | 'SEAL',
  ) => {
    if (photoKey) {
      return (
        <button
          type="button"
          className="dcc-bento__tile-btn"
          aria-label={`Xem ảnh ${label.toLowerCase()}`}
          onClick={(e) => openViewer(photoKey, e.currentTarget)}
        >
          {renderThumb(photoKey, label)}
        </button>
      );
    }

    if (!readOnly && sheetTarget) {
      const isUploading = sheetTarget === 'CONTAINER' ? uploading.cont : uploading.seal;
      return (
        <button
          type="button"
          className="dcc-bento__tile-btn dcc-bento__tile-btn--empty"
          aria-label={`Thêm ảnh ${label.toLowerCase()}`}
          disabled={isUploading}
          onClick={() => setSheetType(sheetTarget)}
        >
          {renderThumb(photoKey, label, isUploading)}
        </button>
      );
    }

    return renderThumb(photoKey, label);
  };

  const handleSave = async () => {
    if (readOnly || saving || uploading.cont || uploading.seal || uploadingNote) return;
    setError(null);
    const invalid = draft.containerNumber.trim()
      ? checkContainerNumber(draft.containerNumber).warning : 'Cần nhập số container.';
    setContainerError(invalid);
    if (invalid) {
      containerFieldRef.current?.querySelector('input')?.focus();
      return;
    }
    setScanCheck(null);
    setSaving(true);
    try {
      // Both branches persist the same payload — only the verb + outcome differ.
      const payload = {
        containerNumber: normalizeContainerNumber(draft.containerNumber),
        sealNumber: draft.sealNumber.trim() || null,
        containerTypeId: draft.containerTypeId ? Number(draft.containerTypeId) : null,
      };
      if (editingExisting && targetContainer) {
        // PATCH the existing row — preserves id, audit history, and updates
        // updatedAt. Photos are re-persisted by the OCR pipeline (saveTripPhoto)
        // so the latest photo becomes the canonical one on the next refetch.
        // Pass If-Unmodified-Since explicitly from the loaded row: the blind
        // client-side remember-map is not seeded for this nested path, so a
        // first-save-after-load (the scan → Lưu happy path) failed with
        // "Cần tải lại phiên bản số cont mới nhất" until reload.
        const id = targetContainer.id;
        await api.patch(`/driver/me/trips/${tripId}/containers/${id}`, payload, {
          expectedUpdatedAt: targetContainer.updatedAt,
        });
        toast({ kind: 'success', message: 'Đã cập nhật số cont.' });
        setEditing(false);
        setEditingContainerId(null);
      } else {
        // First-time save — creates the row. Numbers are never auto-committed
        // (locked design decision #1): the OCR result only pre-fills the form;
        // nothing reaches the DB until the driver taps Lưu.
        await api.post(`/driver/me/trips/${tripId}/containers`, payload);
        // Intentionally RETAIN draft + lastPhotos after a successful save:
        // clearing was discarding the cont number, seal number and both photos
        // the instant the save went through, so the driver couldn't review what
        // was captured. The saved row still appears in the read-only list via
        // onSaved() below.
        toast({ kind: 'success', message: 'Đã lưu số cont.' });
      }
      onSaved();
    } catch (e) {
      // SIL-1035 — same offline mapping as the capture path.
      const message = actionErrorMessage('lưu số cont', e, 'Lỗi lưu số cont.');
      if (message !== null) setError(message);
    } finally {
      setSaving(false);
    }
  };

  const check = checkContainerNumber(draft.containerNumber);
  const busy = saving || uploading.cont || uploading.seal || uploadingNote;

  return (
    <section className="dcc-section">
      <div className="dcc-section__head">
        <Package size={15} style={{ color: 'var(--ink-3)' }} />
        <span className="dcc-section__title">Số cont & seal</span>
      </div>
      <div className="dcc-section__body">
        {/* Bento read-only view — shown when a container has been saved and the
            driver is NOT currently editing it. Dispatch-style metric strip: a
            full-width featured hero (cont # + type + Sửa) over a hairline-split
            1×2 row — Seal on the left, both photos as fixed square thumbnails
            inside a single "Hình ảnh" cell on the right. A centered 3×20 status
            strip on the hero carries the brand accent (never a full-height bar),
            and thumbnails are pinned to fixed square dimensions so the grid can
            never stretch them. */}
        {((hasSaved && !editing) || readOnly) && (
          <div className="dcc-bento">
            {containers.map((c, idx) => {
              // SIL-936 — the ordinal is SCREEN-absolute (base + idx): the
              // pair's partner card continues the own card's count, so the two
              // 'Số cont & seal' cards and their edit actions are separately
              // identifiable ('Số cont 1'/'Sửa số cont 1' vs 'Số cont 2'/
              // 'Sửa số cont 2') instead of both reading unnumbered.
              // SIL-1382 (DRI-03) — the matrix's number is a VISIBLE label,
              // not aria-only: on the paired screen the two 'Sửa' buttons must
              // read 'Sửa số cont 1' / 'Sửa số cont 2' for sighted users too
              // (QA-R13: "2 nút Sửa không phân biệt được — cần nhãn số theo ma
              // trận"). A lone container keeps the plain 'Sửa'.
              const contNo = contNumberBase + idx + 1;
              const numbered = (contNumberTotal ?? containers.length) > 1;
              const contLabel = numbered ? `Số cont ${contNo}` : 'Số cont';
              const sealLabel = numbered ? `Seal ${contNo}` : 'Seal';
              const editAria = numbered ? `Sửa số cont ${contNo}` : 'Sửa số cont';
              const editVisible = numbered ? `Sửa số cont ${contNo}` : 'Sửa';
              const contCopyLabel = numbered ? `Số container ${contNo}` : 'Số container';
              const sealCopyLabel = numbered ? `Số seal ${contNo}` : 'Số seal';
              return (
                <div key={c.id ?? idx} className="dcc-bento__item" data-testid={`driver-container-item-${idx}`} data-cont-index={idx}>
                  <div className="dcc-bento__hero">
                    <div className="dcc-bento__hero-content">
                      <div className="dcc-bento__eyebrow">{contLabel}</div>
                      {/* Card _28 item 9: cont + seal codes are copyable (bento view). */}
                      <div className="dcc-bento__plate-row">
                        <div className="dcc-bento__plate">{c.containerNumber || 'Chưa có số container'}</div>
                        {c.containerNumber && <CopyCodeButton value={c.containerNumber} label={contCopyLabel} />}
                        {/* SIL-636 — pair tag sits beside the container number
                            (PRD §4: the label rides the correct container).
                            Static pill — non-interactive, so the SIL-583
                            ≥44px tap-target law is untouched. */}
                        {pairTagLabel && (
                          <span className="dcc-bento__pair-tag" data-testid="driver-pair-tag">{pairTagLabel}</span>
                        )}
                      </div>
                      {c.containerTypeName && (
                        <div className="dcc-bento__hero-meta">
                          {c.containerTypeName}
                          {/* SIL-733 (standard CUS-08) + CTO 02/12 (SIL-1523) —
                              container cargo formatted in tấn (e.g. "12 tấn");
                              the card renders FCL trips only (SIL-918). */}
                          {c.cargoWeightKg ? <> · {formatWeight(c.cargoWeightKg, 'FCL')}</> : null}
                        </div>
                      )}
                    </div>
                    {!readOnly && (
                      <button
                        type="button"
                        className="dcc-bento__edit-btn"
                        onClick={() => enterEdit(c)}
                        aria-label={editAria}
                      >
                        <Pencil size={13} /> {editVisible}
                      </button>
                    )}
                  </div>

                  <div className="dcc-bento__seal">
                    <div className="dcc-bento__eyebrow">{sealLabel}</div>
                    <div className="dcc-bento__seal-value-row">
                      <div className="dcc-bento__seal-value">
                        {c.sealNumber || <span className="dcc-bento__dash">—</span>}
                      </div>
                      {c.sealNumber && <CopyCodeButton value={c.sealNumber} label={sealCopyLabel} />}
                    </div>
                  </div>
                </div>
              );
            })}

            <div className="dcc-bento__photos">
              <div className="dcc-bento__eyebrow">Hình ảnh</div>
              <div className="dcc-bento__thumbs">
                {attachmentTile(effectiveContKey ?? null, 'Cont', 'CONTAINER')}
                {attachmentTile(effectiveSealKey ?? null, 'Seal', 'SEAL')}
                {/* Every biên bản photo is its own slot with its own delete —
                    the photo block is the single display + management surface
                    for all 3 types, and an upload never replaces its
                    predecessors. Labels gain an index only when there is more
                    than one, so the single-photo names stay stable. */}
                {deliveryNotePhotoKeys.map((noteKey, index) => {
                  const suffix = deliveryNotePhotoKeys.length > 1 ? ` ${index + 1}` : '';
                  return (
                    <div className="dcc-bento__slot" key={noteKey}>
                      <button
                        type="button"
                        className="dcc-bento__tile-btn"
                        aria-label={`Xem ảnh biên bản${suffix}`}
                        onClick={(e) => openViewer(noteKey, e.currentTarget)}
                      >
                        {renderThumb(noteKey, 'Biên bản')}
                      </button>
                      {!readOnly && (
                        <button
                          type="button"
                          className="dcc-photo-remove"
                          onClick={() => void removeDeliveryNote(noteKey)}
                          disabled={removingNote !== null || uploadingNote}
                          aria-label={`Xóa ảnh biên bản${suffix}`}
                        >
                          {removingNote === noteKey ? <Loader2 size={12} className="spin" /> : <X size={12} />}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              {/* Card SIL-665: Cont and Seal upload directly from their placeholder
                  frames; only biên bản (which supports multiple uploads without a
                  fixed empty slot) retains its standalone Thêm ảnh button. */}
              {!readOnly && (
                <button
                  type="button"
                  className="dcc-capture-btn dcc-capture-btn--primary dcc-capture-btn--note"
                  disabled={uploadingNote}
                  onClick={() => setSheetType('DELIVERY_NOTE')}
                >
                  {uploadingNote ? <Loader2 size={20} className="spin" /> : <Camera size={20} />}
                  <span>Thêm ảnh biên bản</span>
                </button>
              )}
              {/* At 3/3 the user is guided, never silently left uploading
                  (QA-R13): extra uploads (e.g. a multi-page biên bản) still
                  work but never inflate the progress, and the card says so. */}
              {photoLimitReached && (
                <p className="dcc-photo-limit" role="status">
                  Đã đủ 3/3 ảnh chứng cứ — ảnh thêm không tính vào tiến trình; xóa ảnh cũ nếu muốn thay.
                </p>
              )}
            </div>
          </div>
        )}

        {/* Entry form — shown for the very first save, and re-shown when the
            driver taps Sửa. PATCH (edit) vs POST (create) is decided inside
            handleSave based on the editingExisting flag. */}
        {showForm && (
          <>
            {editingExisting && containers.length > 1 && (
              <div className="dcc-editing-target" data-testid="dcc-editing-target">
                Đang sửa: <strong>{targetContainer.containerNumber || `Container ${containers.findIndex(c => c.id === targetContainer.id) + 1}`}</strong>
              </div>
            )}
            {error && (
              <div className="dcc-error" role="alert">
                <AlertCircle size={15} /> {error}
              </div>
            )}

            {scanCheck && (
              <div className="dcc-scancheck" role="alert" data-testid="container-scan-mismatch">
                <AlertCircle size={15} />
                <span>
                  Số cont quét được <strong>{scanCheck.scanned}</strong> khác số khai báo{' '}
                  <strong>{scanCheck.declared}</strong>. Kiểm tra lại cont đang chụp trước khi lưu.
                </span>
              </div>
            )}

            {/* Card 20260926_28 item 11: ONE 'Thêm ảnh' button per capture
                zone opens a bottom action sheet (camera via the fullscreen
                scanner overlay / gallery via the hidden file input) — the
                Chụp-picker + Mở-camera pair is merged into one entry. */}
            <div className="dcc-capture">
              <div className="dcc-capture-group">
                <button
                  type="button"
                  className="dcc-capture-btn dcc-capture-btn--primary"
                  disabled={uploading.cont}
                  onClick={() => setSheetType('CONTAINER')}
                >
                  {uploading.cont ? <Loader2 size={20} className="spin" /> : <Camera size={20} />}
                  <span>Thêm ảnh cont</span>
                </button>
              </div>
              <div className="dcc-capture-group">
                <button
                  type="button"
                  className="dcc-capture-btn dcc-capture-btn--primary"
                  disabled={uploading.seal}
                  onClick={() => setSheetType('SEAL')}
                >
                  {uploading.seal ? <Loader2 size={20} className="spin" /> : <Camera size={20} />}
                  <span>Thêm ảnh seal</span>
                </button>
              </div>
              <div className="dcc-capture-group">
                <button
                  type="button"
                  className="dcc-capture-btn dcc-capture-btn--primary"
                  disabled={uploadingNote}
                  onClick={() => setSheetType('DELIVERY_NOTE')}
                >
                  {uploadingNote ? <Loader2 size={20} className="spin" /> : <Camera size={20} />}
                  <span>Thêm ảnh biên bản</span>
                </button>
              </div>
            </div>

            {/* Show the most recently uploaded photo for each capture zone so the
                driver can verify both the cont photo and the seal photo side-by-side
                before pressing Save. In edit mode this is seeded with the
                currently-saved photos so the driver can see what was on file
                before deciding to re-capture. */}
            {(lastPhotos.cont || lastPhotos.seal || deliveryNotePhotoKeys.length > 0) && (
              <div className="dcc-photos">
                {lastPhotos.cont && (
                  <figure className="dcc-photo-fig">
                    <button
                      type="button"
                      className="dcc-photo-remove"
                      onClick={() => void removePhoto('CONTAINER')}
                      disabled={removingPhoto !== null}
                      aria-label="Xóa ảnh cont"
                    >
                      {removingPhoto === 'CONTAINER' ? <Loader2 size={12} className="spin" /> : <X size={12} />}
                    </button>
                    <AuthedPhotoImg photoKey={lastPhotos.cont} className="dcc-photo" alt="Ảnh cont" />
                    <figcaption>Ảnh cont</figcaption>
                  </figure>
                )}
                {lastPhotos.seal && (
                  <figure className="dcc-photo-fig">
                    <button
                      type="button"
                      className="dcc-photo-remove"
                      onClick={() => void removePhoto('SEAL')}
                      disabled={removingPhoto !== null}
                      aria-label="Xóa ảnh seal"
                    >
                      {removingPhoto === 'SEAL' ? <Loader2 size={12} className="spin" /> : <X size={12} />}
                    </button>
                    <AuthedPhotoImg photoKey={lastPhotos.seal} className="dcc-photo" alt="Ảnh seal" />
                    <figcaption>Ảnh seal</figcaption>
                  </figure>
                )}
                {/* Biên bản previews in the same strip — one per photo on file,
                    keeping the empty-state capture flow verifiable before the
                    first container save, and never hiding earlier uploads. */}
                {deliveryNotePhotoKeys.map((noteKey, index) => {
                  const suffix = deliveryNotePhotoKeys.length > 1 ? ` ${index + 1}` : '';
                  return (
                    <figure className="dcc-photo-fig" key={noteKey}>
                      <button
                        type="button"
                        className="dcc-photo-remove"
                        onClick={() => void removeDeliveryNote(noteKey)}
                        disabled={removingNote !== null || uploadingNote}
                        aria-label={`Xóa ảnh biên bản${suffix}`}
                      >
                        {removingNote === noteKey ? <Loader2 size={12} className="spin" /> : <X size={12} />}
                      </button>
                      <AuthedPhotoImg photoKey={noteKey} className="dcc-photo" alt="Ảnh biên bản giao hàng" />
                      <figcaption>Ảnh biên bản</figcaption>
                    </figure>
                  );
                })}
              </div>
            )}

            <div className="dcc-fields">
              <div ref={containerFieldRef}>
                <TextField
                  label="Số container"
                  required
                  placeholder="Ví dụ: TCKU1234567"
                  value={draft.containerNumber}
                  error={check.warning ?? containerError ?? undefined}
                  onChange={e => {
                    setDraft(prev => ({ ...prev, containerNumber: e.target.value.toUpperCase() }));
                    setContainerError(null);
                    setError(null);
                  }}
                />
                {check.suggestion && (
                  <div className="dcc-warn">
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      style={{ padding: '0 10px', fontSize: 'var(--text-control-size)' }}
                      onClick={() => {
                        setDraft(prev => ({ ...prev, containerNumber: check.suggestion! }));
                        setContainerError(null);
                      }}
                    >
                      Đổi thành {check.suggestion}
                    </button>
                  </div>
                )}
              </div>

              <TextField
                label="Số seal"
                placeholder="Ví dụ: AB123456"
                value={draft.sealNumber}
                onChange={e => setDraft(prev => ({ ...prev, sealNumber: e.target.value.toUpperCase() }))}
              />
            </div>

            <div className="dcc-actions">
              {editingExisting && (
                <button
                  type="button"
                  className="btn btn--secondary dcc-cancel"
                  onClick={cancelEdit}
                  disabled={busy}
                >
                  <X size={16} />
                  Hủy
                </button>
              )}
              <button
                type="button"
                className="btn btn--primary dcc-save"
                onClick={handleSave}
                disabled={busy}
              >
                {saving
                  ? <Loader2 size={16} className="spin" />
                  : editingExisting
                    ? <Check size={16} />
                    : <Save size={16} />}
                {saving
                  ? 'Đang lưu…'
                  : editingExisting
                    ? 'Lưu thay đổi'
                    : 'Lưu số cont'}
              </button>
            </div>

            <p className="dcc-help">
              {editingExisting
                ? 'Thay đổi số cont, seal hoặc chụp lại ảnh — bấm Lưu thay đổi khi xong.'
                : 'Chụp/tải ảnh vỏ cont hoặc seal — app tự nhận diện số. Hãy kiểm tra lại rồi bấm Lưu.'}
            </p>
          </>
        )}

        {/* Scanner overlay mounts once for both states — cont/seal (form) and
            biên bản (form or saved bento) all funnel through it. */}
        {scannerType && (
          <ContainerScanner
            onCapture={(dataUrl, capturedAt) => {
              if (scannerType === 'DELIVERY_NOTE') {
                void onPickNote(dataUrlToFile(dataUrl, 'delivery-note.jpg'), capturedAt);
              } else {
                void onPick(dataUrlToFile(dataUrl), scannerType, capturedAt);
              }
              setScannerType(null);
            }}
            onClose={() => setScannerType(null)}
          />
        )}

        {/* Full-image viewer (e-POD pattern): fit-to-image start, zoom/pan,
            gallery across the populated slots. The fixed overlay never
            scrolls the page behind it; closing restores focus to the opener
            tile so keyboard/AT users land exactly where they left. */}
        {viewerIndex != null && viewerUrls[viewerIndex] && (
          <PhotoViewer
            urls={viewerUrls}
            initialIndex={viewerIndex}
            onClose={() => {
              setViewerIndex(null);
              viewerOpenerRef.current?.focus();
            }}
          />
        )}
      </div>

      {/* Gallery inputs (card _28: reachable from the action sheet). Cont/Seal
          live here, outside the edit form, so the sheet's gallery path works
          in the saved bento too (card 051026230636). */}
      <input
        ref={(el) => { fileInputs.current.CONTAINER = el; }}
        type="file"
        accept="image/*"
        hidden
        aria-label="Chọn ảnh cont"
        disabled={uploading.cont}
        onChange={e => {
          const file = e.target.files?.[0];
          void onPick(file, 'CONTAINER');
          e.target.value = '';
        }}
      />
      <input
        ref={(el) => { fileInputs.current.SEAL = el; }}
        type="file"
        accept="image/*"
        hidden
        aria-label="Chọn ảnh seal"
        disabled={uploading.seal}
        onChange={e => {
          const file = e.target.files?.[0];
          void onPick(file, 'SEAL');
          e.target.value = '';
        }}
      />
      {/* Biên bản gallery input (card _28: reachable from the action sheet). */}
      <input
        ref={(el) => { fileInputs.current.DELIVERY_NOTE = el; }}
        type="file"
        accept="image/*"
        hidden
        aria-label="Chọn ảnh biên bản"
        disabled={uploadingNote}
        onChange={noteInputChange}
      />

      {/* Shared photo menu: scanner capture or the existing gallery input. */}
      {sheetType && (
        <Modal
          isOpen
          title={`Thêm ảnh ${sheetType === 'CONTAINER' ? 'cont' : sheetType === 'SEAL' ? 'seal' : 'biên bản'}`}
          onClose={() => setSheetType(null)}
          maxWidth={480}
        >
          <div className="dcc-sheet__actions">
            <button
              type="button"
              className="dcc-sheet__action"
              onClick={() => {
                const zone = sheetType;
                setSheetType(null);
                setScannerType(zone);
              }}
            >
              <Camera size={18} aria-hidden="true" /> Chụp ảnh
            </button>
            <button
              type="button"
              className="dcc-sheet__action"
              onClick={() => {
                const input = fileInputs.current[sheetType];
                setSheetType(null);
                input?.click();
              }}
            >
              <Camera size={18} aria-hidden="true" /> Chọn từ thư viện
            </button>
            <button type="button" className="dcc-sheet__action dcc-sheet__action--cancel" onClick={() => setSheetType(null)}>Hủy</button>
          </div>
        </Modal>
      )}
    </section>
  );
}
