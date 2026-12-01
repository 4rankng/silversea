import { useId, useMemo, useState } from 'react';
import { usePageAnimations } from '../../hooks/animations';
import { UuiSelectField } from '../../design-system';
import { InlineForm } from '../../components/config/InlineForm';
import { FormActions } from '../../components/config/FormActions';
import { Field } from '../../components/config/Field';
import { CrudTable } from '../../components/config/CrudTable';
import { Alert } from '../../components/shared/Alert';
import { useAllCustomers, useRoutesDropdown } from '../../hooks/useCatalogQueries';
import { CONFIG, identityLabels } from '@tingting/shared';
import type { FreightRateTermRow } from '../../api/pricingClient';
import { DateInput } from '../../design-system/forms/DateInput';
import { formatNumber, formatMoney, businessDateISO, formatDate } from '../../lib/format';
import './FreightRateTermsConfigPage.css';

const fmtShare = (v: string) => formatNumber(Number(v), { decimals: 2 });

function renderThreshold(r: FreightRateTermRow) {
  if (r.surchargeThresholdPct != null) {
    return <span style={{ color: 'var(--info-text)' }}>{fmtShare(r.surchargeThresholdPct)}%</span>;
  }
  if (r.surchargeThresholdAbs != null) {
    return <span className="data-token" style={{ color: 'var(--info-text)' }}>{formatMoney(Number(r.surchargeThresholdAbs))} ₫/lít</span>;
  }
  if ((r as { surchargeThresholdMode?: string }).surchargeThresholdMode === 'UNSET') {
    // Distinct from NONE (criterion 3): "chưa chốt" must never share the
    // generic "—" glyph with "đã chốt không áp ngưỡng".
    return <span style={{ color: 'var(--ink-3)' }}>Chưa chốt</span>;
  }
  return <span style={{ color: 'var(--ink-3)' }}>Không áp ngưỡng (đã chốt)</span>;
}

type ThresholdMode = 'pct' | 'abs' | 'none' | 'unset' | '';

function thresholdModeOf(item?: FreightRateTermRow): ThresholdMode {
  if (!item) return '';
  if (item?.surchargeThresholdPct != null) return 'pct';
  if (item?.surchargeThresholdAbs != null) return 'abs';
  if ((item as { surchargeThresholdMode?: string }).surchargeThresholdMode === 'UNSET') return 'unset';
  return 'none';
}

