import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DriverContainerCard } from './DriverContainerCard';

const toastSpy = vi.hoisted(() => vi.fn());

vi.mock('../../lib/api/client', () => ({
  api: {
    upload: vi.fn(),
    delete: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    getBlob: vi.fn(),
  },
  fileCommandFingerprint: () => 'test-fingerprint',
}));

vi.mock('../../lib/imageCompression', () => ({
  // Pass the file through untouched — the burn-in contract is covered by
  // imageCompression.test.ts; here we only need the upload payload flow.
  compressImageFile: async (file: File) => file,
}));

vi.mock('../shared/Toast', () => ({
  useToast: () => ({ toast: toastSpy }),
}));

vi.mock('../shared/ContainerScanner', () => ({
  ContainerScanner: ({ onCapture }: { onCapture: (dataUrl: string) => void }) => (
    <button type="button" onClick={() => onCapture('data:image/jpeg;base64,Zm9v')}>
      fake-scanner-capture
    </button>
  ),
  dataUrlToFile: (dataUrl: string) => new File([dataUrl], 'photo.jpg', { type: 'image/jpeg' }),
}));

import { api } from '../../lib/api';

const uploadMock = vi.mocked(api.upload);

/** Tiles resolve their photo through the Authorization-header blob fetch
 *  (DRV-DET-08 — never a `?token=` URL). Satisfy the transport so a tile
 *  renders an image instead of its placeholder, and so a test can assert the
 *  route the read actually went to. */
function stubPhotoTransport() {
  vi.mocked(api.getBlob).mockResolvedValue(new Blob(['photo'], { type: 'image/jpeg' }));
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: vi.fn(() => 'blob:authed-photo'),
    revokeObjectURL: vi.fn(),
  }));
}

function declaredContainer(containerNumber: string) {
  return {
    id: 11,
    updatedAt: '2026-08-28T08:30:22.675Z',
    containerNumber,
    sealNumber: 'SL0001',
    containerTypeId: 3,
    containerTypeName: "40'HC",
    containerTypeCode: '40HC',
    cargoWeightKg: null,
  };
}

function renderCard(overrides: Partial<Parameters<typeof DriverContainerCard>[0]> = {}) {
  const onSaved = vi.fn();
  render(
    <DriverContainerCard
      tripId={55}
      containers={[]}
      contPhotoKey={null}
      sealPhotoKey={null}
      deliveryNotePhotoKeys={[]}
      tradeDirection="IMPORT"
      onSaved={onSaved}
      {...overrides}
    />,
  );
  return { onSaved };
}

/** Opens the container capture zone and feeds one OCR result through the
 *  (faked) scanner, as if the driver photographed a container plate. When a
 *  container is already on file (the declared number), the card starts in the
 *  read-only bento view — enter edit mode first. Phần 4 ticket 2026-08-28:
 *  the primary capture button is now a file-picker label; the scanner overlay
 *  is opened by the secondary "Mở camera cont" button. */
async function scanContainer(ocrResult: Record<string, unknown>) {
  uploadMock.mockResolvedValueOnce(ocrResult as never);
  const editButton = screen.queryByRole('button', { name: /Sửa/ });
  if (editButton) fireEvent.click(editButton);
  // Card _28 item 11: camera lives inside the merged Thêm-ảnh action sheet.
  fireEvent.click(screen.getByRole('button', { name: 'Thêm ảnh cont' }));
  fireEvent.click(screen.getByRole('button', { name: 'Chụp ảnh' }));
  fireEvent.click(screen.getByText('fake-scanner-capture'));
  await waitFor(() => expect(uploadMock).toHaveBeenCalled());
}

