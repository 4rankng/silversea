import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { SummaryRail } from './SummaryRail';
import { readFileSync } from 'node:fs';

const items = [
  { label: 'Lô phù hợp', value: 1234 },
  { label: 'Chưa chốt lịch', value: 5, tone: 'warning' as const },
  { label: 'Chờ Kế toán', value: 2, tone: 'info' as const },
  { label: 'Số dư ghi sổ', value: '-7.001.634 ₫ (âm 7.001.634 ₫)', tone: 'danger' as const },
  { label: 'Đã xong', value: 0 },
];

/** The link mode needs a router (react-router `Link`); inert items don't. */
function renderRail(node: ReactElement) {
  return render(<MemoryRouter>{node}</MemoryRouter>);
}

describe('SummaryRail', () => {
  it('renders a labelled rail with one dt/dd pair per item, in order', () => {
    render(<SummaryRail items={items} ariaLabel="Tóm tắt ưu tiên xử lý" />);
    const rail = screen.getByRole('region', { name: 'Tóm tắt ưu tiên xử lý' });
    expect(rail.querySelector('dl')).not.toBeNull();
    const terms = rail.querySelectorAll('dt');
    const values = rail.querySelectorAll('dd');
    expect(terms).toHaveLength(5);
    expect(values).toHaveLength(5);
    expect(terms[0].textContent).toBe('Lô phù hợp');
    expect(terms[4].textContent).toBe('Đã xong');
  });

  it('localizes numeric values vi-VN like the workboard counts', () => {
    render(<SummaryRail items={items} ariaLabel="Tóm tắt" />);
    expect(screen.getByText('1.234')).not.toBeNull();
  });

  it('passes string values through untouched', () => {
    render(<SummaryRail items={[{ label: 'Ghi chú', value: '—' }]} ariaLabel="Tóm tắt" />);
    expect(screen.getByText('—')).not.toBeNull();
  });

  it('reserves a separate line for tablet values instead of squeezing money beside labels', () => {
    const css = readFileSync('src/design-system/SummaryRail.css', 'utf8');
    expect(css).toMatch(/@media \(min-width: 641px\) and \(max-width: 1100px\)[\s\S]*?flex-direction: column/);
    render(<SummaryRail items={[{ label: 'Lợi nhuận gộp', value: '25.580.000 ₫' }]} ariaLabel="Lợi nhuận" />);
    const face = screen.getByText('25.580.000 ₫');
    expect(face.className).toContain('summary-rail__figure');
    expect(face.closest('dd')).not.toBeNull();
  });

  it('drops the "(âm …)" note to its own nowrap face so the value never crosses its cell', () => {
    render(
      <SummaryRail
        ariaLabel="Tóm tắt"
        items={[{ label: 'Số dư ghi sổ', value: '-4.572.507 ₫', note: '(âm 4.572.507 ₫)', tone: 'danger' as const }]}
      />,
    );
    const figure = screen.getByText('-4.572.507 ₫');
    expect(figure.className).toContain('summary-rail__figure');
    const note = screen.getByText('(âm 4.572.507 ₫)');
    expect(note.className).toContain('summary-rail__note');
    const dd = figure.closest('dd');
    expect(dd).toBe(note.parentElement);
    expect(dd?.textContent).toBe('-4.572.507 ₫ (âm 4.572.507 ₫)');
  });

  it('applies a tone class only to toned items', () => {
    render(<SummaryRail items={items} ariaLabel="Tóm tắt" />);
    const toned = screen.getByText('5').closest('.summary-rail__item');
    const plain = screen.getByText('1.234').closest('.summary-rail__item');
    expect(toned?.className).toContain('summary-rail__item--warning');
    expect(plain?.className).not.toContain('--');
    // QA sweep 28/11 — negative balances ride the danger tone (red number).
    const danger = screen.getByText('-7.001.634 ₫ (âm 7.001.634 ₫)').closest('.summary-rail__item');
    expect(danger?.className).toContain('summary-rail__item--danger');
  });
});

