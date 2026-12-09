import { useEffect, useMemo, useState } from 'react';
import { Modal, Btn } from '../../../components/UI';
import { SearchableSelect } from '../../../design-system';
import { UuiSelectField } from '../../../design-system/forms/UuiSelectField';
import type { DispatchClassification } from '@tingting/shared';
import {
  listDispatchFleetResources,
  type DispatchDetailPlanRow,
} from '../../../api/dispatchPlanningClient';
import {
  classificationHint,
  classificationOptionsForRow,
  KEP_FORTY_OPTION_BLOCK_TEXT,
  detailRowKey,
  rowHasProvenFortyFootContainer,
} from './DispatchPlanCellValues';
import { DispatchTaskTagEditor } from './DispatchTaskTagEditor';
import { billBookingReference } from '../../../lib/business-reference';

const OWN_VALUE = 'OWN';
const EXTERNAL_PREFIX = 'EXT:';

export interface QuickAssignCarrierPayload {
  carrierType: 'OWN' | 'EXTERNAL';
  externalCarrierId: number | null;
  /** OWN only — a fleet truck id; null assigns the fleet identity alone ('Chờ chọn xe'). */
  truckId: number | null;
  /** EXTERNAL only — free-text plate; OWN plates must ride a fleet truck (BE law). */
  plateNumber: string | null;
  /** SIL-1158 (HOT-04 §2b, KB K4.72) — OWN only — a fleet driver id picked
   *  from the roster of the carrier being assigned; BKS + tài xế travel
   *  together (a driver pick requires a truck), null = leave the truck's
   *  roster pairing as-is. */
  driverId: number | null;
  /** SIL-1158 — EXTERNAL only — free-text driver contact, null = untouched. */
  externalDriverName: string | null;
  externalDriverPhone: string | null;
  /** SIL-1528 — optional Phân loại picked in this dialog; null = leave each
   *  row's stored classification untouched (the plan PATCH omit law). */
  classification: DispatchClassification | null;
  /** SIL-1528 — optional composed task note (tags + manual text, the same
   *  DispatchTaskTagEditor composition the Sửa điều phối dialog stores);
   *  null = leave each row's stored note untouched. */
  operationalNotes: string | null;
}

/**
 * HOT-04 (CR-011.2) — In-place quick carrier assignment modal for 1..N selected
 * rows on /dispatch-detail. Uses the same carrier catalog as /dispatch (own
 * fleet SilverSea + external carriers including KHÁCH TỰ VC) and optional plate;
 * saving writes to shipment_fulfillments so /dispatch allocations stay 100% in sync.
 *
 * OWN law (backend resolveDispatchVehicleAssignment): a plate for the own fleet
 * must come from the company truck list (truckId) — a free-text plate 400s. The
 * truck select is therefore the only plate affordance for SilverSea, and leaving
 * it empty saves the carrier-only allocation ('SilverSea' + 'Chờ chọn xe').
 */