describe('DriverContainerCard — spec A6 OCR cross-check', () => {
  it('IMPORT: warns when the scanned number differs from the declared number', async () => {
    renderCard({ containers: [declaredContainer('MSKU1234567')], tradeDirection: 'IMPORT' });

    await scanContainer({ ok: true, containerNumbers: ['TCKU7654321'], photoUrl: '/api/photos/x' });

    const banner = await screen.findByTestId('container-scan-mismatch');
    expect(banner.textContent).toContain('TCKU7654321');
    expect(banner.textContent).toContain('MSKU1234567');
    // OCR pre-fills the editable number; the advisory never blocks editing.
    expect((screen.getByDisplayValue('TCKU7654321') as HTMLInputElement).disabled).toBe(false);
  });

  it('IMPORT: no warning when the scanned number matches the declared number', async () => {
    renderCard({ containers: [declaredContainer('TCKU7654321')], tradeDirection: 'IMPORT' });

    await scanContainer({ ok: true, containerNumbers: ['TCKU7654321'], photoUrl: '/api/photos/x' });

    expect(await screen.findByDisplayValue('TCKU7654321')).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByTestId('container-scan-mismatch')).toBeNull(),
    );
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
  });

  it('EXPORT: auto-fills without any declared-number cross-check', async () => {
    renderCard({ containers: [declaredContainer('MSKU1234567')], tradeDirection: 'EXPORT' });

    await scanContainer({ ok: true, containerNumbers: ['TCKU7654321'], photoUrl: '/api/photos/x' });

    expect(await screen.findByDisplayValue('TCKU7654321')).toBeTruthy();
    expect(screen.queryByTestId('container-scan-mismatch')).toBeNull();
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ kind: 'info' }));
  });
});

describe('DriverContainerCard — saved rows with null fields', () => {
  it('opens Sửa without crashing when the saved container number is null (seal-only save)', () => {
    renderCard({
      containers: [{ ...declaredContainer('MSKU1234567'), containerNumber: null, sealNumber: 'SL-only' }],
    });
    // Prod crash: tapping Sửa seeded the draft with null and the render-time
    // ISO-6346 check called .trim() on it before the form could paint.
    fireEvent.click(screen.getByRole('button', { name: /Sửa/ }));
    const sealInput = screen.getByDisplayValue('SL-only') as HTMLInputElement;
    expect(sealInput).toBeTruthy();
    expect(screen.getAllByDisplayValue('').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('button', { name: 'Hủy' })).toBeTruthy();
  });
});