/**
 * Card 051026231511 — the `href` drill-down mode. An item with a destination
 * must be a real, focusable link; every other item must keep rendering exactly
 * as it did before the prop existed.
 */
describe('SummaryRail — href drill-down (card 051026231511)', () => {
  it('renders an item with href as a link carrying the exact destination', () => {
    renderRail(
      <SummaryRail
        ariaLabel="Chỉ số kế toán"
        items={[{ label: 'Khách hàng', value: 8, href: '/debt?asOf=2026-10-05' }]}
      />,
    );
    const link = screen.getByRole('link', { name: /Khách hàng/ });
    expect(link.getAttribute('href')).toBe('/debt?asOf=2026-10-05');
    // Same dt/dd anatomy as the inert item — the rail stays a decision rail.
    expect(link.querySelector('dt')?.textContent).toBe('Khách hàng');
    expect(link.querySelector('dd')?.textContent).toBe('8');
  });

  it('keeps a count that is still loading out of the link role', () => {
    // No href while the value is the em-dash placeholder: a loading count must
    // not present as a working destination.
    renderRail(
      <SummaryRail ariaLabel="Chỉ số kế toán" items={[{ label: 'Khách hàng', value: '—' }]} />,
    );
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('—').closest('.summary-rail__item')?.tagName).toBe('DIV');
  });

  it('renders an item without href exactly as before — inert text, not a link', () => {
    renderRail(<SummaryRail items={items} ariaLabel="Tóm tắt" />);
    expect(screen.queryByRole('link')).toBeNull();
    for (const label of ['Lô phù hợp', 'Chưa chốt lịch', 'Chờ Kế toán', 'Số dư ghi sổ', 'Đã xong']) {
      const row = screen.getByText(label).closest('.summary-rail__item');
      expect(row?.tagName).toBe('DIV');
    }
  });

  it('leaves the card _37 interactive mode untouched (button + aria-pressed)', () => {
    const onClick = vi.fn();
    renderRail(
      <SummaryRail
        ariaLabel="Tóm tắt"
        items={[{ label: 'Chưa chốt lịch', value: 5, onClick, pressed: true }]}
      />,
    );
    const button = screen.getByRole('button', { name: /Chưa chốt lịch/ });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('link')).toBeNull();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('mixes link and inert items in one rail without cross-contamination', () => {
    renderRail(
      <SummaryRail
        ariaLabel="Chỉ số kế toán"
        items={[
          { label: 'Khách hàng', value: 8, href: '/debt?asOf=2026-10-05' },
          { label: 'Lợi nhuận kỳ', value: '30.000.000 ₫' },
        ]}
      />,
    );
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(
      screen.getByText('Lợi nhuận kỳ').closest('.summary-rail__item')?.tagName,
    ).toBe('DIV');
  });

  it('styles the drill-down as a link in the rail, never as a filled card', () => {
    const css = readFileSync('src/design-system/SummaryRail.css', 'utf8');
    expect(css).toMatch(/\.summary-rail__item--link\s*\{[^}]*\}/);
    expect(css).toMatch(/\.summary-rail__item--link dd\s*\{[^}]*color:\s*var\(--brand\);/);
    expect(css).toMatch(/\.summary-rail__item--link:focus-visible\s*\{[^}]*outline:/);
    // The golden standard: a rail item is never a rounded, filled container.
    const link = css.match(/\.summary-rail__item--link\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(link).not.toMatch(/border-radius|background|box-shadow/);
    // Tone selectors still outrank the link colour on the number.
    const tone = css.indexOf('.summary-rail__item--warning dd');
    expect(tone).toBeGreaterThan(css.indexOf('.summary-rail__item--link dd'));
  });

  it('colors danger-toned numbers with the engineered danger-text token', () => {
    const css = readFileSync('src/design-system/SummaryRail.css', 'utf8');
    // Same text-tone contract as warning/info: the 4.5:1 token, number only.
    expect(css).toMatch(/\.summary-rail__item--danger dd\s*\{[^}]*color:\s*var\(--danger-text\);/);
  });
});

