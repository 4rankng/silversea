import { useCallback, useEffect, useState } from 'react';
import { usePageAnimations } from '../../hooks/animations';
import { InlineForm } from '../../components/config/InlineForm';
import { FormActions } from '../../components/config/FormActions';
import { Field } from '../../components/config/Field';
import { CrudTable } from '../../components/config/CrudTable';
import { Role, type Port } from '@tingting/shared';
import { UuiSelectField } from '../../design-system/forms/UuiSelectField';
import { configClient, type PortUsage } from '../../api/configClient';
import { useAuth } from '../../hooks/useAuth';

export type DispatchZoneOption = { code: string; label: string; sortOrder: number };

/** K4.61 (SIL-1046) — the stored value beside an edit field: shown on every
 *  edit row ("song song cũ–mới"), tinted the moment the input drifts from
 *  it. Empty stored values read as '—'. */
function FieldValueCaption({ stored, live }: { stored: string | null; live: string }) {
  const changed = (stored ?? '') !== live;
  return (
    <div
      className={'port-field-current' + (changed ? ' port-field-current--changed' : '')}
      title="Giá trị hiện tại trong danh mục"
    >
      Hiện tại: {stored || '—'}{changed ? ' (đã đổi)' : ''}
    </div>
  );
}

interface DispatchZoneRow extends DispatchZoneOption {
  id: number;
  isActive: boolean;
  /** Exactly one zone should carry the default presence pin (BE-enforced). */
  isDefault?: boolean;
  showPortFacet?: boolean;
}

type ZoneChoice = string;

function PortForm({ saving, item, zoneOptions, onsave, oncancel, onDelete, deleting }: {
  saving: boolean; item?: Port; zoneOptions: Array<{ value: ZoneChoice; label: string }>; onsave: (d: Record<string, unknown>) => void; oncancel: () => void;
  onDelete?: () => Promise<void>; deleting?: boolean;
}) {
  const [name, setName] = useState(item?.name || '');
  const [shortName, setShortName] = useState(item?.shortName || '');
  const [code, setCode] = useState(item?.code || '');
  const [address, setAddress] = useState(item?.address || '');
  const [zone, setZone] = useState<ZoneChoice>(item?.dispatchZone ?? 'NONE');
  // K4.61 (SIL-1046): the pre-save blast radius — fetched once when the
  // edit form opens; a load failure just hides the strip (the edit itself
  // is unaffected).
  const [usage, setUsage] = useState<PortUsage | null>(null);
  const itemId = item?.id;
  useEffect(() => {
    if (itemId == null) { setUsage(null); return; }
    let cancelled = false;
    configClient.getPortUsage(itemId)
      .then((u) => { if (!cancelled) setUsage(u); })
      .catch(() => { if (!cancelled) setUsage(null); });
    return () => { cancelled = true; };
  }, [itemId]);

  // K4.61 (SIL-1046): every edit field pairs with its current (stored)
  // value — the operator sees old beside new BEFORE saving, not only in
  // the audit log after.
  const current = {
    name: item?.name || '',
    code: item?.code || '',
    address: item?.address || '',
    zone: item?.dispatchZone ?? 'NONE',
    shortName: item?.shortName || '',
  };
  const currentZoneLabel = zoneOptions.find((option) => option.value === current.zone)?.label ?? current.zone ?? '—';

  return (
    <InlineForm colSpan={4}>
      <div style={{ flex: 2, minWidth: 180 }}>
        <Field label="Tên cảng/bãi">
          <input
            className="input"
            required pattern={'.*\\S.*'} value={name}
            onChange={e => setName(e.target.value)}
            placeholder="Ví dụ: Cảng Lạch Huyện"
            autoFocus
          />
        </Field>
        {item && <FieldValueCaption stored={current.name} live={name} />}
      </div>
      <div style={{ flex: 1, minWidth: 120 }}>
        <Field label="Mã cảng">
          <input
            className="input"
            value={code}
            onChange={e => setCode(e.target.value)}
            placeholder="Ví dụ: VNLCH"
          />
        </Field>
        {item && <FieldValueCaption stored={current.code} live={code} />}
      </div>
      <div style={{ flex: 2, minWidth: 200 }}>
        <Field label="Địa chỉ">
          <input
            className="input"
            value={address}
            onChange={e => setAddress(e.target.value)}
            placeholder="Khu kinh tế Lạch Huyện"
          />
        </Field>
        {item && <FieldValueCaption stored={current.address} live={address} />}
      </div>
      <div style={{ flex: 1, minWidth: 180, display: 'flex', alignItems: 'flex-end', paddingBottom: '4px' }}>
        <UuiSelectField
          label="Khu vực điều phối"
          value={zone}
          options={zoneOptions}
          onChange={(e) => setZone(e.target.value as ZoneChoice)}
        />
      </div>
      <div style={{ flex: 1, minWidth: 140 }}>
        <Field label="Tên viết tắt">
          <input
            className="input"
            value={shortName}
            onChange={e => setShortName(e.target.value)}
            placeholder="Ví dụ: SITC"
          />
        </Field>
        {item && <FieldValueCaption stored={current.shortName} live={shortName} />}
      </div>
      {item && (
        <div className="port-edit-context" style={{ flexBasis: '100%' }}>
          {current.zone && (
            <span className="port-edit-context__zone">Khu vực hiện tại: {currentZoneLabel}</span>
          )}
          {usage && usage.tripCount > 0 && (
            <span className="port-edit-context__usage">
              {/* SIL-1046: past the 200-trip cap tripCount is a floor — say ≥, never a bare 200. */}
              Đang tham chiếu: <strong>{usage.truncated ? `≥${usage.tripCount}` : usage.tripCount}</strong> chuyến
              ({usage.activeTrips} đang chạy · {usage.containerCount} container)
              {usage.trips.length > 0 && <> — {usage.trips.slice(0, 6).map((trip) => trip.tripCode).join(', ')}{usage.tripCount > 6 ? '…' : ''}</>}
            </span>
          )}
          {usage && usage.tripCount === 0 && (
            <span className="port-edit-context__usage">Chưa có chuyến nào tham chiếu cảng này.</span>
          )}
        </div>
      )}
      <FormActions
        saving={saving}
        isedit={!!item}
        oncancel={oncancel}
        ondelete={onDelete}
        deleting={deleting}
        // SIL-1354 (K4.60 §4.3.6): a referenced port must never delete — the
        // button disables with the counted blast radius as the reason (the
        // BE DELETE answers the same 409, so a failed usage load cannot
        // widen the gate).
        deleteDisabled={!!usage && (usage.tripCount > 0 || usage.containerCount > 0)}
        deleteDisabledReason={
          usage && (usage.tripCount > 0 || usage.containerCount > 0)
            ? `Cảng còn ${usage.truncated ? `≥${usage.tripCount}` : usage.tripCount} chuyến · ${usage.containerCount} container đang tham chiếu — không thể xóa.`
            : undefined
        }
        onsave={() => {
          if (!name.trim()) return;
          onsave({
            name: name.trim(),
            // short_name is NOT NULL DEFAULT '' on the wire — an explicit
            // null overrides the column default and 500s the insert.
            shortName: shortName.trim(),
            code: code.trim() || null,
            address: address.trim() || null,
            dispatchZone: zone === 'NONE' ? null : zone,
          });
        }}
      />
    </InlineForm>
  );
}