function FreightRateTermsForm({ saving, item, onsave, oncancel, onDelete, deleting }: {
  saving: boolean;
  item?: FreightRateTermRow;
  onsave: (d: Record<string, unknown>) => void;
  oncancel: () => void;
  onDelete?: () => Promise<void>;
  deleting?: boolean;
}) {
  const customersQuery = useAllCustomers();
  const routesQuery = useRoutesDropdown();
  const { data: customers = [], isError: customersError, isLoading: customersLoading, refetch: refetchCustomers } = customersQuery;
  const { data: routes = [], isError: routesError, isLoading: routesLoading, refetch: refetchRoutes } = routesQuery;
  const radioName = useId();
  // SIL-1511 — picker options carry the SAME identity label law as the grid
  // and the quote diagnostics (operational name + same-name disambiguation).
  const customerLabels = useMemo(() => identityLabels(customers), [customers]);
  const routeLabels = useMemo(() => identityLabels(routes), [routes]);

  const [customerId, setCustomerId] = useState(String(item?.customerId ?? ''));
  const [routeId, setRouteId] = useState(String(item?.routeId ?? ''));
  const [effectiveDate, setEffectiveDate] = useState(() => item?.effectiveDate ?? businessDateISO());
  const [sharePct, setSharePct] = useState(item?.sharePct ?? '');
  const [billingKm, setBillingKm] = useState(item?.billingKmOneWay != null ? String(item.billingKmOneWay) : '');
  const [baseFuelPrice, setBaseFuelPrice] = useState(item?.baseFuelPrice ?? '');
  const [lagDays, setLagDays] = useState(item?.fuelLagDays != null ? String(item.fuelLagDays) : '');
  const [lagConfirmed, setLagConfirmed] = useState(item?.fuelLagConfirmed ?? false);
  const initialMode = thresholdModeOf(item);
  const [thresholdMode, setThresholdMode] = useState<ThresholdMode>(initialMode);
  const [thresholdPct, setThresholdPct] = useState(item?.surchargeThresholdPct ?? '');
  const [thresholdAbs, setThresholdAbs] = useState<number | ''>(item?.surchargeThresholdAbs != null && item.surchargeThresholdAbs !== '' ? Number(item.surchargeThresholdAbs) : '');

  const modePct = thresholdMode === 'pct';
  const modeAbs = thresholdMode === 'abs';

  const canSave = Boolean(customerId)
    && Boolean(routeId)
    && Boolean(effectiveDate)
    && Boolean(billingKm.trim())
    && Number(billingKm) > 0
    && Boolean(baseFuelPrice.trim())
    && Number(baseFuelPrice) > 0
    && lagDays.trim() !== ''
    && Number.isInteger(Number(lagDays))
    && Number(lagDays) >= 0
    && thresholdMode !== ''
    && (!modePct || Number(thresholdPct) > 0)
    && (!modeAbs || (thresholdAbs !== '' && thresholdAbs > 0));

  return (
    <InlineForm colSpan={8}>
      {customersError && (
        <div style={{ flex: '1 1 100%', marginBottom: 8 }}>
          <Alert
            variant="error"
            style="soft"
            action={
              <button type="button" className="btn btn--sm" onClick={() => void refetchCustomers()}>
                Thử lại
              </button>
            }
          >
            Không thể tải danh sách khách hàng.
          </Alert>
        </div>
      )}
      {routesError && (
        <div style={{ flex: '1 1 100%', marginBottom: 8 }}>
          <Alert
            variant="error"
            style="soft"
            action={
              <button type="button" className="btn btn--sm" onClick={() => void refetchRoutes()}>
                Thử lại
              </button>
            }
          >
            Không thể tải danh mục tuyến đường.
          </Alert>
        </div>
      )}
      <div style={{ flex: 1, minWidth: 200 }}>
        <UuiSelectField
          label="Khách hàng"
          value={customerId}
          onChange={e => setCustomerId(e.target.value)}
          disabled={customersLoading || customersError}
          options={[
            {
              value: '',
              label: customersError
                ? 'Lỗi tải khách hàng — thử lại'
                : customersLoading
                ? 'Đang tải khách hàng…'
                : '— Chọn khách hàng —',
            },
            ...customers.map(c => ({ value: String(c.id), label: customerLabels.get(c.id) ?? c.name })),
          ]}
        />
      </div>
      <div style={{ flex: 1, minWidth: 200 }}>
        <UuiSelectField
          label="Tuyến"
          value={routeId}
          onChange={e => setRouteId(e.target.value)}
          disabled={routesLoading || routesError}
          options={[
            {
              value: '',
              label: routesError
                ? 'Lỗi tải danh mục tuyến đường — thử lại'
                : routesLoading
                ? 'Đang tải danh mục tuyến đường…'
                : '— Chọn tuyến —',
            },
            ...routes.map(r => ({ value: String(r.id), label: routeLabels.get(r.id) ?? r.name })),
          ]}
        />
      </div>
      <div style={{ flex: 1, minWidth: 120 }}>
        <Field label="% chia sẻ">
          <input
            className="input"
            type="number"
            min="0"
            max="100"
            step="0.5"
            value={sharePct}
            onChange={e => setSharePct(e.target.value)}
          />
        </Field>
      </div>
      <div style={{ flex: 1, minWidth: 160 }}>
        <Field label="Ngày hiệu lực">
          <DateInput
            className="input"
            required
            value={effectiveDate}
            onChange={setEffectiveDate}
            disabled={saving}
          />
        </Field>
      </div>
      <div style={{ flex: 1, minWidth: 120 }}>
        <Field label="Km một chiều">
          <input
            className="input"
            type="number"
            min="0"
            step="1"
            value={billingKm}
            onChange={e => setBillingKm(e.target.value)}
          />
        </Field>
      </div>
      <div style={{ flex: 1, minWidth: 150 }}>
        <Field label="Giá dầu mốc (₫/lít)">
          <input
            className="input"
            type="number"
            min="0"
            step="0.0001"
            value={baseFuelPrice}
            onChange={e => setBaseFuelPrice(e.target.value)}
          />
        </Field>
      </div>
      <div style={{ flex: 1, minWidth: 110 }}>
        <Field label="Trễ ngày (lag)">
          <input
            className="input"
            type="number"
            min="0"
            step="1"
            value={lagDays}
            required
            onChange={e => setLagDays(e.target.value)}
          />
          <label style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 12, marginTop: 2 }}>
            <input
              type="checkbox"
              aria-label="Lag đã chốt với khách"
              checked={lagConfirmed}
              onChange={e => setLagConfirmed(e.target.checked)}
            />
            Đã chốt
          </label>
          {!lagConfirmed && (
            <small style={{ color: 'var(--ink-3)' }}>Chưa chốt → engine không tự áp giá dầu kỳ mới.</small>
          )}
        </Field>
      </div>
      <fieldset className="freight-terms-threshold">
        <legend>Ngưỡng kích hoạt điều chỉnh</legend>
        <div className="freight-terms-threshold__choices" role="radiogroup" aria-label="Chọn dạng ngưỡng">
          <label>
            <input type="radio" name={radioName} aria-label="Ngưỡng theo tỷ lệ phần trăm" required checked={modePct} onChange={() => setThresholdMode('pct')} />
            Tỷ lệ %
          </label>
          <input className="input" type="number" aria-label="Giá trị ngưỡng phần trăm" placeholder="%" min="0.01" step="any" required={modePct} value={thresholdPct} onChange={e => setThresholdPct(e.target.value)} disabled={!modePct} />
          <label>
            <input type="radio" name={radioName} aria-label="Ngưỡng theo số tiền" checked={modeAbs} onChange={() => setThresholdMode('abs')} />
            ₫/lít
          </label>
          <input className="input" type="number" aria-label="Giá trị ngưỡng ₫ trên lít" placeholder="₫/lít" min="1" step="any" required={modeAbs} value={thresholdAbs} onChange={e => setThresholdAbs(e.target.value === '' ? '' : Number(e.target.value))} disabled={!modeAbs} />
          <label className="freight-terms-threshold__none">
            <input type="radio" name={radioName} aria-label="Không áp dụng ngưỡng" checked={thresholdMode === 'none'} onChange={() => setThresholdMode('none')} />
            Không áp dụng (đã chốt)
          </label>
          <label className="freight-terms-threshold__none">
            <input type="radio" name={radioName} aria-label="Chưa chốt ngưỡng" checked={thresholdMode === 'unset'} onChange={() => setThresholdMode('unset')} />
            Chưa chốt
          </label>
        </div>
      </fieldset>
      <FormActions
        saving={saving}
        isedit={!!item}
        oncancel={oncancel}
        ondelete={onDelete}
        deleting={deleting}
        onsave={() => {
          if (!canSave) return;
          onsave({
            customerId: Number(customerId),
            routeId: Number(routeId),
            effectiveDate,
            sharePct: sharePct === '' ? 0 : Number(sharePct),
            billingKmOneWay: Number(billingKm),
            baseFuelPrice: baseFuelPrice,
            fuelLagDays: Number(lagDays),
            fuelLagConfirmed: lagConfirmed,
            surchargeThresholdMode: modePct ? 'PCT' : modeAbs ? 'ABS' : thresholdMode === 'none' ? 'NONE' : 'UNSET',
            // Always send BOTH threshold keys: the CRUD merge-on-update treats
            // undefined as "keep current", so a row switched to "Không áp
            // dụng" must carry explicit nulls to clear the stored mode.
            surchargeThresholdPct: modePct ? Number(thresholdPct) : null,
            surchargeThresholdAbs: modeAbs ? (thresholdAbs === '' ? null : thresholdAbs) : null,
          });
        }}
      />
    </InlineForm>
  );
}

