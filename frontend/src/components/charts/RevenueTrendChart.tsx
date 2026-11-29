import { useState, useRef, useEffect, useId } from 'react';
import { useChartTooltipPosition } from './useChartTooltipPosition';

/**
 * Shared revenue + gross-profit trend chart.
 * Used consistently across Dashboard and Finance pages.
 *
 * Pattern: inline SVG with hover tooltips, invisible hit areas,
 * crosshair, and HTML overlay popup.
 */

export interface RevenueTrendChartProps {
  /** Month labels (e.g. ['T1', 'T2', … 'T12']) */
  months: string[];
  /** Revenue values — one per month */
  revenue: number[];
  /** Gross profit values — one per month */
  gross: number[];
  /** Compact formatter for y-axis labels */
  formatY?: (v: number) => string;
  /** Compact formatter for tooltip values (in "Tr" units, millions) */
  formatTooltip?: (v: number) => string;
  /** Optional: which month index is "current" — highlights that label bold */
  currentIdx?: number;
  /** Chart title shown in the header (outside this component) */
  title?: string;
  /** Custom SVG dimensions — defaults to Dashboard standard 760×280 */
  width?: number;
  height?: number;
}

/** Keep recorded losses and gains inside the same zero-based chart domain. */
export function revenueTrendDomain(revenue: number[], gross: number[]) {
  const peak = Math.max(...revenue, ...gross, 1);
  const floor = Math.min(...revenue, ...gross, 0);
  const niceSteps = [1, 2, 5, 10, 20, 25, 50, 100, 250, 500, 1000];
  const step = niceSteps.find(value => value * 4 >= peak - floor) ?? 1000;
  return { min: Math.floor(floor / step) * step, max: Math.ceil(peak / step) * step || step };
}

/** The font size every in-SVG value label renders at. */
export const VALUE_LABEL_FONT_PX = 11;

/** SIL-1410 — minimum baseline gap between the revenue and gross value labels
 *  of one point. 11px bold glyphs need ≈11px of baseline separation to never
 *  touch; 15 keeps air. Exported as THE pair-gap seam so the pin computes with
 *  the same number. */
export const LABEL_PAIR_MIN_GAP_PX = 15;

/** SIL-1360 — measured advance of the bold data-font label strings at 11px:
 *  VND marks like '-27.254.642 ₫' average ≈0.51em per character (77.6px over
 *  14 chars, measured live @390). The estimate is deliberately generous
 *  (0.55em): estimate > real means the clamp keeps a wider berth — it can
 *  never re-create the overlap the estimate guards against. */
const VALUE_LABEL_ADVANCE_EM = 0.55;

/** Estimated rendered width of an in-SVG value label (bold data font).
 *  Exported as THE width-budget seam: the SIL-1360 geometry pin computes its
 *  label boxes with this same estimator, so code and test cannot drift. */
export function valueLabelWidth(text: string, fontSizePx: number = VALUE_LABEL_FONT_PX): number {
  return text.length * fontSizePx * VALUE_LABEL_ADVANCE_EM;
}

/** Narrow canvases cannot hold a full-bleed VND mark edge to edge (SIL-1360):
 *  at 390/360 the QA repro measured '157.800.000 ₫'-class marks ON the y-axis
 *  captions at the left edge (overlap −28.8px against '-30tr₫') and past the
 *  viewport at the right edge (394.7px in a 390px window). */
const LABEL_CLAMP_MAX_W = 640;