function ZoneForm({ saving, item, onsave, oncancel, onDelete, deleting }: {
  saving: boolean; item?: DispatchZoneRow; onsave: (d: Record<string, unknown>) => void; oncancel: () => void;
  onDelete?: () => void | Promise<void>; deleting?: boolean;
}) {
  const [code, setCode] = useState(item?.code ?? '');
  const [label, setLabel] = useState(item?.label ?? '');
  const [sortOrder, setSortOrder] = useState(item?.sortOrder ?? 0);
  const [isActive, setIsActive] = useState(item?.isActive ?? true);
  const [isDefault, setIsDefault] = useState(item?.isDefault ?? false);
  const [showPortFacet, setShowPortFacet] = useState(item?.showPortFacet ?? true);

  return (
    <InlineForm colSpan={4}>
      <div style={{ flex: 1, minWidth: 140 }}>
        <Field label="Mã khu vực">
          <input
            className="input"
            value={code}
            onChange={e => setCode(e.target.value.toUpperCase())}
            placeholder="Ví dụ: ZONE_A"
            disabled={!!item}
            autoFocus={!item}
          />
        </Field>
      </div>
      <div style={{ flex: 2, minWidth: 200 }}>
        <Field label="Tên khu vực">
          <input
            className="input"
            required pattern={'.*\\S.*'} value={label}
            onChange={e => setLabel(e.target.value)}
            placeholder="Tên khu vực điều phối"
            autoFocus={!!item}
          />
        </Field>
      </div>
      <div style={{ flex: 1, minWidth: 100 }}>
        <Field label="Thứ tự">
          <input
            className="input"
            type="number"
            min={0}
            max={9999}
            value={sortOrder}
            onChange={e => setSortOrder(Number(e.target.value))}
          />
        </Field>
      <div style={{ flex: 1, minWidth: 140, display: 'flex', alignItems: 'flex-end', paddingBottom: '4px' }}>
        <label style={{
          display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer',
          padding: '9px 12px', border: '1px solid var(--line)',
          borderRadius: 'var(--app-radius-md)', background: isDefault ? 'var(--warning-soft, #fef3c7)' : 'transparent',
          width: '100%',
        }}>
          <input
            type="checkbox"
            checked={isDefault}
            onChange={e => setIsDefault(e.target.checked)}
            style={{ width: 16, height: 16, cursor: 'pointer' }}
          />
          <span style={{ fontSize: 'var(--text-data-size)' }}>Mặc định</span>
        </label>
      </div>
      </div>
      <div style={{ flex: 1, minWidth: 140, display: 'flex', alignItems: 'flex-end', paddingBottom: '4px' }}>
        <UuiSelectField
          label="Trạng thái"
          value={isActive ? 'ACTIVE' : 'INACTIVE'}
          options={[
            { value: 'ACTIVE', label: 'Đang dùng' },
            { value: 'INACTIVE', label: 'Đã ngưng' },
          ]}
          onChange={(e) => setIsActive(e.target.value === 'ACTIVE')}
        />
      </div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <input type="checkbox" checked={showPortFacet} disabled={saving} onChange={event => setShowPortFacet(event.target.checked)} />
        <span>Hiện bộ lọc cảng ở kế hoạch tổng quát</span>
      </label>
      <FormActions
        saving={saving}
        isedit={!!item}
        oncancel={oncancel}
        ondelete={onDelete}
        deleting={deleting}
        onsave={() => {
          if (!label.trim()) return;
          onsave(item
            ? { label: label.trim(), sortOrder, isActive, isDefault, showPortFacet }
            : { code: code.trim(), label: label.trim(), sortOrder, isActive, isDefault, showPortFacet });
        }}
      />
    </InlineForm>
  );
}

