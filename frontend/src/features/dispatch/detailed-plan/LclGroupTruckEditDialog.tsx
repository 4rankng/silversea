// Card 191026100010 (B.1, cases DV-B1-03/04) — sau "Gán xe nhóm" (FB-092/093)
// BKS sống trên COST GROUP, và cả hai màn điều vận đều khép lại: checkbox
// lô trên /dispatch bị khóa ("tách nhóm trước khi ghép lại"), tái chọn lô thì
// assignLclCostGroup 409 ("đã thuộc nhóm ghép"). Module này sở hữu CẢ HAI
// affordance đổi BKS và một luật chung: updateLclTruck({ shipmentId, … }) lan
// toả BKS thực của TOÀN nhóm, nên:
//   • dialog (row action "Đổi BKS nhóm" trong menu Nhóm ghép trả ĐV) sửa
//     BKS thực của nhóm — GP-03 (spec 23/10 §1 "không nhập BKS báo khách tại
//     màn hình Điều vận"): hết ô BKS báo khách, BKS ảo là output CUS-side —
//     và PAGE sở hữu refetch qua onSaved, giống hệt wiring của Hủy ghép;
//   • dòng nhóm compact trong popup "Chỉnh sửa điều phối" (LclGroupTruckLine)
//     raise CÙNG page-owned dialog; còn save() của editor từ chối đẩy biển số
//     mới qua đường plan-save chỉ-hàng (xem DispatchPlanEditorCell) — save
//     hàng đơn lẻ sẽ làm grid hiện 2 BKS cho một nhóm và Debit Note (FB-094)
//     in nhầm BKS ảo cũ.
import { useEffect, useState } from 'react';
import { Modal } from '../../../components/UI';
import { SearchableSelect } from '../../../design-system';
import { DisabledActionTip } from '../../../components/shared/DisabledActionTip';
import { useToast } from '../../../components/shared/Toast';
import { USearchableField } from '../../shipments/create/uui-searchable-field';
import { QuickAddButton } from '../../../components/shared/QuickAddButton';
import { QuickAddVehicleDialog } from './QuickAddVehicleDialog';
import {
  costGroupOf,
  listDispatchFleetResources,
  updateLclTruck,
  type DispatchDetailPlanRow,
} from '../../../api/dispatchPlanningClient';
import {
  CURRENT_PLATE_PREFIX,
  DEFERRED_PLATE_PREFIX,
  FREE_TEXT_PREFIX,
  plateCompareKey,
} from './DispatchPlanCellValues';
import './LclGroupTruckEditDialog.css';

// Same own-fleet label the dispatch editor's quick-add shows (card
// 101026043010) so the dialog context reads identically across surfaces.
const OWN_CARRIER_LABEL = 'SilverSea — xe nội bộ';

/**
 * SIL-494 (QA R3 26/10) — the manual-typing gate of this dialog. A group
 * plate reaches EVERY member lot, so the free-text path only accepts a real
 * Vietnamese plate (30K-12345 · 15C-99999 · 99H-004.59); the reserved
 * deferred label "Bổ sung sau" (any whitespace/case variant) is refused with
 * the reason — tạm hoãn biển chỉ tồn tại trên lô đơn, qua nút riêng của
 * editor, không bao giờ qua đường gõ tay của nhóm. Plates picked from the
 * loaded fleet catalog keep saving as-is: the catalog is the registry of
 * truth and must not be re-judged by a display-format regex.
 */
const VIETNAM_PLATE_PATTERN = /^\d{2}[A-Z]{1,2}-(?:\d{4}|\d{5}|\d{3}\.\d{2})$/;
const DEFERRED_PLATE_LABEL_PATTERN = /^bổ\s+sung\s+sau$/;

/* ── SIL-1397 (DSP-06) — the group 'Đổi nhà xe/BKS' carrier field ─────────
 * QA: a member of an allocated two-lot LCL group opened 'Đổi nhà xe/BKS' and
 * got a shared-plate field + Save only — no carrier search, so KHÁCH TỰ VC
 * (and freshly created suppliers) could never be picked for the group. The
 * single-FCL 'Đổi nhà xe' form already owns a working SearchableSelect fed by
 * listDispatchFleetResources('EXTERNAL_CARRIER') (KHÁCH TỰ VC is a row of that
 * catalog), so the group surfaces speak the same vocabulary: OWN (SilverSea) +
 * every external carrier, keyed 'OWN' / 'EXT:<id>'. The carrier PICK is raised
 * to the page (onCarrierSave) — each member lot carries its own fulfillment,
 * so persisting 'both members' means one plan-carrier write per member, the
 * same save path the quick-assign batch uses. No new backend contract. */
