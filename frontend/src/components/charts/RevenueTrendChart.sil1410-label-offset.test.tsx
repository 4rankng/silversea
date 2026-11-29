import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  LABEL_PAIR_MIN_GAP_PX,
  RevenueTrendChart,
  VALUE_LABEL_FONT_PX,
  valueLabelWidth,
} from './RevenueTrendChart';

// SIL-1410 — value-label layer (QA build 134baa67): the pair '185,5 Tr' /
// '181,9 Tr' printed one label on top of the other whenever the two marks sat
// inside the collision band (the 'revenue above / gross below' lanes cross at
// a ≈25px mark gap), and a wide-canvas edge month printed its marks over the
// y-axis captions / past the canvas because the text-safe clamp was
// narrow-only. Pins: the pair keeps LABEL_PAIR_MIN_GAP_PX of baseline air
// centered on the pair, and edge months clamp into the text-safe band at
// EVERY width.

const mL = 46, mR = 18;
/** The y-axis caption band: end-anchored at x = mL − 10. */
const CAPTION_BAND_END = mL - 10;

interface LabelBox { text: string; x: number; y: number; left: number; right: number }

function valueLabels(width: number, months: string[], revenue: number[], gross: number[], currentIdx: number): LabelBox[] {
  const html = renderToStaticMarkup(createElement(RevenueTrendChart, {
    width, height: 240, months, revenue, gross, currentIdx,
  }));
  const svg = new DOMParser().parseFromString(html, 'text/html').querySelector('svg')!;
  return Array.from(svg.querySelectorAll('text'))
    .map((t) => ({ text: t.textContent!.trim(), x: Number(t.getAttribute('x')), y: Number(t.getAttribute('y')), anchor: t.getAttribute('text-anchor') }))
    // Value marks only: centered text carrying a 'Tr' amount (the y-captions
    // are end-anchored and the month labels carry no unit).
    .filter((t) => t.anchor === 'middle' && /Tr$/.test(t.text))
    .map(({ text, x, y }) => ({
      text, x, y,
      left: x - valueLabelWidth(text, VALUE_LABEL_FONT_PX) / 2,
      right: x + valueLabelWidth(text, VALUE_LABEL_FONT_PX) / 2,
    }));
}

describe('SIL-1410 — value-label offset: pair collision floor and edge clamp', () => {
  it('pushes the pair apart around its midpoint when the marks sit in the collision band', () => {
    // Gross above revenue by ≈21 Tr at a 200Tr domain: the old lanes
    // (revenue Y−9, gross Y+16) printed the two 11px marks ≈4px apart — the
    // QA '185,5Tr/181,9Tr đè lên nhau' repro class.
    const html = renderToStaticMarkup(createElement(RevenueTrendChart, {
      width: 760, height: 240, months: ['T11'], revenue: [163.9], gross: [185.5], currentIdx: 0,
    }));
    const svg = new DOMParser().parseFromString(html, 'text/html').querySelector('svg')!;
    const texts = Array.from(svg.querySelectorAll('text'));
    const revenueLabel = texts.find((t) => t.textContent?.trim() === '163,9 Tr')!;
    const grossLabel = texts.find((t) => t.textContent?.trim() === '185,5 Tr')!;
    const revenueY = Number(revenueLabel.getAttribute('y'));
    const grossY = Number(grossLabel.getAttribute('y'));
    // The floor engages: the pair ends exactly LABEL_PAIR_MIN_GAP_PX apart.
    expect(grossY - revenueY).toBeCloseTo(LABEL_PAIR_MIN_GAP_PX, 5);
    // Centered on the pair's own lane midpoint: the label pair keeps the
    // lanes' bias (−9 above the revenue mark, +16 below the gross mark).
    const marks = Array.from(svg.querySelectorAll('circle')).map((c) => Number(c.getAttribute('cy')));
    expect(marks).toHaveLength(2);
    expect((revenueY + grossY) / 2).toBeCloseTo((marks[0] + marks[1]) / 2 + (-9 + 16) / 2, 5);
  });

  it('a comfortable pair keeps its lanes with no adjustment', () => {
    // Revenue 185,5 vs gross 181,9 (the QA pair): lanes are 25px + mark gap
    // apart by construction, so the collision floor must not move them.
    const labels = valueLabels(760, ['T11'], [185.5], [181.9], 0);
    const revenueLabel = labels.find((l) => l.text === '185,5 Tr')!;
    const grossLabel = labels.find((l) => l.text === '181,9 Tr')!;
    expect(grossLabel.y - revenueLabel.y).toBeGreaterThanOrEqual(25);
    expect(revenueLabel.y).toBeLessThan(grossLabel.y);
  });

  it('a wide-canvas edge month clamps its marks clear of the captions and the canvas', () => {
    const W = 760;
    // A single visible month maps to the left margin — the pre-SIL-1410 QA
    // geometry where the pair printed over the y-axis captions.
    const labels = valueLabels(W, ['T11'], [185.5], [181.9], 0);
    expect(labels).toHaveLength(2);
    for (const label of labels) {
      expect(label.left, `${label.text} must not enter the y-caption band`).toBeGreaterThanOrEqual(CAPTION_BAND_END + 4);
      expect(label.right, `${label.text} must not overhang the canvas`).toBeLessThanOrEqual(W - 2);
    }
    // Shared center sized to the wider mark — clamped at the text-safe band.
    const half = valueLabelWidth('185,5 Tr', VALUE_LABEL_FONT_PX) / 2;
    for (const label of labels) expect(label.x).toBeCloseTo(mL + half, 5);
    expect(labels[0].x).toBe(labels[1].x);
  });
});