export function QuickAssignCarrierModal({
  open,
  rows,
  saving,
  onClose,
  onConfirm,
}: {
  open: boolean;
  rows: DispatchDetailPlanRow[];
  saving: boolean;
  onClose: () => void;
  onConfirm: (payload: QuickAssignCarrierPayload) => Promise<void>;
}) {
  const [carrierValue, setCarrierValue] = useState('');
  const [truckValue, setTruckValue] = useState('');
  const [plateNumber, setPlateNumber] = useState('');
  // SIL-1158 — 'Tài xế (tùy chọn)': OWN picks from the assigned carrier's
  // roster, EXTERNAL types name + phone (SIL-1138 contact fields).
  const [driverValue, setDriverValue] = useState('');
  const [externalDriverName, setExternalDriverName] = useState('');
  const [externalDriverPhone, setExternalDriverPhone] = useState('');
  // SIL-1528 — optional Phân loại + Ghi chú tác vụ ('' / null = giữ nguyên).
  const [classificationValue, setClassificationValue] = useState('');
  const [taskNotes, setTaskNotes] = useState<string | null>(null);
  const [carrierOptions, setCarrierOptions] = useState<Array<{ value: string; label: string }>>([
    { value: OWN_VALUE, label: 'SilverSea (Xe nhà)' },
  ]);
  const [truckOptions, setTruckOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [driverOptions, setDriverOptions] = useState<Array<{ value: string; label: string }>>([]);
  const [loadingCarriers, setLoadingCarriers] = useState(false);
  const [truckLoaded, setTruckLoaded] = useState(false);
  const [driverLoaded, setDriverLoaded] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // SIL-1528 — the quick-assign Phân loại options mirror the Sửa điều phối
  // dialog exactly (the same DispatchPlanCellValues sources; no new option):
  // the cargo-mode-bound list, with the 40ft Kẹp gate applied when ANY picked
  // row is a proven 40ft box (the plan PATCH hard-refuses DOUBLE there). A
  // selection mixing cont and LCL rows cannot take one legal classification —
  // the select explains itself and stays disabled instead of offering picks
  // the backend would refuse per row.
  const classificationPick = useMemo(() => {
    // Mixed cont + LCL pick: one classification cannot be legal on both.
    const firstMode = rows[0]?.cargoMode;
    if (firstMode != null && rows.some((row) => row.cargoMode !== firstMode)) {
      return { mixed: true as const, options: classificationOptionsForRow('FCL'), cargoMode: null };
    }
    const cargoMode = firstMode ?? 'FCL';
    const options = classificationOptionsForRow(cargoMode);
    const gated = rows.some(rowHasProvenFortyFootContainer)
      ? options.map((option) => option.value === 'DOUBLE'
        ? { ...option, disabled: true, supportingText: KEP_FORTY_OPTION_BLOCK_TEXT }
        : option)
      : options;
    return { mixed: false as const, options: gated, cargoMode };
  }, [rows]);

  useEffect(() => {
    if (!open) return;
    setCarrierValue('');
    setTruckValue('');
    setPlateNumber('');
    setDriverValue('');
    setExternalDriverName('');
    setExternalDriverPhone('');
    setClassificationValue('');
    setTaskNotes(null);
    setTruckLoaded(false);
    setDriverLoaded(false);
    setError(null);
    setCatalogError(null);
    let active = true;
    setLoadingCarriers(true);
    let settled = 0;
    const done = () => { settled += 1; if (active && settled === 3) setLoadingCarriers(false); };
    listDispatchFleetResources('EXTERNAL_CARRIER', { limit: 100 })
      .then((res) => {
        if (!active) return;
        setCarrierOptions([
          { value: OWN_VALUE, label: 'SilverSea (Xe nhà)' },
          ...res.items.map((c) => ({ value: `${EXTERNAL_PREFIX}${c.id}`, label: c.name })),
        ]);
        done();
      })
      .catch(() => {
        if (!active) return;
        setCarrierOptions([{ value: OWN_VALUE, label: 'SilverSea (Xe nhà)' }]);
        setCatalogError('Không tải được danh mục nhà thầu ngoài — chỉ gán được Xe nhà. Đóng rồi mở lại để thử lần nữa.');
        done();
      });
    // SIL-1159 — the roster API caps limit at 1-100 (the old limit=200 400ed
    // and the select spun on 'Đang tải đội xe…' forever). Page the roster at
    // the cap instead — no API contract change — and flip truckLoaded either
    // way so the placeholder always settles.
    (async () => {
      const trucks: Array<{ value: string; label: string }> = [];
      let cursor: string | null = null;
      for (let page = 0; page < 10; page += 1) {
        const res: { items: Array<{ id: number; licensePlate: string }>; nextCursor?: string | null } =
          await listDispatchFleetResources('TRUCK', { limit: 100, cursor });
        trucks.push(...res.items.map((t: { id: number; licensePlate: string }) => ({ value: String(t.id), label: t.licensePlate })));
        cursor = res.nextCursor ?? null;
        if (!cursor) break;
      }
      return trucks;
    })()
      .then((trucks) => {
        if (!active) return;
        setTruckOptions(trucks);
        setTruckLoaded(true);
        done();
      })
      .catch(() => {
        if (!active) return;
        setTruckLoaded(true);
        setCatalogError((prev) => prev ?? 'Không tải được đội xe công ty — gán SilverSea không chọn biển (bổ sung biển sau) vẫn lưu được.');
        done();
      });
    // SIL-1158 — the roster of the carrier being assigned ('tài xế của nhà xe
    // đang gán'). Optional field: a quiet failure leaves the select empty
    // instead of spinning ('driverLoaded' flips the placeholder either way).
    listDispatchFleetResources('DRIVER', { limit: 100 })
      .then((res) => {
        if (!active) return;
        setDriverOptions(res.items.map((d) => ({ value: String(d.id), label: d.name })));
        setDriverLoaded(true);
        done();
      })
      .catch(() => {
        if (!active) return;
        setDriverLoaded(true);
        done();
      });
    return () => { active = false; };
  }, [open]);

  async function handleSubmit() {
    if (saving) return;
    if (!carrierValue) {
      setError('Vui lòng chọn nhà xe trước khi lưu.');
      return;
    }
    const isOwn = carrierValue === OWN_VALUE;
    const externalCarrierId = isOwn ? null : Number(carrierValue.slice(EXTERNAL_PREFIX.length));
    if (!isOwn && (!Number.isInteger(externalCarrierId) || (externalCarrierId ?? 0) <= 0)) {
      setError('Nhà xe đã chọn không hợp lệ.');
      return;
    }
    if (isOwn && truckValue && !truckOptions.some((t) => t.value === truckValue)) {
      setError('Biển số xe phải chọn từ đội xe công ty.');
      return;
    }
    // SIL-1158 — BKS + tài xế đi cùng nhau (HOT-04 §2b 'chọn luôn BKS + tài
    // xế'): a roster driver pick without a truck has nothing to bind to.
    if (isOwn && driverValue && !truckValue) {
      setError('Chọn biển số xe để gán tài xế.');
      return;
    }
    setError(null);
    await onConfirm({
      carrierType: isOwn ? 'OWN' : 'EXTERNAL',
      externalCarrierId,
      truckId: isOwn && truckValue ? Number(truckValue) : null,
      plateNumber: !isOwn && plateNumber.trim() ? plateNumber.trim().toUpperCase() : null,
      driverId: isOwn && driverValue ? Number(driverValue) : null,
      externalDriverName: !isOwn && externalDriverName.trim() ? externalDriverName.trim() : null,
      externalDriverPhone: !isOwn && externalDriverPhone.trim() ? externalDriverPhone.trim() : null,
      // SIL-1528 — optional Phân loại + Ghi chú tác vụ; null = giữ nguyên
      // (runQuickAssign forwards only non-null keys to the plan PATCH, whose
      // omitted-key law leaves the stored values untouched).
      classification: classificationValue ? (classificationValue as DispatchClassification) : null,
      operationalNotes: taskNotes && taskNotes.trim() ? taskNotes : null,
    });
  }

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      title={`Gán nhà xe nhanh (${rows.length} dòng)`}
      footer={(
        <>
          <Btn variant="ghost" size="sm" onClick={onClose} disabled={saving}>Hủy</Btn>
          <Btn variant="primary" size="sm" onClick={() => void handleSubmit()} disabled={saving}>
            {saving ? 'Đang lưu…' : 'Lưu gán xe'}
          </Btn>
        </>
      )}
    >
      <div style={{ display: 'grid', gap: 12 }}>
        {/* DSP-02 — the confirmation names each picked container row, so a
            multi-container lot can never hide a row behind the count. */}
        {rows.length > 0 && (
          <div style={{ display: 'grid', gap: 2 }} data-testid="quick-assign-scope">
            <span style={{ color: 'var(--ink-3)' }}>Dòng được chọn</span>
            {rows.map((row, index) => (
              <span key={`${index}-${detailRowKey(row)}`}>
                {row.container?.containerNumber ?? billBookingReference(row.docs?.billNumber ?? null)}
                {row.container?.containerNumber ? ` · ${billBookingReference(row.docs?.billNumber ?? null)}` : ''}
              </span>
            ))}
          </div>
        )}
        <div style={{ display: 'grid', gap: 4 }}>
          <span>Nhà xe <span style={{ color: 'var(--danger)' }}>*</span></span>
          <SearchableSelect
            id="quick-assign-carrier"
            value={carrierValue}
            onChange={setCarrierValue}
            options={carrierOptions}
            placeholder={loadingCarriers ? 'Đang tải nhà xe…' : 'Chọn SilverSea hoặc nhà thầu ngoài'}
            searchPlaceholder="Tìm nhà xe…"
            disabled={saving}
            size="sm"
          />
        </div>
        {carrierValue === OWN_VALUE ? (
          <>
            <div style={{ display: 'grid', gap: 4 }}>
              <span>Biển số xe — đội xe công ty (tùy chọn)</span>
              <SearchableSelect
                id="quick-assign-truck"
                value={truckValue}
                onChange={setTruckValue}
                options={truckOptions}
                placeholder={!truckLoaded ? 'Đang tải đội xe…' : truckOptions.length > 0 ? 'Để trống nếu chỉ gán SilverSea trước (Chờ chọn xe)' : 'Không có xe để chọn'}
                searchPlaceholder="Tìm biển số…"
                disabled={saving}
                size="sm"
              />
            </div>
            {/* SIL-1158 (HOT-04 §2b, KB K4.72) — 'Tài xế (tùy chọn)': chọn từ
                tài xế của nhà xe đang gán (roster đội xe công ty); BKS + tài xế
                đi cùng nhau nên chọn tài xế là chọn kèm biển số. */}
            <div style={{ display: 'grid', gap: 4 }}>
              <span>Tài xế (tùy chọn)</span>
              <SearchableSelect
                id="quick-assign-driver"
                value={driverValue}
                onChange={setDriverValue}
                options={driverOptions}
                placeholder={driverLoaded ? 'Chọn tài xế của đội xe công ty' : 'Đang tải danh sách tài xế…'}
                searchPlaceholder="Tìm tài xế…"
                disabled={saving}
                size="sm"
              />
            </div>
          </>
        ) : (
          <>
            <div style={{ display: 'grid', gap: 4 }}>
              <span>Biển số xe (tùy chọn)</span>
              <input
                className="input"
                value={plateNumber}
                onChange={(e) => setPlateNumber(e.target.value)}
                placeholder="Để trống nếu chỉ gán nhà xe trước"
                maxLength={20}
                disabled={saving}
              />
            </div>
            {/* SIL-1158 — xe ngoài: nhập tên + SĐT tài xế (liên hệ SIL-1138),
                lưu cùng payload gán xe. */}
            <div style={{ display: 'grid', gap: 4 }}>
              <span>Tên tài xế (tùy chọn)</span>
              <input
                className="input"
                value={externalDriverName}
                onChange={(e) => setExternalDriverName(e.target.value)}
                placeholder="Nhập tên tài xế"
                maxLength={100}
                disabled={saving}
              />
            </div>
            <div style={{ display: 'grid', gap: 4 }}>
              <span>SĐT tài xế (tùy chọn)</span>
              <input
                className="input"
                type="tel"
                value={externalDriverPhone}
                onChange={(e) => setExternalDriverPhone(e.target.value)}
                placeholder="Ví dụ: 0912345678"
                maxLength={20}
                disabled={saving}
              />
            </div>
          </>
        )}
        {/* SIL-1528 — Phân loại + Ghi chú tác vụ chọn ngay tại hộp gán nhanh:
            hết 2 bước "gán xong mới vào Sửa điều phối". Cả hai TÙY CHỌN — bỏ
            trống là giữ nguyên giá trị đã lưu của từng dòng. Options + cổng
            40ft Kẹp tái dùng đúng nguồn của dialog Sửa điều phối. */}
        <UuiSelectField
          label="Phân loại (tùy chọn)"
          value={classificationValue}
          options={classificationPick.options}
          onChange={(event) => { setClassificationValue(event.target.value); setError(null); }}
          disabled={saving || classificationPick.mixed}
          placeholder="Để trống nếu giữ phân loại hiện tại"
          hint={classificationPick.mixed
            ? 'Các dòng chọn gồm cả cont và hàng lẻ — Phân loại chỉ gán chung được cho cùng một loại lô; bỏ trống để giữ nguyên.'
            : classificationHint(classificationPick.cargoMode, classificationValue as DispatchClassification)}
          size="sm"
        />
        <DispatchTaskTagEditor value={taskNotes} onChange={setTaskNotes} disabled={saving} />
        {catalogError && <p style={{ color: 'var(--warning, var(--fg-muted))', margin: 0, fontSize: 'var(--text-caption-size)' }}>{catalogError}</p>}
        {error && <p role="alert" style={{ color: 'var(--danger)', margin: 0, fontSize: 'var(--text-caption-size)' }}>{error}</p>}
      </div>
    </Modal>
  );
}