export interface GroupCarrierPick {
  carrierType: 'OWN' | 'EXTERNAL';
  externalCarrierId: number | null;
}

const GROUP_OWN_CARRIER_KEY = 'OWN';
const GROUP_EXTERNAL_PREFIX = 'EXT:';

/** The select key matching a row's persisted carrier ('' = chưa gán). */
export function groupCarrierKeyOf(carrierType: 'OWN' | 'EXTERNAL' | null | undefined, externalCarrierId: number | null | undefined): string {
  if (carrierType === 'EXTERNAL' && externalCarrierId != null) return `${GROUP_EXTERNAL_PREFIX}${externalCarrierId}`;
  if (carrierType === 'OWN') return GROUP_OWN_CARRIER_KEY;
  return '';
}

export function parseGroupCarrierKey(key: string): GroupCarrierPick | null {
  if (key === GROUP_OWN_CARRIER_KEY) return { carrierType: 'OWN', externalCarrierId: null };
  if (key.startsWith(GROUP_EXTERNAL_PREFIX)) {
    const raw = Number(key.slice(GROUP_EXTERNAL_PREFIX.length));
    return Number.isInteger(raw) && raw > 0 ? { carrierType: 'EXTERNAL', externalCarrierId: raw } : null;
  }
  return null;
}

/** The carrier catalog every group 'Đổi nhà xe/BKS' surface offers: SilverSea
 *  + all external carriers (KHÁCH TỰ VC included, newly created suppliers
 *  appear on the next open). A quiet catalog failure leaves OWN only — the
 *  plate field still saves. */
export function useGroupCarrierOptions(enabled: boolean): { options: Array<{ value: string; label: string }>; loading: boolean } {
  const [options, setOptions] = useState<Array<{ value: string; label: string }>>([
    { value: GROUP_OWN_CARRIER_KEY, label: 'SilverSea (Xe nhà)' },
  ]);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    setLoading(true);
    listDispatchFleetResources('EXTERNAL_CARRIER', { limit: 100 })
      .then((res) => {
        if (!active) return;
        setOptions([
          { value: GROUP_OWN_CARRIER_KEY, label: 'SilverSea (Xe nhà)' },
          ...res.items.map((c) => ({ value: `${GROUP_EXTERNAL_PREFIX}${c.id}`, label: c.name })),
        ]);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setOptions([{ value: GROUP_OWN_CARRIER_KEY, label: 'SilverSea (Xe nhà)' }]);
        setLoading(false);
      });
    return () => { active = false; };
  }, [enabled]);
  return { options, loading };
}

export function groupPlateInputError(
  raw: string,
  plateOptions: ReadonlyArray<{ value: string; label: string }>,
): string | null {
  const collapsed = raw.trim().replace(/\s+/g, ' ');
  if (!collapsed) return 'Nhập BKS thực';
  if (DEFERRED_PLATE_LABEL_PATTERN.test(collapsed.toLowerCase())) {
    return '"Bổ sung sau" không phải biển số — nhóm ghép phải có BKS thật. Tạm hoãn biển chỉ dùng trên lô đơn (nút "Bổ sung sau" của dòng lô).';
  }
  if (plateOptions.some((option) => plateCompareKey(option.value) === plateCompareKey(raw))) return null;
  if (!VIETNAM_PLATE_PATTERN.test(collapsed.toUpperCase().replace(/\s+/g, '-'))) {
    return 'BKS không đúng định dạng biển số Việt Nam (ví dụ 30K-12345 hoặc 30K-123.45).';
  }
  return null;
}

export interface LclGroupTruckEditDialogProps {
  /** Dòng LCL đã ghép nhóm — seed cặp BKS từ row.lcl.group; null = đóng. */
  row: DispatchDetailPlanRow | null;
  onClose: () => void;
  /** Sau khi updateLclTruck thành công — page invalidate/refetch grid. */
  onSaved: () => void;
  /** SIL-1397 — lưu nhà xe MỚI cho cả nhóm (một plan-carrier write mỗi thành
   *  viên, page sở hữu — cùng đường savePlan của gán-xe-nhanh). Bỏ qua khi
   *  người dùng không đổi nhà xe; ném lỗi để dialog nêu lý do. */
  onCarrierSave?: (pick: GroupCarrierPick) => Promise<void>;
}