describe('DriverContainerCard — 40f3ae15 biên bản giao hàng photo', () => {
  it('VID-DRV-04 preserves typed identifiers after a failed delivery-note upload and allows retry', async () => {
    vi.clearAllMocks();
    const { onSaved } = renderCard();
    const containerInput = screen.getByRole('textbox', { name: 'Số container' });
    fireEvent.change(containerInput, { target: { value: 'CSQU3054383' } });
    const input = document.querySelector('input[aria-label="Chọn ảnh biên bản"]') as HTMLInputElement;
    const file = new File(['note-bytes'], 'note.jpg', { type: 'image/jpeg' });
    uploadMock.mockRejectedValueOnce(new Error('Mạng gián đoạn. Vui lòng thử lại.'));

    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({ kind: 'error', message: 'Mạng gián đoạn. Vui lòng thử lại.' }));
    expect(onSaved).not.toHaveBeenCalled();
    expect(containerInput).toHaveValue('CSQU3054383');
    expect(input).not.toBeDisabled();

    uploadMock.mockResolvedValueOnce({ ok: true, storageKey: 'trips/55/note.jpg' });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(containerInput).toHaveValue('CSQU3054383');
  });

  it('VID-DRV-04 deletes only the displayed delivery-note storage key and refreshes', async () => {
    vi.clearAllMocks();
    const { onSaved } = renderCard({ deliveryNotePhotoKeys: ['trips/55/note.jpg'] });
    vi.mocked(api.post).mockResolvedValueOnce({ ok: true });
    fireEvent.click(screen.getByRole('button', { name: 'Xóa ảnh biên bản' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(api.post).toHaveBeenCalledWith('/upload/trips/55/photos/delivery_note/delete',
      { storage_key: 'trips/55/note.jpg' },
      { idempotencyKey: 'driver-delivery-note-delete:55:trips/55/note.jpg' });
    expect(api.delete).not.toHaveBeenCalled();
  });

  it('uploads through /upload with type DELIVERY_NOTE and refreshes via onSaved', async () => {
    const { onSaved } = renderCard({ deliveryNotePhotoKeys: [] });
    uploadMock.mockResolvedValueOnce({ ok: true, storageKey: 'k', url: '/api/photos/k' } as never);

    const input = document.querySelector('input[aria-label="Chọn ảnh biên bản"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    const file = new File(['note-bytes'], 'note.jpg', { type: 'image/jpeg' });
    await fireEvent.change(input, { target: { files: [file] } });
    // onChange handler is async — flush it.
    await waitFor(() => expect(onSaved).toHaveBeenCalled());

    // The mock accumulates calls from the OCR tests above — pick the /upload one.
    const uploadCall = uploadMock.mock.calls.find(([path]) => path === '/upload');
    expect(uploadCall).toBeTruthy();
    const [, formData] = uploadCall!;
    expect(formData).toBeInstanceOf(FormData);
    expect((formData as FormData).get('type')).toBe('DELIVERY_NOTE');
    expect((formData as FormData).get('trip_id')).toBe('55');
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
  });

  it('renders the thumbnail with a remove action when a biên bản photo exists', async () => {
    stubPhotoTransport();
    renderCard({ deliveryNotePhotoKeys: ['trips/55/other-note.jpg'] });

    const img = await screen.findByAltText('Ảnh biên bản giao hàng');
    expect(img.getAttribute('src')).toBe('blob:authed-photo');
    expect(api.getBlob).toHaveBeenCalledWith('/photos/trips%2F55%2Fother-note.jpg');
    expect(document.querySelector('img[src*="token="]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Xóa ảnh biên bản' })).toBeTruthy();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });
});

// QA-003: all three photo types live in ONE card — equal slots, one capture
// row (form), ghost retake row (saved bento) — and the standalone big-button
// biên bản section is gone. QA-008: the hero shows one canonical container
// type, not name · raw-code side by side.
describe('DriverContainerCard — unified photo block', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('saved bento shows three equal slots, ghost retake row and tile delete — no standalone biên bản section', async () => {
    stubPhotoTransport();
    renderCard({
      containers: [declaredContainer('MSKU1234567')],
      contPhotoKey: 'trips/55/cont.jpg',
      sealPhotoKey: 'trips/55/seal.jpg',
      deliveryNotePhotoKeys: ['trips/55/note.jpg'],
    });

    expect(await screen.findByAltText('Ảnh cont')).toBeTruthy();
    expect(screen.getByAltText('Ảnh seal')).toBeTruthy();
    expect(screen.getByAltText('Ảnh biên bản')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Xóa ảnh biên bản' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Thêm ảnh biên bản' })).toBeTruthy();

    expect(screen.queryByText('Biên bản giao hàng')).toBeNull();
    expect(document.querySelector('.dcc-note')).toBeNull();
    expect(screen.queryByText(/tùy chọn/)).toBeNull();
  });

  // P1 051026230645 — the driver uploads several biên bản photos; every one of
  // them stays a visible, individually deletable tile, and the viewer walks
  // them all. Delete targets the EXACT storage key (never "the latest").
  it('renders every biên bản photo as its own tile with per-photo delete', async () => {
    stubPhotoTransport();
    const postMock = vi.mocked(api.post).mockResolvedValue({ ok: true } as never);
    renderCard({
      containers: [declaredContainer('MSKU1234567')],
      deliveryNotePhotoKeys: ['trips/55/note-1.jpg', 'trips/55/note-2.jpg'],
    });

    expect(await screen.findByRole('button', { name: 'Xem ảnh biên bản 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Xem ảnh biên bản 2' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Xóa ảnh biên bản 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Xóa ảnh biên bản 2' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Xóa ảnh biên bản 1' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledWith(
      '/upload/trips/55/photos/delivery_note/delete',
      { storage_key: 'trips/55/note-1.jpg' },
      expect.objectContaining({ idempotencyKey: expect.stringContaining('note-1.jpg') }),
    ));
  });

  it('renders one canonical container-type value on the hero (no raw-code duplicate)', () => {
    renderCard({ containers: [declaredContainer('MSKU1234567')] });

    const meta = document.querySelector('.dcc-bento__hero-meta');
    expect(meta?.textContent).toBe("40'HC");
    expect(meta?.textContent).not.toContain('40HC');
  });
});

// QA-018: populated slots open the shared fullscreen PhotoViewer (the e-POD
// pattern) through a named button; empty slots stay inert; Escape closes and
// returns focus to the opener tile; opening/closing never mutates the tiles.
describe('DriverContainerCard — full-image viewer', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens the viewer on a populated tile and returns focus to it on Escape', async () => {
    stubPhotoTransport();
    renderCard({
      containers: [declaredContainer('MSKU1234567')],
      contPhotoKey: 'trips/55/cont.jpg',
      sealPhotoKey: 'trips/55/seal.jpg',
      deliveryNotePhotoKeys: ['trips/55/note.jpg'],
    });

    const opener = await screen.findByRole('button', { name: 'Xem ảnh biên bản' });
    fireEvent.click(opener);

    expect(document.querySelector('.pv-overlay')).toBeTruthy();
    // Gallery starts on the clicked slot (3rd of 3 populated).
    expect(document.querySelector('.pv-counter')?.textContent).toBe('3 / 3');
    // Opening never removes the compact tile underneath.
    expect(screen.getByAltText('Ảnh biên bản')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(document.querySelector('.pv-overlay')).toBeNull());
    expect(document.activeElement).toBe(opener);
    // Closing never changed or removed the attachment.
    expect(screen.getByAltText('Ảnh biên bản')).toBeTruthy();
  });

  it('empty slots expose no viewer action', () => {
    renderCard({ containers: [declaredContainer('MSKU1234567')] });

    expect(screen.queryByRole('button', { name: 'Xem ảnh cont' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Xem ảnh seal' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Xem ảnh biên bản' })).toBeNull();
  });
});