export default function FreightRateTermsConfigPage() {
  const { rootRef: pageRef } = usePageAnimations({ ready: true, selectors: ['.cfg-row'] });
  const { data: customers = [] } = useAllCustomers();
  const { data: routes = [] } = useRoutesDropdown();
  // SIL-1511 — grid identity labels = picker identity labels (one law).
  const customerNames = useMemo(() => identityLabels(customers), [customers]);
  const routeNames = useMemo(() => identityLabels(routes), [routes]);
  return (
    <div ref={pageRef}>
      <CrudTable<FreightRateTermRow>
        title="Điều khoản cước theo tuyến"
        description="Điều khoản hợp đồng theo khách hàng × tuyến — tham số cho động cơ tính cước tự động"
        endpoint={CONFIG.FREIGHT_RATE_TERMS}
        colSpan={8}
        pageSlug="freight-rate-terms"
        emptyTitle="Chưa có điều khoản cước"
        emptyHint="Thêm điều khoản đầu tiên theo hợp đồng vận chuyển của từng khách hàng."
        sortFn={(a, b) => b.effectiveDate.localeCompare(a.effectiveDate)}
        columns={[
          { header: 'Khách hàng', render: r => customerNames.get(r.customerId) ?? '—' },
          // P2 QA sweep 28/11 (390px): the card band clips the nowrap route
          // fact to one line — the full name rides a title tooltip (SIL-466
          // precedent). Table mode keeps the 18/11 expand law untouched.
          { header: 'Tuyến', render: r => { const route = routeNames.get(r.routeId) ?? '—'; return <span title={route}>{route}</span>; } },
          { header: '% chia sẻ', className: 'num', render: r => `${fmtShare(r.sharePct)}%` },
          { header: 'Km 1 chiều', className: 'num', render: r => formatNumber(r.billingKmOneWay) },
          // SIL-1317 — đơn vị đứng ở TIÊU ĐỀ cột ('Giá dầu (đ/lít)' của trang
          // Giá dầu theo kỳ là mẫu) và giá làm tròn theo formatMoney như mọi
          // tiền VND khác — hết '17.842,5926' 4 số lẻ không đơn vị. Ô sửa
          // trong dialog giữ nguyên giá trị gốc (numeric(12,4)).
          { header: 'Giá gốc dầu F (₫/lít)', className: 'num', render: r => formatMoney(Number(r.baseFuelPrice)) },
          { header: 'Ngưỡng', render: r => renderThreshold(r) },
          // KB §5.7.4 — an unconfirmed lag is a MISSING contract term: the
          // stored provisional value stays editable in the form but the grid
          // must never present it as a (confirmed-looking) 0. NEWWEB is the
          // only seeded confirmed lag (= 1, §5.2.5).
          { header: 'Trễ (ngày)', className: 'num', render: r => r.fuelLagConfirmed ? String(r.fuelLagDays) : <span style={{ color: 'var(--ink-3)' }}>Chưa chốt</span> },
          { header: 'Ngày hiệu lực', render: r => formatDate(r.effectiveDate) },
        ]}
        renderForm={p => (
          <FreightRateTermsForm
            saving={p.saving}
            item={p.item}
            onsave={p.onSave}
            oncancel={p.onCancel}
            onDelete={p.onDelete}
            deleting={p.deleting}
          />
        )}
      />
    </div>
  );
}