/**
 * Card 191026100010 (DV-B1-03) — "Đổi BKS nhóm": dialog một field BKS thực,
 * seed từ BKS đã lưu của nhóm, gọi updateLclTruck đúng theo contract đã có
 * (FB-093) — không API mới. GP-03: không ô BKS báo khách ở ĐV (spec 23/10
 * §1) — payload không bao giờ mang billingTruckNo.
 */
export function LclGroupTruckEditDialog({ row, onClose, onSaved, onCarrierSave }: LclGroupTruckEditDialogProps) {
  const { toast } = useToast();
  const group = row?.lcl?.group != null && costGroupOf(row.lcl.group) != null ? row.lcl.group : null;

  const [actualTruckNo, setActualTruckNo] = useState(group?.actualTruckNo ?? '');
  // SIL-1397 — 'Nhà xe (cả nhóm)': seeded from the row's persisted carrier so
  // Save with an untouched select changes nothing (the plate-only flow keeps
  // its old shape exactly).
  const [carrierKey, setCarrierKey] = useState(groupCarrierKeyOf(row?.dispatch?.carrierType, row?.dispatch?.externalCarrierId));
  const { options: carrierOptions, loading: loadingCarriers } = useGroupCarrierOptions(row != null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Round-19 law (TripReassignDialog): BKS là SELECTOR trên fleet của chính
  // nhà xe đang gắn cho lô, free text cho biển chưa có trong danh mục. Lỗi
  // tải danh sách nuốt im lặng — free text vẫn là đường gõ trực tiếp.
  const [plateOptions, setPlateOptions] = useState<Array<{ value: string; label: string }>>([]);
  // FB-066 — quick-add a plate from the "BKS thực" picker. The nonce re-runs
  // the fleet fetch so a just-registered plate joins the option list (the
  // typed value is set directly, so it shows even before the refetch).
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [fleetNonce, setFleetNonce] = useState(0);

  useEffect(() => {
    if (!row) return undefined;
    let cancelled = false;
    const request = row.dispatch.carrierType === 'EXTERNAL' && row.dispatch.externalCarrierId != null
      ? listDispatchFleetResources('EXTERNAL_VEHICLE', { carrierId: row.dispatch.externalCarrierId, limit: 50 })
      : row.dispatch.carrierType === 'OWN'
        ? listDispatchFleetResources('TRUCK', { limit: 50 })
        : null;
    if (!request) {
      setPlateOptions([]);
      return undefined;
    }
    request.then((response) => {
      if (cancelled) return;
      const plates = (response.items as Array<{ licensePlate?: string | null }>)
        .map((item) => item.licensePlate?.trim())
        .filter((plate): plate is string => Boolean(plate));
      setPlateOptions([...new Set(plates)].map((plate) => ({ value: plate, label: plate })));
    }).catch(() => { if (!cancelled) setPlateOptions([]); });
    return () => { cancelled = true; };
  }, [row, fleetNonce]);

  // FB-066 — the chosen source decides where the quick-add registers: own
  // fleet lands a TRUCK (carrierId null), external lands a Xe ngoài vehicle.
  const quickAddCarrierId = row?.dispatch.carrierType === 'EXTERNAL' ? row?.dispatch.externalCarrierId ?? null : null;
  const quickAddCarrierName = row?.dispatch.carrierType === 'OWN'
    ? OWN_CARRIER_LABEL
    : row?.dispatch.carrierName ?? '';

  const handleVehicleCreated = (_vehicleId: number, licensePlate: string) => {
    setActualTruckNo(licensePlate);
    setFleetNonce((nonce) => nonce + 1);
    setQuickAddOpen(false);
  };

  async function submit() {
    if (saving || !row || !group) return;
    setError(null);
    const raw = actualTruckNo.trim();
    // SIL-1397 — plate validation only bites when the plate itself changed:
    // a carrier-only save (plate untouched, possibly still empty for an
    // external group) must not be blocked by the plate gate.
    const plateChanged = raw !== (group.actualTruckNo ?? '').trim();
    if (plateChanged) {
      const inputError = groupPlateInputError(raw, plateOptions);
      if (inputError) {
        setError(inputError);
        return;
      }
    }
    // SIL-1397 — a carrier pick is optional; a changed one must be persistable.
    const seededCarrierKey = groupCarrierKeyOf(row.dispatch?.carrierType, row.dispatch?.externalCarrierId);
    const carrierChanged = carrierKey !== seededCarrierKey;
    let carrierPick: GroupCarrierPick | null = null;
    if (carrierChanged) {
      carrierPick = parseGroupCarrierKey(carrierKey);
      if (!carrierPick) {
        setError('Chọn nhà xe từ danh sách trước khi lưu.');
        return;
      }
      if (!onCarrierSave) {
        setError('Chưa có đường lưu nhà xe nhóm — đóng rồi mở lại dialog.');
        return;
      }
    }
    // Canonical display form (SIL-494): '30k 123.45' saves as 30K-123.45 —
    // the same shape every BKS column already prints.
    const actual = raw.toUpperCase().replace(/\s+/g, '-');
    setSaving(true);
    try {
      // SIL-1397 — the carrier rides first: per-member plan-carrier writes,
      // the same savePlan path the quick-assign batch uses. A failure stops
      // the save with its own message (the plate write is not half-applied).
      if (carrierPick && onCarrierSave) {
        await onCarrierSave(carrierPick);
      }
      // GP-03 — only BKS thực rides the ĐV write; billingTruckNo is the
      // CUS-side identity and never appears on this payload. An empty plate
      // (the untouched field of an external group awaiting its plate) writes
      // nothing — a blank is not a plate (SIL-1224).
      if (actual !== '') {
        await updateLclTruck({
          shipmentId: row.shipmentId,
          actualTruckNo: actual,
        });
      }
      toast({
        kind: 'success',
        message: carrierPick
          ? `Đã đổi nhà xe + BKS cho nhóm ${group.memberCount ?? '?'} lô — BKS thực ${actual}`
          : `Đã đổi BKS nhóm ${group.memberCount ?? '?'} lô — BKS thực ${actual}`,
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Đổi BKS nhóm thất bại');
    } finally {
      setSaving(false);
    }
  }

  // Hooks luôn chạy đủ trước guard (row có thể null giữa hai lần mở).
  if (!row || !group) return null;

  return (
    <Modal
      isOpen
      title="Đổi BKS nhóm"
      subtitle={`Nhóm ghép trả ĐV · Lẻ (${group.order ?? '?'}/${group.memberCount ?? '?'}) — BKS mới áp dụng cho cả nhóm`}
      onClose={() => { if (!saving) onClose(); }}
      maxWidth={460}
      footer={(
        <>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => { if (saving) return; onClose(); }}
            aria-disabled={saving || undefined}
          >
            Hủy
          </button>
          <DisabledActionTip
            id={`lcl-group-truck-save-${row.shipmentId}`}
            reason={saving ? 'Đang lưu BKS nhóm…' : null}
          >
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => { if (saving) return; void submit(); }}
              aria-disabled={saving || undefined}
            >
              {saving ? 'Đang lưu…' : 'Lưu BKS nhóm'}
            </button>
          </DisabledActionTip>
        </>
      )}
    >
      {error && <p className="lcl-group-truck-dialog__error" role="alert">{error}</p>}
      <div className="lcl-group-truck-dialog">
        {/* SIL-1397 — 'Nhà xe (cả nhóm)': searchable over the SAME catalog the
            FCL 'Đổi nhà xe' form uses — SilverSea + every external carrier,
            KHÁCH TỰ VC and newly created suppliers included. Seeded from the
            row's persisted carrier; untouched = no carrier write. */}
        <div className="lcl-group-truck-dialog__vehicle">
          <span className="lcl-group-truck-dialog__label">Nhà xe (cả nhóm)</span>
          <SearchableSelect
            id="lcl-group-carrier"
            value={carrierKey}
            onChange={setCarrierKey}
            options={carrierOptions}
            placeholder={loadingCarriers ? 'Đang tải nhà xe…' : 'Chọn SilverSea hoặc nhà thầu ngoài'}
            searchPlaceholder="Tìm nhà xe…"
            disabled={saving}
            size="sm"
          />
        </div>
        {/* FB-066 — the "BKS thực" picker gets the quick-add affordance the
            dispatch editor and trip form already own: a dispatcher meeting a
            brand-new plate registers it under this lot's nhà xe without
            leaving the Đổi BKS nhóm flow (chungtu-dieuvan B.1, lclspec). */}
        <div className="lcl-group-truck-dialog__vehicle">
          <div className="lcl-group-truck-dialog__vehicle-head">
            <span className="lcl-group-truck-dialog__label">BKS thực <span aria-hidden="true">*</span></span>
            {(row.dispatch.carrierType === 'OWN' || quickAddCarrierId != null) && (
              <QuickAddButton onClick={() => setQuickAddOpen(true)} disabled={saving} />
            )}
          </div>
          <USearchableField
            label="BKS thực"
            hideLabel
            value={actualTruckNo}
            onChange={setActualTruckNo}
            onCustomValue={setActualTruckNo}
            options={plateOptions}
            placeholder="Chọn BKS của nhà xe hoặc gõ mới"
            searchable
            allowsCustomValue
            required
            disabled={saving}
            /* SIL-1127 (QA 28/11, sửa một nửa): the click-through + close-on-
               outside-press laws hold, but the panel still PAINTED over the
               top of [Lưu BKS nhóm] while typing (suggestion rect bottom 528
               vs button top 507). The footer lives under the field, so the
               suggestions open UPWARD — the panel can never reach the button
               again, whatever the match count prints. */
            popoverPlacement="top"
          />
        </div>
        {/* GP-03 (spec 23/10 §1) — no "BKS báo khách" field on the ĐV side:
            the ảo plate is the CUS-side output (quick edit on Chi phí -
            Quyết toán / chi tiết lô), never entered at Điều vận. */}
      </div>
      {/* FB-066 — register a brand-new plate under this lot's source; the
          created plate is preselected and folds into the option list. */}
      <QuickAddVehicleDialog
        isOpen={quickAddOpen}
        carrierId={quickAddCarrierId}
        carrierName={quickAddCarrierName}
        onClose={() => setQuickAddOpen(false)}
        onCreated={handleVehicleCreated}
      />
    </Modal>
  );
}

/**
 * Card 191026100010 (DV-B1-04) — dòng nhóm compact trong popup "Chỉnh sửa
 * điều phối": chỉ hiện trên lô LCL đã ghép nhóm VÀ khi page đã wiring
 * onChangeGroupTruck (unwired = không nút chết, cùng luật badge FB-095).
 * Nút raise dòng lên page — page sở hữu dialog + refetch.
 */
export function LclGroupTruckLine({
  row,
  disabled,
  onChange,
}: {
  row: DispatchDetailPlanRow;
  disabled?: boolean;
  onChange?: (row: DispatchDetailPlanRow) => void;
}) {
  const group = row.cargoMode === 'LCL' ? costGroupOf(row.lcl?.group) : null;
  if (!group || !onChange) return null;
  return (
    <div className="lcl-group-truck-line">
      <span className="lcl-group-truck-line__text">
        {/* SIL-537 — BKS thực only: "BKS báo khách" (ảo) is a CUS output and
            no longer renders on the Điều vận side. */}
        {`BKS nhóm: ${group.actualTruckNo ?? '—'}`}
      </span>
      <DisabledActionTip
        id={`lcl-group-truck-line-${row.shipmentId}`}
        reason={disabled ? 'Đang lưu thay đổi — chưa đổi BKS nhóm được.' : null}
      >
        <button
          type="button"
          className="btn btn--secondary btn--sm"
          onClick={() => { if (disabled) return; onChange(row); }}
          aria-disabled={disabled || undefined}
        >
          Đổi BKS nhóm
        </button>
      </DisabledActionTip>
    </div>
  );
}

/**
 * Card 191026100010 (DV-B1-04) —resolve giá trị draft của ô Xe/biển số về
 * CHUỖI BKS thật để gửi updateLclTruck: giá trị fleet (`truck:{id}` /
 * `vehicle:{id}`)resolve qua nhãn option (cùng phép tách ' — ' mà
 * vehiclePlateKey dùng cho so sánh); null khi draft KHÔNG mang biển mới
 * ('' = clear, `defer:` = Bổ sung sau) — các nhánh ấy editor phải từ chối,
 * không bao giờ đẩy lên nhóm.
 */
export function draftGroupPlate(
  value: string,
  options: ReadonlyArray<{ value: string; label: string }>,
): string | null {
  if (!value || value === DEFERRED_PLATE_PREFIX) return null;
  if (value.startsWith(CURRENT_PLATE_PREFIX)) return value.slice(CURRENT_PLATE_PREFIX.length).trim() || null;
  if (value.startsWith(FREE_TEXT_PREFIX)) return value.slice(FREE_TEXT_PREFIX.length).trim() || null;
  const label = options.find((option) => option.value === value)?.label;
  return label ? label.split(' — ')[0].trim() || null : null;
}