/**
 * SIL-1412 (id 1812) — the `kpi` variant: the 56px desktop KPI band riding
 * the shared rail. One row of label-above-value columns (dt 11px muted over
 * dd 16px bold tabular), border-divided like the base rail. The base rules
 * are untouched: an un-varianted rail renders exactly as before.
 */
describe('SummaryRail — kpi variant (SIL-1412, id 1812)', () => {
  it('marks only the varianted rail — the base rail keeps its plain class set', () => {
    render(<SummaryRail items={items} ariaLabel="Tóm tắt" variant="kpi" />);
    const rail = screen.getByRole('region', { name: 'Tóm tắt' });
    expect(rail.className).toContain('summary-rail--kpi');
    render(<SummaryRail items={items} ariaLabel="Tóm tắt gốc" />);
    expect(screen.getByRole('region', { name: 'Tóm tắt gốc' }).className).not.toContain('summary-rail--kpi');
  });

  it('stacks label over value in the same dt/dd anatomy, item API intact', () => {
    render(
      <SummaryRail
        variant="kpi"
        ariaLabel="Tóm tắt"
        items={[
          { label: 'Số dư ghi sổ', value: '-4.572.507 ₫', note: '(âm 4.572.507 ₫)', tone: 'danger' as const },
          { label: 'Tạm ứng OPS', value: 3 },
        ]}
      />,
    );
    const toned = screen.getByText('Số dư ghi sổ').closest('.summary-rail__item');
    expect(toned?.className).toContain('summary-rail__item--danger');
    // Label above value: dt precedes dd inside the same item, note and figure
    // stay the two nowrap faces of the dd (the money-atomic fold law).
    const dt = toned?.querySelector('dt');
    const dd = toned?.querySelector('dd');
    expect(dt?.textContent).toBe('Số dư ghi sổ');
    expect(dd?.querySelector('.summary-rail__figure')?.textContent).toBe('-4.572.507 ₫');
    expect(dd?.querySelector('.summary-rail__note')?.textContent).toBe('(âm 4.572.507 ₫)');
  });

  it('is a 56px single-row band: label 11px muted over value 16px bold tabular, nowrap faces', () => {
    const css = readFileSync('src/design-system/SummaryRail.css', 'utf8');
    const item = css.match(/\.summary-rail--kpi \.summary-rail__item\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(item).toMatch(/flex-direction:\s*column/);
    // SIL-1412 retest: the STRIP is 56px border-box = the 54px item + the
    // rail's 1px top/bottom rules. The item box is content 36.85px
    // (11px×1.35 label + 2px gap + 16px×1.25 value) + 2×8px padding =
    // 52.85px, floored to 54px → 54 + 2 = 56.00px exactly. The old 56px
    // floor + 10px padding measured 58.85px and failed QA.
    expect(item).toMatch(/min-height:\s*54px/);
    expect(item).toMatch(/padding-block:\s*8px/);
    // Flat-surface law: the band is ruled, never a card.
    expect(item).not.toMatch(/border-radius|background|box-shadow/);
    expect(css).toMatch(/\.summary-rail--kpi dd\s*\{[^}]*font-size:\s*var\(--text-dialog-title-size\);/);
    // The label face law the band inherits from the base dt — 11px muted,
    // never wrapping, never yielding width.
    const dt = css.match(/\.summary-rail dt\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(dt).toMatch(/font-size:\s*var\(--text-label-size\)/);
    expect(dt).toMatch(/color:\s*var\(--ink-2\)/);
    expect(dt).toMatch(/white-space:\s*nowrap/);
    // Value: bold tabular numbers on the data face; the figure never wraps.
    const dd = css.match(/\.summary-rail dd\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(dd).toMatch(/font-variant-numeric:\s*tabular-nums/);
    expect(css).toMatch(/\.summary-rail__figure,\s*\.summary-rail__note\s*\{[^}]*white-space:\s*nowrap;/);
    // Border-divided exactly like the base rail.
    expect(css).toMatch(/\.summary-rail__item\s*\{[^}]*border-right:\s*1px solid var\(--line\);/);
    expect(css).toMatch(/\.summary-rail\s*\{[^}]*border-block:\s*1px solid var\(--line\);/);
  });
});
