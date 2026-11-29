import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RevenueTrendChart, VALUE_LABEL_FONT_PX, valueLabelWidth } from './RevenueTrendChart';

// SIL-1360 — @390/360 the 'Doanh thu và lợi nhuận gộp theo tháng' value marks
// (FinancePage's full VND formatTooltip, e.g. '157.800.000 ₫') collided with
// the y-axis captions at the left edge (QA DOM: '-27.254.642 ₫' box 7.2..84.8
// over the caption band ending at x=36 — 28.8px INTO '-30tr₫') and overhung
// the viewport at the right edge (394.7px in a 390px window).
//
// These pins lock the label-layer remedy: on a narrow canvas the mark is
// compact (the same business value at the chart's 'Tr' unit) and clamped into
// a text-safe band — left edge past the caption band, right edge inside the
// canvas; the revenue/gross pair of a point shares one center. A wide canvas
// (the 1440 acceptance width renders ≈671px here) keeps byte-exact legacy
// geometry: fmtTip text at X(i), unclamped. Chart data (paths, points,
// labeledIdx — the SIL-1265 contract) is untouched.

const mL = 46, mR = 18;
/** The y-axis caption band: end-anchored at x = mL − 10. */
const CAPTION_BAND_END = mL - 10;

const VND = (v: number) => `${Math.round(v * 1_000_000).toLocaleString('vi-VN')} ₫`;

interface LabelBox { text: string; x: number; left: number; right: number }

function valueLabels(width: number, months: string[], revenue: number[], gross: number[], currentIdx: number): LabelBox[] {
  const html = renderToStaticMarkup(createElement(RevenueTrendChart, {
    width, height: 240, months, revenue, gross, currentIdx, formatTooltip: VND,
  }));
  const svg = new DOMParser().parseFromString(html, 'text/html').querySelector('svg')!;
  return Array.from(svg.querySelectorAll('text'))
    .map((t) => ({ text: t.textContent!.trim(), x: Number(t.getAttribute('x')), anchor: t.getAttribute('text-anchor') }))
    // Value marks only: centered text carrying an amount (the y-captions are
    // end-anchored and the month labels carry no unit).
    .filter((t) => t.anchor === 'middle' && /[₫]|Tr$/.test(t.text))
    .map(({ text, x }) => ({
      text, x,
      left: x - valueLabelWidth(text, VALUE_LABEL_FONT_PX) / 2,
      right: x + valueLabelWidth(text, VALUE_LABEL_FONT_PX) / 2,
    }));
}

describe('SIL-1360 — value marks stay clear of the y-captions and the canvas edge', () => {
  it('narrow canvas, left-edge month: compact mark, clear of the caption band', () => {
    // The 390 canvas measured 356px of svg; 330 exercises the same band.
    const labels = valueLabels(330, ['T1', 'T2'], [157.8, 154.44], [154.44, 150], 0);
    expect(labels).toHaveLength(2);
    // Compact marks — the same business value at the chart's own unit; the
    // full VND amount stays on the tooltip and <desc>.
    expect(labels.map((l) => l.text).sort()).toEqual(['154,4 Tr', '157,8 Tr']);
    for (const label of labels) {
      expect(label.left, `${label.text} must not enter the y-caption band`).toBeGreaterThanOrEqual(CAPTION_BAND_END + 4);
      expect(label.right).toBeLessThanOrEqual(330 - 2);
    }
    // The revenue/gross pair of one point shares one center.
    expect(labels[0].x).toBe(labels[1].x);
  });

  it('narrow canvas, right-edge month: no overhang past the canvas', () => {
    // The 360 canvas measured 326px of svg.
    const labels = valueLabels(326, ['T1', 'T2'], [150, 157.8], [140, 154.44], 1);
    expect(labels).toHaveLength(2);
    for (const label of labels) {
      expect(label.right, `${label.text} must not overhang the canvas`).toBeLessThanOrEqual(326 - 2);
      expect(label.left).toBeGreaterThanOrEqual(CAPTION_BAND_END + 4);
    }
    expect(labels[0].x).toBe(labels[1].x);
  });

  it('wide canvas keeps interior geometry byte-exact and clamps edge months into the text-safe band', () => {
    const W = 760;
    const months = ['T1', 'T2', 'T3'];
    // Interior month: the label center IS the point's x — the geometry the
    // 1440 acceptance width renders through.
    const interior = valueLabels(W, months, [0, 157.8, 154.44], [0, 154.44, 150], 1);
    const xMiddle = mL + (W - mL - mR) * (1 / (months.length - 1));
    for (const label of interior) expect(label.x).toBe(xMiddle);
    // SIL-1410 — an edge month on a wide canvas clamps into the same text-safe
    // band the narrow canvas uses (it used to print unclamped, over the
    // y-captions at the left edge / past the canvas at the right edge).
    const labels = valueLabels(W, months, [0, 0, 157.8], [0, 0, 154.44], 2);
    expect(labels.map((l) => l.text).sort()).toEqual(['154.440.000 ₫', '157.800.000 ₫']);
    for (const label of labels) {
      expect(label.left, `${label.text} must not enter the y-caption band`).toBeGreaterThanOrEqual(CAPTION_BAND_END + 4);
      expect(label.right, `${label.text} must not overhang the canvas`).toBeLessThanOrEqual(W - 2);
    }
    expect(labels[0].x).toBe(labels[1].x);
  });

  it('the exact business amounts survive on <desc> at every width', () => {
    const html = renderToStaticMarkup(createElement(RevenueTrendChart, {
      width: 330, height: 240, months: ['T1', 'T2'], revenue: [157.8, 154.44], gross: [154.44, 150],
      currentIdx: 0, formatTooltip: VND,
    }));
    const svg = new DOMParser().parseFromString(html, 'text/html').querySelector('svg')!;
    // <desc> reports the LAST period and keeps the full-precision amount even
    // though the narrow in-SVG mark is compact.
    const desc = svg.querySelector('desc')?.textContent ?? '';
    expect(desc).toContain('154.440.000 ₫');
    expect(desc).not.toContain('154,4 Tr');
  });
});
