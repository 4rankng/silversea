import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/pages/DashboardPage.css'), 'utf8');
const source = readFileSync(resolve(process.cwd(), 'src/pages/DashboardPage.tsx'), 'utf8');

describe('dashboard introduction wrapping — DASH-POLISH-001', () => {
  it('keeps highlighted comparisons in the prose flow with an explicit visual gap', () => {
    expect(css).toMatch(/\.dash-wf \.wf-sum__change\s*\{[^}]*display:\s*inline;[^}]*padding-inline-start:\s*0\.15em;[^}]*line-height:\s*inherit;/);
    expect(source).toContain("revenueMoM.direction === 'up' ? ' wf-sum__change--positive'");
    expect(source).toContain("revenueMoM.direction === 'down' ? ' wf-sum__change--negative' : ''");
  });

  it('allows the summary column and long account names to wrap beside the actions', () => {
    expect(css).toMatch(/\.dash-wf \.wf-head__copy\s*\{[^}]*min-width:\s*0;/);
    expect(css).toMatch(/\.dash-wf \.wf-head \.wf-sum\s*\{[^}]*line-height:\s*1\.55;[^}]*overflow-wrap:\s*anywhere;/);
  });

  it('shows the actual revenue and describes a zero comparison baseline explicitly', () => {
    expect(source).toContain("const revenue = d?.revenue ?? null;");
    expect(source).toContain("<b>{revenue === null ? '—' : formatNumber(revenue)} ₫</b>");
    expect(source).toContain("revenueMoM.label === 'Mới' && revenue > 0 ? 'Tháng trước chưa có doanh thu'");
    expect(source).toContain('revenue !== null && prevPnlReport && prevRevenue != null');
    expect(source).not.toContain("có doanh thu{' '}");
  });
});

// QA 28/11 wave — fleet card and KPI strip.
describe('dashboard QA 28/11 — fleet scope labels and KPI grid balance', () => {
  it('renders the fleet stat labels bare — scope parentheticals removed', () => {
    expect(source).toContain('Chuyến đang chạy');
    // 2026-12-05 — the SIL-1343 scope parentheticals were removed from the
    // fleet card by request; the trips-vs-trucks scope note lives in the
    // code comment now, not the UI.
    expect(source).toContain('<div className="k">Sẵn sàng</div>');
    expect(source).toContain('<div className="k">Chuyến đang chạy</div>');
    expect(source).not.toContain('xe chưa chạy');
    expect(source).not.toContain('{fleet.runningTrucks}/{fleet.total}');
  });

  it('the KPI row is the shared SummaryRail band — no page-local KPI grid to unbalance', () => {
    // SIL-1412 (id 1812) supersession 2026-11-29: the 5-col card grid and its
    // narrow 2-col dissolve (the QA orphan-card case) retired with the
    // .wf-kpis DashboardStat strip. The KPI row is the shared SummaryRail
    // `kpi` variant now — one ruled band, geometry owned by design-system/.
    expect(css).not.toMatch(/\.dash-wf \.wf-kpis/);
    expect(css).not.toMatch(/\.dash-wf \.wf-kpi\b/);
    expect(source).toContain('variant="kpi"');
    expect(source).toContain('ariaLabel="Tóm tắt chỉ số"');
  });
});

// SIL-1410 — the header line and the KPI band read one number, statically.
describe('dashboard SIL-1410 — one revenue source, no count-up transient', () => {
  it('the KPI value and the header line render the same revenue binding', () => {
    // SIL-1412 (id 1812) supersession 2026-11-29: the KPI value binding moved
    // from the DashboardStat card prop to the shared SummaryRail item — the
    // one-number law is unchanged: both faces read `revenue`.
    expect(source).toContain("value: revenue === null ? '—' : formatCurrency(revenue)");
    expect(source).toContain("<b>{revenue === null ? '—' : formatNumber(revenue)} ₫</b>");
  });

  it('money KPI values never ride the counter hook — the mid-flight textContent was the header/KPI mismatch (SIL-599 C4 class)', () => {
    expect(source).not.toContain('animateCounters');
    expect(source).not.toContain('valueRef');
  });

  it('the VND unit on KPI values is the house ₫ symbol, never đ', () => {
    // SIL-1412 (id 1812) supersession 2026-11-29: the unit no longer renders
    // as a separate <i>₫</i> face — the shared band's value strings carry the
    // house ₫ through formatCurrency ('₫ là ký hiệu VND duy nhất').
    expect(source).toMatch(/value: [^\n]*formatCurrency\(/);
    expect(source).not.toMatch(/VND|VNĐ|<i>đ<\/i>/);
  });
});