export default function PortsConfigPage() {
  const { user } = useAuth();
  const { rootRef: pageRef } = usePageAnimations({ ready: true, selectors: ['.cfg-row'] });
  const [zones, setZones] = useState<DispatchZoneOption[]>([]);
  const zoneByCode = new Map(zones.map((z) => [z.code, z]));
  const zoneOptions = [
    { value: 'NONE', label: '— Không thuộc khu vực điều phối —' },
    ...zones.map((z) => ({ value: z.code as ZoneChoice, label: z.label })),
  ];

  const loadZones = () => {
    configClient.getDispatchZones()
      .then((res) => setZones(res.items))
      .catch(() => {});
  };
  useEffect(loadZones, []);
  const refreshZones = useCallback(() => { loadZones(); }, []);

  return (
    <div ref={pageRef}>
    <CrudTable<Port>
      title="Cảng / Bãi"
      description="Danh mục cảng / bãi — khu vực điều phối Lạch Huyện ảnh hưởng đến gợi ý điều xe"
      endpoint="/ports" colSpan={4}
      pageSlug="ports"
      iconName="location"
      emptyTitle="Chưa có cảng / bãi nào"
      emptyHint="Thêm cảng hoặc bãi đầu tiên để bắt đầu cấu hình."
      columns={[
        {
          header: 'Tên cảng/bãi',
          render: (p) => <span style={{ fontWeight: 600, color: 'var(--fg-1)' }}>{p.name}</span>,
        },
        { header: 'Mã cảng', render: (p) => <span style={{ color: 'var(--fg-2)', whiteSpace: 'nowrap' }}>{p.code || '—'}</span> },
        {
          header: 'Địa chỉ',
          render: (p) => <span style={{ color: 'var(--fg-2)', fontSize: 'var(--text-data-size)' }}>{p.address || '—'}</span>,
        },
        {
          header: 'Khu vực điều phối',
          render: (p) => (
            p.dispatchZone
              ? <span className="badge badge--success">{zoneByCode.get(p.dispatchZone)?.label ?? p.dispatchZone}</span>
              : <span style={{ color: 'var(--fg-3)' }}>—</span>
          ),
        },
      ]}
      renderForm={(p) => <PortForm saving={p.saving} item={p.item} zoneOptions={zoneOptions} onsave={p.onSave} oncancel={p.onCancel} onDelete={p.onDelete} deleting={p.deleting} />}
    />

    {user?.role === Role.ADMIN && (
    <CrudTable<DispatchZoneRow>
      title="Khu vực điều phối"
      description="Quản lý khu vực điều phối và bộ lọc cảng. Gán cảng vào khu vực ở bảng trên."
      endpoint="/dispatch-zones" colSpan={4}
      pageSlug="dispatch-zones"
      showDelete={false}
      sortFn={(a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label, 'vi')}
      emptyTitle="Chưa có khu vực nào"
      emptyHint="Thêm khu vực điều phối đầu tiên."
      columns={[
        { header: 'Mã', render: (z) => <span style={{ fontWeight: 600, color: 'var(--fg-1)' }}>{z.code}</span> },
        { header: 'Tên khu vực', render: (z) => <span>{z.label}</span> },
        { header: 'Thứ tự', render: (z) => <span style={{ color: 'var(--fg-2)' }}>{z.sortOrder}</span> },
        {
          header: 'Trạng thái',
          render: (z) => z.isActive
            ? <span className="cfg-pill cfg-pill--success cfg-status-tag">Đang dùng</span>
            : <span className="cfg-pill cfg-pill--neutral cfg-status-tag">Đã ngưng</span>,
        },
      ]}
      renderForm={(p) => (
        <ZoneForm
          saving={p.saving}
          item={p.item}
          onsave={(d) => { p.onSave(d); refreshZones(); }}
          oncancel={p.onCancel}
          onDelete={p.onDelete}
          deleting={p.deleting}
        />
      )}
    />
    )}
    </div>
  );
}
