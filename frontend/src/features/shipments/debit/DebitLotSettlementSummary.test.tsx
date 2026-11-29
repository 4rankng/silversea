// SIL-1412 (id 1812) — the settlement band's KPI totals strip (shared
// SummaryRail variant) and the collapsible per-lot rows: default OPEN,
// keyboard-accessible disclosure, and the strip stays visible when folded.
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { DebitLotSettlementSummary, type DebitLotSettlementEntry } from './DebitLotSettlementSummary';
import type { ShipmentDebitLotRow } from '../../../api/shipmentClient';

const entry = (shipmentId: number, receivableTotal: string | number | null, payableTotal: string | number | null): DebitLotSettlementEntry => ({
  shipmentId,
  label: `BL-${shipmentId}`,
  item: { shipmentId, billOrBookNumber: `BL-${shipmentId}`, receivableTotal, payableTotal } as ShipmentDebitLotRow,
});

describe('DebitLotSettlementSummary — KPI totals strip (SIL-1412, id 1812)', () => {
  it('totals the rendered rows in the shared KPI strip, ₫ as the only VND glyph', () => {
    render(
      <DebitLotSettlementSummary
        entries={[entry(101, '1200000', '900000'), entry(102, '300000', '500000')]}
        hideCost={false}
        showLotLabels
      />,
    );
    const strip = screen.getByRole('region', { name: 'Tóm tắt quyết toán' });
    expect(strip.className).toContain('summary-rail--kpi');
    expect(within(strip).getByText('Tổng phải thu khách')).toBeTruthy();
    expect(within(strip).getByText('Tổng phải trả')).toBeTruthy();
    expect(within(strip).getByText('Chênh lệch')).toBeTruthy();
    // Totals come from the same rows the band renders — no new query, no
    // recomputation elsewhere. Chênh lệch = thu − trả.
    expect(within(strip).getByText('1.500.000 ₫')).toBeTruthy();
    expect(within(strip).getByText('1.400.000 ₫')).toBeTruthy();
    expect(within(strip).getByText('100.000 ₫')).toBeTruthy();
    expect(strip.textContent).not.toMatch(/VND|VNĐ|đ\b/);
  });

  it('keeps the money law on totals: unknown reads —, never a fabricated 0; Chênh lệch only with both sides', () => {
    render(
      <DebitLotSettlementSummary entries={[entry(101, '1200000', null)]} hideCost={false} showLotLabels />,
    );
    const strip = screen.getByRole('region', { name: 'Tóm tắt quyết toán' });
    expect(within(strip).getByText('1.200.000 ₫')).toBeTruthy();
    const items = [...strip.querySelectorAll('.summary-rail__item')];
    const payable = items.find((item) => item.querySelector('dt')?.textContent === 'Tổng phải trả');
    const difference = items.find((item) => item.querySelector('dt')?.textContent === 'Chênh lệch');
    expect(payable?.querySelector('dd')?.textContent).toBe('—');
    expect(difference?.querySelector('dd')?.textContent).toBe('—');
  });

  it('tones a negative total difference danger; CUS sees only the thu total (hideCost)', () => {
    const { rerender } = render(
      <DebitLotSettlementSummary entries={[entry(101, '300000', '900000')]} hideCost={false} showLotLabels />,
    );
    const strip = screen.getByRole('region', { name: 'Tóm tắt quyết toán' });
    const difference = [...strip.querySelectorAll('.summary-rail__item')]
      .find((item) => item.querySelector('dt')?.textContent === 'Chênh lệch');
    expect(difference?.className).toContain('summary-rail__item--danger');
    expect(within(strip).getByText('-600.000 ₫')).toBeTruthy();

    rerender(<DebitLotSettlementSummary entries={[entry(101, '300000', '900000')]} hideCost showLotLabels />);
    expect(within(strip).getByText('Tổng phải thu khách')).toBeTruthy();
    expect(within(strip).queryByText('Tổng phải trả')).toBeNull();
    expect(within(strip).queryByText('Chênh lệch')).toBeNull();
  });
});

describe('DebitLotSettlementSummary — collapsible per-lot rows (SIL-1412, id 1812)', () => {
  const entries = [entry(101, '1200000', '900000'), entry(102, '300000', '500000')];

  it('is DEFAULT OPEN: expanded state, rows rendered, disclosure wired to the row container', () => {
    render(<DebitLotSettlementSummary entries={entries} hideCost={false} showLotLabels={false} />);
    const toggle = screen.getByRole('button', { name: /Thu gọn danh sách lô/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const lane = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(lane).not.toBeNull();
    expect(lane!.classList.contains('debit-settlement-band__lane')).toBe(true);
    expect(lane!.hidden).toBe(false);
    // CUS face: per-lot rows carry the '#N' ordinals.
    expect(within(lane as HTMLElement).getByText('#1')).toBeTruthy();
    expect(within(lane as HTMLElement).getByText('#2')).toBeTruthy();
  });

  it('folds the per-lot rows on activation while the KPI strip stays visible, with a visible hidden-count cue', () => {
    render(<DebitLotSettlementSummary entries={entries} hideCost={false} showLotLabels={false} />);
    const toggle = screen.getByRole('button', { name: /Thu gọn danh sách lô/ });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    // Visible cue that more content is hidden: the collapsed label names the
    // row count behind the fold.
    expect(screen.getByRole('button', { name: 'Xem danh sách lô (2 lô)' })).toBe(toggle);
    const lane = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(lane!.hidden).toBe(true);
    // The KPI totals strip never folds.
    const strip = screen.getByRole('region', { name: 'Tóm tắt quyết toán' });
    expect(strip.hidden).toBe(false);
    expect(within(strip).getByText('1.500.000 ₫')).toBeTruthy();
    // Re-expansion restores the rows.
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(lane!.hidden).toBe(false);
  });

  it('discloses through a native button — the keyboard-accessibility contract', () => {
    render(<DebitLotSettlementSummary entries={entries} hideCost={false} showLotLabels={false} />);
    const toggle = screen.getByRole('button', { name: /Thu gọn danh sách lô/ });
    // A native type="button" element is focusable and Enter/Space-activated
    // by the browser — the keyboard contract, asserted at the element level.
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle.getAttribute('type')).toBe('button');
    expect(toggle.hasAttribute('aria-controls')).toBe(true);
  });
});