export function RevenueTrendChart({
  months,
  revenue,
  gross,
  formatY,
  formatTooltip,
  currentIdx,
  title,
  width: initialW = 760,
  height: initialH = 280,
}: RevenueTrendChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [dimensions, setDimensions] = useState({ width: initialW, height: initialH });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const resizeObserver = new ResizeObserver((entries) => {
      if (!entries || entries.length === 0) return;
      const { width, height } = entries[0].contentRect;
      if (width > 0 && height > 0) {
        setDimensions({ width, height });
      }
    });

    resizeObserver.observe(el);
    return () => {
      resizeObserver.disconnect();
    };
  }, []);

  const W = dimensions.width;
  const H = dimensions.height;
  const chartTitleId = useId();
  const chartDescriptionId = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const activeIdx = hoverIdx;

  const mL = 46, mR = 18, mT = 14, mB = 30;
  const pW = W - mL - mR, pH = H - mT - mB;

  const { min: yMin, max: yMax } = revenueTrendDomain(revenue, gross);
  const ySpan = yMax - yMin;

  const X = (i: number) => mL + pW * (i / Math.max(1, revenue.length - 1));
  const Y = (v: number) => mT + pH * (1 - (v - yMin) / ySpan);

  const path = (arr: number[]) =>
    arr.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1)).join(' ');

  const areaPath = (arr: number[]) =>
    path(arr) + ` L ${X(arr.length - 1)} ${Y(0)} L ${X(0)} ${Y(0)} Z`;

  const gridValues = Array.from({ length: 5 }, (_, index) => yMin + ySpan * index / 4);

  const ax = activeIdx !== null ? X(activeIdx) : 0;
  const ay = activeIdx !== null ? Y(revenue[activeIdx] || 0) : 0;
  const ayGp = activeIdx !== null ? Y(gross[activeIdx] || 0) : 0;
  useChartTooltipPosition({
    isOpen: activeIdx !== null, containerRef, tooltipRef, anchorX: ax, anchorY: Math.min(ay, ayGp),
    chartWidth: W, chartHeight: H, alignment: activeIdx === 0 ? 'start' : activeIdx === months.length - 1 ? 'end' : 'center',
  });

  // Default formatters (in millions). Precision scales with magnitude so two
  // different grid lines can never share one rounded caption ("1tr₫" twice):
  // quarter-ticks of a 2.2tr axis used to all collapse through Math.round.
  const yDecimals = ySpan < 1 ? 2 : ySpan < 10 ? 1 : 0;
  const fmtY = formatY ?? ((v: number) => {
    if (v === 0) return '0';
    const fixed = v.toFixed(yDecimals);
    return fixed.endsWith(',00') || fixed.includes('.')
      ? fixed.replace('.', ',').replace(/,?0+$/, '')
      : fixed;
  });
  // The chart's own default mark: vi decimal comma at the 'Tr' unit.
  const fmtTipDefault = (v: number) => `${v.toFixed(1).replace('.', ',')} Tr`;
  const fmtTip = formatTooltip ?? fmtTipDefault;
  // SIL-1360 — value-label layer only (chart data untouched): narrow canvases
  // mark compactly — the same business value at the chart's own 'Tr' unit.
  // SIL-1410 — the text-safe clamp applies at EVERY width, so a wide-canvas
  // edge month can neither sit on the y-axis captions (left edge) nor
  // overhang the canvas (right edge). The tooltip and the <desc> keep fmtTip
  // at every width, so the exact business amounts stay on the surface.
  const fmtLabel = W < LABEL_CLAMP_MAX_W ? fmtTipDefault : fmtTip;
  const labelX = (i: number) => {
    const x = X(i);
    // One shared center for the revenue/gross pair of a month, sized to the
    // wider mark, so the two labels of a point stay aligned on it.
    const half = Math.max(
      valueLabelWidth(fmtLabel(revenue[i] ?? 0)),
      valueLabelWidth(fmtLabel(gross[i] ?? 0)),
    ) / 2;
    return Math.min(Math.max(x, mL + half), W - 2 - half);
  };
  const chartTitle = title ?? 'Xu hướng doanh thu và lợi nhuận gộp';
  const lastIndex = Math.max(0, Math.min(months.length, revenue.length, gross.length) - 1);

  // A slice with no months renders an explicit empty state instead of bare
  // gridlines (SIL-1265).
  if (months.length === 0) {
    return (
      <div
        role="status"
        style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#56655C', fontSize: '13px' }}
      >
        Chưa có số liệu theo tháng
      </div>
    );
  }

  // Value labels mark the current month, and every point when the slice is a
  // single month (a one-month line path is a zero-length segment that would
  // otherwise be invisible).
  const labeledIdx = new Set<number>(months.map((_, i) => i).filter(i =>
    months.length === 1 || i === currentIdx));

  const chartDescription = months.length > 0
    ? `${months.length} kỳ. Kỳ gần nhất ${months[lastIndex]}: doanh thu ${fmtTip(revenue[lastIndex] || 0)}, lợi nhuận gộp ${fmtTip(gross[lastIndex] || 0)}.`
    : 'Chưa có dữ liệu xu hướng.';

  return (
    <div
      ref={containerRef}
      style={{ position: 'relative', width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }}
      onMouseLeave={() => setHoverIdx(null)}
    >
      <svg
        role="img"
        aria-labelledby={`${chartTitleId} ${chartDescriptionId}`}
        viewBox={`0 0 ${W} ${H}`}
        xmlns="http://www.w3.org/2000/svg"
        style={{ display: 'block', width: '100%', height: '100%', overflow: 'visible', flex: 1 }}
      >
        <title id={chartTitleId}>{chartTitle}</title>
        <desc id={chartDescriptionId}>{chartDescription}</desc>

        {/* Y-axis grid lines + labels */}
        {gridValues.map((v, i) => (
          <g key={i}>
            <line x1={mL} y1={Y(v)} x2={W - mR} y2={Y(v)} stroke="#EEF1EF" strokeWidth="1" />
            <text x={mL - 10} y={Y(v) + 3.5} textAnchor="end" fontFamily="var(--font-data)" fill="#56655C">
              {v === 0
                ? <tspan fontSize="11">0</tspan>
                : <><tspan fontSize="11">{fmtY(v)}</tspan><tspan fontSize="11">tr₫</tspan></>
              }
            </text>
          </g>
        ))}

        {/* X-axis month labels */}
        {months.map((m, i) => (
          <text key={i} x={X(i)} y={H - 10} textAnchor="middle" fontFamily="var(--font-data)" fontSize="11"
                fill={i === activeIdx ? '#005A2D' : i === currentIdx ? '#005A2D' : '#8A988F'}
                fontWeight={i === activeIdx || i === currentIdx ? '700' : '400'}>
            {m}
          </text>
        ))}

        {/* Revenue area fill */}
        <path d={areaPath(revenue)} fill="#005A2D" opacity={0.08} />

        {/* Gross profit line — house info token (graphic, not text) */}
        <path d={path(gross)} fill="none" stroke="var(--info)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />

        {/* Revenue line (on top) — className preserved for animation hooks */}
        <path className="wf-rev-line" d={path(revenue)} fill="none" stroke="#005A2D" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />

        {/* Point markers — a single-month slice has zero-length paths, so the
            data itself must be drawn as points (SIL-1265) */}
        {months.map((_, i) => (
          <circle key={`rev-${i}`} cx={X(i)} cy={Y(revenue[i] ?? 0)} r="3.5" fill="#fff" stroke="#005A2D" strokeWidth="2" pointerEvents="none" />
        ))}
        {months.map((_, i) => (
          <circle key={`gp-${i}`} cx={X(i)} cy={Y(gross[i] ?? 0)} r="3" fill="#fff" stroke="var(--info)" strokeWidth="2" pointerEvents="none" />
        ))}

        {/* Value labels on the current month (and every point of a single-month
            slice). SIL-1410 — the pair keeps a minimum baseline gap: revenue
            rides above its mark and gross below, and when the marks sit inside
            the collision band the two baselines are pushed apart around the
            pair's midpoint instead of printing one label on the other. */}
        {months.map((_, i) => {
          if (!labeledIdx.has(i)) return null;
          const revenueValue = revenue[i];
          const grossValue = gross[i];
          const revenueY = Y(revenueValue ?? 0) - 9;
          const grossY = Y(grossValue ?? 0) + 16;
          const collide =
            revenueValue !== undefined && grossValue !== undefined && grossY - revenueY < LABEL_PAIR_MIN_GAP_PX;
          const mid = (revenueY + grossY) / 2;
          return (
            <g key={`value-labels-${i}`}>
              {revenueValue !== undefined && (
                <text x={labelX(i)} y={collide ? mid - LABEL_PAIR_MIN_GAP_PX / 2 : revenueY} textAnchor="middle" fontFamily="var(--font-data)" fontSize={VALUE_LABEL_FONT_PX} fontWeight="700" fill="#005A2D" pointerEvents="none">
                  {fmtLabel(revenueValue)}
                </text>
              )}
              {grossValue !== undefined && (
                <text x={labelX(i)} y={collide ? mid + LABEL_PAIR_MIN_GAP_PX / 2 : grossY} textAnchor="middle" fontFamily="var(--font-data)" fontSize={VALUE_LABEL_FONT_PX} fontWeight="700" fill="var(--info-text)" pointerEvents="none">
                  {fmtLabel(grossValue)}
                </text>
              )}
            </g>
          );
        })}

        {/* Hover crosshair + dots */}
        {activeIdx !== null && (
          <>
            <line x1={ax} y1={mT} x2={ax} y2={mT + pH} stroke="#005A2D" strokeWidth="1" strokeDasharray="3 4" opacity={0.45} />
            <circle cx={ax} cy={ayGp} r="3.5" fill="#fff" stroke="var(--info)" strokeWidth="2" />
            <circle cx={ax} cy={ay} r="4" fill="#fff" stroke="#005A2D" strokeWidth="2.6" />
          </>
        )}

        {/* Invisible hit areas — one per month column */}
        {months.map((_, i) => {
          const cx = X(i);
          const left  = i === 0 ? mL : (X(i - 1) + cx) / 2;
          const right = i === months.length - 1 ? W - mR : (cx + X(i + 1)) / 2;
          return (
            <rect
              key={i}
              x={left}
              y={mT}
              width={right - left}
              height={pH}
              fill="transparent"
              style={{ cursor: 'crosshair' }}
              onMouseEnter={() => setHoverIdx(i)}
            />
          );
        })}
      </svg>
      {/* Traveler dot — targeted by useDashboardAnimations via DOM query */}
      <div className="wf-chart-traveler" style={{ position: 'absolute', width: 7, height: 7, background: '#005A2D', borderRadius: '50%', left: -3.5, top: -3.5, opacity: 0, pointerEvents: 'none', zIndex: 5 }} />

      {/* HTML tooltip overlay */}
      {activeIdx !== null && (
        <div
          ref={tooltipRef}
          data-chart-tooltip=""
          style={{
            position: 'absolute',
            left: 'var(--chart-tooltip-left, 0px)',
            top: 'var(--chart-tooltip-top, 0px)',
            background: 'var(--surface)',
            borderRadius: '8px',
            border: '1px solid #E2E8E5',
            padding: '10px 14px',
            pointerEvents: 'none',
            width: 'max-content',
            minWidth: 'var(--chart-tooltip-min-width, 192px)',
            maxWidth: 'var(--chart-tooltip-max-width, calc(100% - 8px))',
            zIndex: 10,
          }}
        >
          <div style={{ textAlign: 'center', fontFamily: 'var(--font-data)', fontSize: '12px', fontWeight: 600, color: '#56655C', marginBottom: '8px' }}>
            {months[activeIdx]}
          </div>
          <div style={{ height: 1, background: '#EEF1EF', margin: '0 -14px 8px -14px' }} />
          <div style={{ display: 'flex', flexWrap: 'wrap', columnGap: '12px', rowGap: 'var(--space-xs)', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontFamily: 'var(--font-data)', fontSize: '12px', color: '#56655C', whiteSpace: 'nowrap' }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#005A2D' }} />
              Doanh thu
            </div>
            <div style={{ fontFamily: 'var(--font-data)', fontSize: '12.5px', fontWeight: 700, color: '#005A2D', whiteSpace: 'nowrap' }}>
              {fmtTip(revenue[activeIdx] || 0)}
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', columnGap: '12px', rowGap: 'var(--space-xs)', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontFamily: 'var(--font-data)', fontSize: '12px', color: '#56655C', whiteSpace: 'nowrap' }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--info)' }} />
              LN gộp
            </div>
            <div style={{ fontFamily: 'var(--font-data)', fontSize: '12.5px', fontWeight: 700, color: 'var(--info-text)', whiteSpace: 'nowrap' }}>
              {fmtTip(gross[activeIdx] || 0)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
