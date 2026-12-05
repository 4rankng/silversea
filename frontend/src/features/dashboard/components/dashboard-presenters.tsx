import type { DashboardDecisionKind, DashboardDecisionSeverity } from '@tingting/shared';
import type { AssetIconName } from '../../../components/AssetIcon';
import { Money } from '../../../components/shared/Money';
import { formatNumber } from '../../../lib/format';

export const greeting = () => {
  const hour = new Date().getHours();
  if (hour < 12) return 'Chào buổi sáng';
  if (hour < 18) return 'Chào buổi chiều';
  return 'Chào buổi tối';
};

export const runningSum = (values: number[]): number[] => {
  let total = 0;
  return values.map((value) => (total += value));
};

/** SIL-1314 — bảng 'Tình trạng đội xe': 'Chuyến đang chạy' đếm CHUYẾN (nhãn
 *  không còn ghi phạm vi — parenthetical SIL-1343/1344 gỡ 2026-12-05), còn
 *  'Sẵn sàng' và 'Tỷ lệ sử dụng'
 *  phải nói trên ĐẦU KÉO — tử/mẫu dùng số đầu kéo đang chạy thật (distinct
 *  truckId của chuyến sống). Lấy số chuyến chia cho tổng đầu kéo từng cho ra
 *  'Tỷ lệ sử dụng 194%' và 'Sẵn sàng 0' với 95 chuyến / 49 đầu kéo. */
export function fleetBoardStats(
  fleetStatus: Record<string, number> | undefined,
  inTransitTrips: number,
  runningTrucks: number,
  totalTrucks: number | undefined,
  totalDrivers: number | undefined,
) {
  const totalActive = fleetStatus?.ACTIVE ?? 0;
  const maintenance = fleetStatus?.MAINTENANCE ?? 0;
  const idle = fleetStatus?.INACTIVE ?? 0;
  const total = totalTrucks ?? 0;
  const ready = Math.max(0, totalActive - runningTrucks);
  const utilizable = total - maintenance;
  const utilization = utilizable > 0 ? (runningTrucks / utilizable) * 100 : null;
  return { ready, inTransit: inTransitTrips, runningTrucks, maintenance, idle, total, drivers: totalDrivers ?? 0, utilization };
}

/* SIL-1412 (id 1812) supersession 2026-11-29: DeltaPill (the KPI card's MoM
   trend chip) retired with the .wf-kpis card strip — the shared SummaryRail
   KPI band is label-over-value with no chip face. The honest-comparison math
   stays in features/dashboard/utils monthlyChange, still spoken by the
   dashboard header line. */

const DECISION_ICONS: Record<DashboardDecisionKind, AssetIconName> = {
  receivables: 'receivables', dispatch: 'dispatch', renewal: 'schedule', fuel: 'fuel',
  'trip-lock': 'checklist', 'trip-data': 'document', 'profit-close': 'profit', 'all-clear': 'paid',
};

export function decisionIcon(kind: DashboardDecisionKind): AssetIconName {
  return DECISION_ICONS[kind] ?? 'alert';
}

export function severityLabel(severity: DashboardDecisionSeverity): string {
  if (severity === 'critical') return 'Gấp';
  if (severity === 'warning') return 'Cần xử lý';
  if (severity === 'success') return 'Ổn';
  return 'Theo dõi';
}

export interface CostBreakdownItem {
  name: string;
  value: number | null;
  pct: number | null;
  color: string;
}

export function CostBreakdown({ items, total, complete = true }: {
  items: CostBreakdownItem[]; total: number | null; complete?: boolean;
}) {
  const distribution = complete && total !== null && total > 0
    && items.every(item => item.value !== null && item.value >= 0 && item.pct !== null);
  const summary = items.map(item => `${item.name} ${item.pct}%`).join(', ');
  const notice = total === null ? 'Chưa có báo cáo chi phí trong kỳ.'
    : !complete ? 'Chưa đủ dữ liệu để phân loại toàn bộ chi phí.'
      : items.length === 0 ? 'Không có chi phí đã ghi nhận trong kỳ.'
        : !distribution ? 'Có điều chỉnh có dấu; các khoản được trình bày theo giá trị.' : null;

  return (
    <div className="wf-cost-breakdown">
      <div className="wf-cost-summary">
        <span className="wf-cost-summary__label">Tổng chi phí đã ghi nhận</span>
        <strong className="wf-cost-summary__value">{total === null ? '—' : <Money value={total} />}</strong>
        <span className="wf-cost-summary__meta">{items.length} nhóm chi phí{distribution ? ' · 100%' : ''}</span>
      </div>
      {notice && <p>{notice}</p>}
      {distribution && <div className="wf-cost-stack" role="img" aria-label={`Cơ cấu chi phí: ${summary}`}>
        {items.map(item => <span key={item.name} className="wf-cost-stack__segment" style={{ background: item.color, flexGrow: item.pct! }} />)}
      </div>}
      <div className="wf-cost-list" role="list">
        {items.map(item => <div key={item.name} className="wf-cost-row" role="listitem"
          aria-label={item.value === null ? `${item.name}: chưa có dữ liệu` : `${item.name}: ${formatNumber(item.value)} đồng${distribution ? `, ${item.pct}%` : ''}`}>
          <div className="wf-cost-row__heading">
            <span className="wf-cost-row__name"><span className="wf-cost-row__swatch" style={{ background: item.color }} />{item.name}</span>
            <span className="wf-cost-row__amount">{item.value === null ? '—' : <Money value={item.value} />}</span>
            <span className="wf-cost-row__pct">{distribution ? `${item.pct}%` : '—'}</span>
          </div>
          {distribution && <div className="wf-cost-row__track" aria-hidden="true">
            <span style={{ background: item.color, width: `${item.pct}%` }} />
          </div>}
        </div>)}
      </div>
    </div>
  );
}