describe('DriverContainerCard — local container validation', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(['', 'BAD', 'CSQU3054384'])('keeps invalid %s in the editor, focuses it and sends no write', (number) => {
    renderCard({ containers: [declaredContainer('CSQU3054383')] });
    fireEvent.click(screen.getByRole('button', { name: /Sửa/ }));
    const input = screen.getByRole('textbox', { name: /Số container/ });
    fireEvent.change(input, { target: { value: number } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    expect(api.patch).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
    expect(input).toHaveValue(number);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Hủy' })).toBeTruthy();
  });

  it('saves a corrected normalized number with the loaded row version', async () => {
    vi.mocked(api.patch).mockResolvedValueOnce({});
    const { onSaved } = renderCard({ containers: [declaredContainer('CSQU3054383')] });
    fireEvent.click(screen.getByRole('button', { name: /Sửa/ }));
    const input = screen.getByRole('textbox', { name: /Số container/ });
    fireEvent.change(input, { target: { value: 'BAD' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    fireEvent.change(input, { target: { value: 'csqu 3054383' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledExactlyOnceWith(
      '/driver/me/trips/55/containers/11',
      { containerNumber: 'CSQU3054383', sealNumber: 'SL0001', containerTypeId: 3 },
      { expectedUpdatedAt: '2026-08-28T08:30:22.675Z' },
    ));
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it('keeps a valid scanned IMPORT mismatch advisory and lets the driver save explicitly', async () => {
    vi.mocked(api.patch).mockResolvedValueOnce({});
    renderCard({ containers: [declaredContainer('MSCU6639870')] });
    await scanContainer({ ok: true, containerNumbers: ['CSQU3054383'] });
    expect(await screen.findByTestId('container-scan-mismatch')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledOnce());
  });

  it('card _28: each capture zone is ONE Thêm-ảnh entry opening the action sheet', () => {
    renderCard();
    const groups = document.querySelectorAll('.dcc-capture-group');
    expect(groups).toHaveLength(3);
    const zoneButtons = document.querySelectorAll('.dcc-capture-btn--primary');
    expect(zoneButtons).toHaveLength(3);
    for (const [index, name] of ['Thêm ảnh cont', 'Thêm ảnh seal', 'Thêm ảnh biên bản'].entries()) {
      expect(zoneButtons[index].textContent).toContain(name);
    }
  });

  it('contains photo-action focus and Escape restores the actual opener', async () => {
    renderCard();
    const opener = screen.getByRole('button', { name: 'Thêm ảnh cont' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    const cancel = screen.getByRole('button', { name: 'Hủy' });
    cancel.focus();
    fireEvent.keyDown(cancel, { key: 'Tab' });
    const close = screen.getByRole('button', { name: 'Đóng' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(opener).toHaveFocus();
  });
});

describe('DriverContainerCard — SIL-1035 offline mapping', () => {
  beforeEach(() => vi.clearAllMocks());

  it('a fetch TypeError on the OCR capture shows the Vietnamese sentence, never engine English', async () => {
    uploadMock.mockRejectedValueOnce(new TypeError('NetworkError when attempting to fetch resource.'));
    renderCard();
    fireEvent.click(screen.getByRole('button', { name: 'Thêm ảnh cont' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chụp ảnh' }));
    fireEvent.click(screen.getByText('fake-scanner-capture'));

    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toContain('Mất kết nối. Vui lòng thử lại.');
    expect(banner.textContent).not.toContain('NetworkError');
  });

  it('a fetch TypeError on Lưu số cont shows the Vietnamese sentence, never engine English', async () => {
    vi.mocked(api.post).mockRejectedValueOnce(new TypeError('NetworkError when attempting to fetch resource.'));
    renderCard();
    fireEvent.change(screen.getByRole('textbox', { name: /Số container/ }), { target: { value: 'CSQU3054383' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu số cont' }));

    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toContain('Mất kết nối. Vui lòng thử lại.');
    expect(banner.textContent).not.toContain('NetworkError');
  });
});

/* ─── Card 051026230636 — bento cont/seal upload (P2) ─────────────────────
 * The saved bento "Hình ảnh" block is the single display + management surface
 * for all three photo types, but only biên bản had a Thêm-ảnh entry: Cont and
 * Seal uploads were reachable ONLY from the edit form (unmounted once saved),
 * and the gallery inputs were form-bound so the shared action sheet clicked
 * null in the bento. The saved view must offer the same upload path for all
 * three zones, and the gallery inputs must stay mounted outside the form. */
describe('DriverContainerCard — 051026230636 bento cont/seal upload', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offers Thêm-ảnh entries for cont and seal beside biên bản in the saved bento', async () => {
    stubPhotoTransport();
    renderCard({ containers: [declaredContainer('MSKU1234567')] });

    expect(await screen.findByRole('button', { name: 'Thêm ảnh cont' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Thêm ảnh seal' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Thêm ảnh biên bản' })).toBeTruthy();
  });

  it('keeps the cont/seal gallery inputs mounted outside the edit form', async () => {
    stubPhotoTransport();
    renderCard({ containers: [declaredContainer('MSKU1234567')] });

    await screen.findByRole('button', { name: 'Thêm ảnh cont' });
    expect(screen.queryByLabelText('Chọn ảnh cont')).toBeTruthy();
    expect(screen.queryByLabelText('Chọn ảnh seal')).toBeTruthy();
  });

  it('bento cont entry opens the shared action sheet titled for the zone', async () => {
    stubPhotoTransport();
    renderCard({ containers: [declaredContainer('MSKU1234567')] });

    fireEvent.click(await screen.findByRole('button', { name: 'Thêm ảnh cont' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Thêm ảnh cont');
    expect(within(dialog).getByRole('button', { name: /Chụp ảnh/ })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: /Chọn từ thư viện/ })).toBeTruthy();
  });

  it('uploads a picked cont photo through the gallery input in the saved view', async () => {
    stubPhotoTransport();
    // Cont/Seal captures persist through the OCR pipeline (saveTripPhoto), not
    // the generic /upload route — the photo lands with the extraction call.
    uploadMock.mockResolvedValue({ ok: true, photoUrl: '/api/photos/cont.jpg' } as never);
    const { onSaved } = renderCard({ containers: [declaredContainer('MSKU1234567')] });

    await screen.findByRole('button', { name: 'Thêm ảnh cont' });
    const input = document.querySelector('input[aria-label="Chọn ảnh cont"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'cont.jpg', { type: 'image/jpeg' })] } });
    const uploadCall = await waitFor(() => {
      const call = uploadMock.mock.calls.find(([path]) => path === '/ocr');
      expect(call).toBeTruthy();
      return call!;
    });
    expect((uploadCall[1] as FormData).get('type')).toBe('CONTAINER');
    expect((uploadCall[1] as FormData).get('trip_id')).toBe('55');
    // The bento tile must reflect the fresh capture — the upload refetches the
    // parent (same contract as removePhoto) so the read-only view stays right.
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(await screen.findByAltText('Ảnh cont')).toBeTruthy();
  });
});

describe('DriverContainerCard — DRI-03 kẹp driver view (2 containers)', () => {
  const kepContainers = [
    {
      id: 101,
      updatedAt: '2026-10-21T08:00:00.000Z',
      containerNumber: 'TCKU1234567',
      sealNumber: 'SEAL001',
      containerTypeId: 2,
      containerTypeName: "20'DC",
      containerTypeCode: '20DC',
      cargoWeightKg: '15000',
    },
    {
      id: 102,
      updatedAt: '2026-10-21T08:05:00.000Z',
      containerNumber: 'MSKU7654328',
      sealNumber: 'SEAL002',
      containerTypeId: 2,
      containerTypeName: "20'DC",
      containerTypeCode: '20DC',
      cargoWeightKg: '12000',
    },
  ];

  it('DRI03-R1: renders both containers in bento view with distinct labels and numbers', () => {
    stubPhotoTransport();
    renderCard({ containers: kepContainers });

    expect(screen.getByText('Số cont 1')).toBeTruthy();
    expect(screen.getByText('TCKU1234567')).toBeTruthy();
    expect(screen.getByText('Seal 1')).toBeTruthy();
    expect(screen.getByText('SEAL001')).toBeTruthy();

    expect(screen.getByText('Số cont 2')).toBeTruthy();
    expect(screen.getByText('MSKU7654328')).toBeTruthy();
    expect(screen.getByText('Seal 2')).toBeTruthy();
    expect(screen.getByText('SEAL002')).toBeTruthy();

    const edit1 = screen.getByRole('button', { name: 'Sửa số cont 1' });
    const edit2 = screen.getByRole('button', { name: 'Sửa số cont 2' });
    // SIL-1382 QA-R13 — the matrix number is VISIBLE too ("nhãn số theo ma
    // trận"): two identical 'Sửa' labels are indistinguishable for sighted
    // users even when the accessible names already differ.
    expect(edit1.textContent).toContain('Sửa số cont 1');
    expect(edit2.textContent).toContain('Sửa số cont 2');
  });

  it('DRI03-R2: editing container 1 pre-fills cont 1 draft and patches cont 1 only', async () => {
    stubPhotoTransport();
    const patchMock = vi.mocked(api.patch);
    patchMock.mockClear();
    patchMock.mockResolvedValueOnce({ ok: true } as never);
    const { onSaved } = renderCard({ containers: kepContainers });

    fireEvent.click(screen.getByRole('button', { name: 'Sửa số cont 1' }));

    const contInput = screen.getByLabelText(/Số container/);
    expect((contInput as HTMLInputElement).value).toBe('TCKU1234567');
    const sealInput = screen.getByLabelText(/Số seal/);
    expect((sealInput as HTMLInputElement).value).toBe('SEAL001');

    fireEvent.change(contInput, { target: { value: 'CSQU3054383' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/driver/me/trips/55/containers/101',
        expect.objectContaining({ containerNumber: 'CSQU3054383' }),
        expect.objectContaining({ expectedUpdatedAt: '2026-10-21T08:00:00.000Z' }),
      );
    });
    expect(onSaved).toHaveBeenCalled();
  });

  it('DRI03-R3: editing container 2 pre-fills cont 2 draft and patches cont 2 only (never overwriting cont 1)', async () => {
    stubPhotoTransport();
    const patchMock = vi.mocked(api.patch);
    patchMock.mockClear();
    patchMock.mockResolvedValueOnce({ ok: true } as never);
    const { onSaved } = renderCard({ containers: kepContainers });

    fireEvent.click(screen.getByRole('button', { name: 'Sửa số cont 2' }));

    const contInput = screen.getByLabelText(/Số container/);
    expect((contInput as HTMLInputElement).value).toBe('MSKU7654328');
    const sealInput = screen.getByLabelText(/Số seal/);
    expect((sealInput as HTMLInputElement).value).toBe('SEAL002');

    fireEvent.change(sealInput, { target: { value: 'SEAL-NEW-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));

    await waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith(
        '/driver/me/trips/55/containers/102',
        expect.objectContaining({ sealNumber: 'SEAL-NEW-2' }),
        expect.objectContaining({ expectedUpdatedAt: '2026-10-21T08:05:00.000Z' }),
      );
    });
    expect(onSaved).toHaveBeenCalled();
  });

  it('DRI03-R4: OCR scan in IMPORT mode cross-checks against the specific container being edited', async () => {
    stubPhotoTransport();
    renderCard({ containers: kepContainers, tradeDirection: 'IMPORT' });

    // Open edit for Container 2 (declared is MSKU7654328)
    fireEvent.click(screen.getByRole('button', { name: 'Sửa số cont 2' }));

    // Scan a different container plate
    uploadMock.mockResolvedValueOnce({
      ok: true,
      containerNumbers: ['CSQU3054383'],
      photoUrl: '/api/photos/cont.jpg',
    } as never);

    fireEvent.click(screen.getByRole('button', { name: 'Thêm ảnh cont' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chụp ảnh' }));
    fireEvent.click(screen.getByText('fake-scanner-capture'));

    // Should warn mismatch against MSKU7654328 (cont 2), NOT cont 1
    const mismatch = await screen.findByTestId('container-scan-mismatch');
    expect(mismatch.textContent).toContain('MSKU7654328');
  });
});

/* ─── SIL-665 — Clickable Cont/Seal placeholder frames (bento view) ──────
 * In the saved bento view, the Cont and Seal placeholder frames are clickable
 * buttons that directly open the action sheet (Chụp ảnh / Chọn từ thư viện),
 * eliminating the redundant separate "Thêm ảnh cont" and "Thêm ảnh seal"
 * buttons under the slots. Standalone "Thêm ảnh biên bản" remains. */
describe('DriverContainerCard — SIL-665 clickable cont/seal photo frames', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('clicking empty Cont frame opens CONTAINER action sheet', async () => {
    stubPhotoTransport();
    renderCard({ containers: [declaredContainer('MSKU1234567')] });

    const contFrame = await screen.findByRole('button', { name: 'Thêm ảnh cont' });
    expect(contFrame).toHaveClass('dcc-bento__tile-btn--empty');
    expect(contFrame.textContent).toContain('Cont');
    fireEvent.click(contFrame);
    const dialog = await screen.findByRole('dialog', { name: 'Thêm ảnh cont' });
    expect(dialog).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Chụp ảnh' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Chọn từ thư viện' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Hủy' })).toBeTruthy();
  });

  /* SIL-1208 — the empty Cont/Seal slot of the trip-detail "Hình ảnh" cell
     must offer the camera (add a photo). The crossed-out picture is reserved
     for a photo that IS on file but could not be read. */
  it('an empty Cont/Seal frame shows the camera glyph, never the crossed-out picture', async () => {
    stubPhotoTransport();
    renderCard({ containers: [declaredContainer('MSKU1234567')] });

    const contFrame = await screen.findByRole('button', { name: 'Thêm ảnh cont' });
    const sealFrame = screen.getByRole('button', { name: 'Thêm ảnh seal' });
    for (const frame of [contFrame, sealFrame]) {
      const tile = frame.querySelector('.dcc-bento__thumb-empty');
      expect(tile).toBeTruthy();
      expect(tile?.querySelector('svg.lucide-camera')).toBeTruthy();
      expect(tile?.querySelector('svg.lucide-image-off')).toBeNull();
    }
  });

  it('a photo on file that cannot be read keeps the crossed-out error affordance', async () => {
    stubPhotoTransport();
    vi.mocked(api.getBlob).mockRejectedValue(new Error('offline'));
    renderCard({
      containers: [declaredContainer('MSKU1234567')],
      contPhotoKey: 'trips/55/cont.jpg',
      sealPhotoKey: null,
    });

    const contFrame = await screen.findByRole('button', { name: 'Xem ảnh cont' });
    await waitFor(() => expect(screen.getByText('Lỗi tải')).toBeTruthy());
    const tile = contFrame.querySelector('.dcc-bento__thumb-empty--error');
    expect(tile).toBeTruthy();
    expect(tile?.querySelector('svg.lucide-image-off')).toBeTruthy();
    expect(tile?.querySelector('svg.lucide-camera')).toBeNull();
  });

  it('clicking empty Seal frame opens SEAL action sheet without bleeding into Cont', async () => {
    stubPhotoTransport();
    renderCard({ containers: [declaredContainer('MSKU1234567')] });

    const sealFrame = screen.getByRole('button', { name: 'Thêm ảnh seal' });
    expect(sealFrame).toHaveClass('dcc-bento__tile-btn--empty');
    expect(sealFrame.textContent).toContain('Seal');

    fireEvent.click(sealFrame);
    const dialog = await screen.findByRole('dialog', { name: 'Thêm ảnh seal' });
    expect(dialog).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Chụp ảnh' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Chọn từ thư viện' })).toBeTruthy();
  });

  it('removes the redundant standalone Thêm ảnh cont/seal buttons; retains Thêm ảnh biên bản', async () => {
    stubPhotoTransport();
    renderCard({ containers: [declaredContainer('MSKU1234567')] });

    // The only standalone capture button under .dcc-bento__photos is 'Thêm ảnh biên bản'
    const captureBtns = document.querySelectorAll('.dcc-bento__photos .dcc-capture-btn');
    expect(captureBtns).toHaveLength(1);
    expect(captureBtns[0].textContent).toContain('Thêm ảnh biên bản');

    // Exactly 1 button for cont (the frame), 1 for seal (the frame), 1 for note
    expect(screen.getAllByRole('button', { name: 'Thêm ảnh cont' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Thêm ảnh seal' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Thêm ảnh biên bản' })).toHaveLength(1);
  });

  it('when photos exist, frames become viewer openers and no Thêm ảnh cont/seal buttons remain', async () => {
    stubPhotoTransport();
    renderCard({
      containers: [declaredContainer('MSKU1234567')],
      contPhotoKey: 'trips/55/cont.jpg',
      sealPhotoKey: 'trips/55/seal.jpg',
    });

    expect(await screen.findByRole('button', { name: 'Xem ảnh cont' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Xem ảnh seal' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Thêm ảnh cont' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Thêm ảnh seal' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Thêm ảnh biên bản' })).toBeTruthy();
  });

  it('in readOnly mode, empty frames are static and not clickable buttons', async () => {
    stubPhotoTransport();
    renderCard({
      containers: [declaredContainer('MSKU1234567')],
      readOnly: true,
    });

    await screen.findByText('MSKU1234567');
    expect(screen.queryByRole('button', { name: 'Thêm ảnh cont' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Thêm ảnh seal' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Thêm ảnh biên bản' })).toBeNull();
  });

  it('at 3/3 the card guides the user instead of staying silent — over-limit hint, uploads stay available', async () => {
    stubPhotoTransport();
    renderCard({
      containers: [declaredContainer('MSKU1234567')],
      photoLimitReached: true,
    });

    expect(await screen.findByText(/Đã đủ 3\/3 ảnh chứng cứ/)).toBeTruthy();
    // A clear warning, not a hard block — a multi-page biên bản still uploads.
    expect(screen.getByRole('button', { name: 'Thêm ảnh biên bản' })).toBeTruthy();
  });

  it('below the limit the over-limit hint never shows', async () => {
    stubPhotoTransport();
    renderCard({ containers: [declaredContainer('MSKU1234567')] });

    await screen.findByText('MSKU1234567');
    expect(screen.queryByText(/Đã đủ 3\/3 ảnh chứng cứ/)).toBeNull();
  });
});
