import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { PenaltyStatus } from '@tingting/shared';
import type { Driver } from '@tingting/shared';
import type { PenaltyInsights, PenaltyRow, PenaltyStatusCounts } from '../../../hooks/usePenalties';
import { PenaltyTable } from './PenaltyTable';
import type { PenaltyTableProps } from './penalty-table-types';

const row = (overrides: Partial<PenaltyRow> = {}): PenaltyRow => ({
  id: 1,
  driverId: 2,
  tripId: 7,
  reasonId: 3,
  customReason: null,
  amount: '500000',
  date: '2026-08-12',
  status: PenaltyStatus.ACTIVE,
  createdAt: '2026-08-12T00:00:00.000Z',
  updatedAt: '2026-08-12T00:00:00.000Z',
  deletedAt: null,
  driverName: 'Nguyễn Văn A',
  reasonText: 'Đi muộn giờ nhận xe',
  tripCode: 'TR-0012',
  ...overrides,
});

const insights = (): PenaltyInsights => ({
  month: { incidentCount: 7, totalAmount: 1_250_000, prevMonthCount: 4, comparisonLabel: 'Giảm 43% so với 07/26' },
  ytd: { count: 12, total: 3_400_000 },
  safeDriverCount: 1,
  driverTotal: 3,
  scoreboard: [
    { driverId: 1, name: 'Trần An Toàn', streakDays: 210, violations7d: 0, violations30d: 0, violations90d: 0, violationsYtd: 0, fineYtd: 0, grade: 'A+', truckPlate: '51H-999.88' },
    { driverId: 2, name: 'Nguyễn Văn A', streakDays: 9, violations7d: 1, violations30d: 2, violations90d: 3, violationsYtd: 6, fineYtd: 1_800_000, grade: 'B', truckPlate: '51H-123.45' },
    { driverId: 3, name: 'Lê Cẩn Thận', streakDays: 90, violations7d: 0, violations30d: 0, violations90d: 0, violationsYtd: 1, fineYtd: 200_000, grade: 'A', truckPlate: null },
  ],
  longestStreak: 210,
  streakLeader: 'Trần An Toàn',
  avgStreak: 103,
  driversOver90: 2,
  driversOver6m: 1,
});

const statusCounts = (): PenaltyStatusCounts => ({ all: 7, ACTIVE: 5, CANCELED: 2 });

const catalogDriver = (overrides: Partial<Driver> = {}): Driver => ({
  id: 2,
  name: 'Nguyễn Văn A',
  status: 'ACTIVE',
  assignedTruckId: 11,
  createdAt: '2024-01-15T00:00:00.000Z',
  ...overrides,
} as Driver);

const baseProps: PenaltyTableProps = {
  rows: [],
  total: 0,
  page: 1,
  pageSize: 50,
  totalPages: 1,
  listLoading: false,
  onPageChange: vi.fn(),
  sort: null,
  onSortChange: vi.fn(),
  statusCounts: undefined,
  search: '',
  onSearchChange: vi.fn(),
  statusFilter: 'all',
  onStatusFilterChange: vi.fn(),
  driverFilter: undefined,
  onDriverFilterChange: vi.fn(),
  hasActiveFilters: false,
  onResetFilters: vi.fn(),
  drivers: [catalogDriver()],
  reasons: [],
  insights: undefined,
  insightsLoading: false,
  monthLabel: '08/26',
  canCancel: true,
  canEditRules: true,
  onOpenDrawer: vi.fn(),
  onCancelPenalty: vi.fn(),
};

function renderTable(props: Partial<PenaltyTableProps> = {}) {
  return render(
    <MemoryRouter>
      <PenaltyTable {...baseProps} {...props} />
    </MemoryRouter>,
  );
}

describe('PenaltyTable', () => {
  it('ID03 preserves the exact trip link when the business reference is missing', () => {
    renderTable({ rows: [row({ tripCode: null })], total: 1 });
    expect(screen.getByRole('link', { name: 'Chưa có số Bill/Booking' })).toHaveAttribute('href', '/trips/7');
    expect(document.querySelector('td[data-label="Số tiền"]')).toHaveTextContent('500.000');
    expect(screen.getByRole('button', { name: 'Hủy kỷ luật' })).toBeEnabled();
  });
  it('"Xem nội quy" lands on the on-page rules card for every viewer — no adminOnly bounce', () => {
    renderTable({ rows: [], total: 0, canEditRules: false });
    const target = document.getElementById('penalty-rules');
    expect(target).toBeTruthy();
    const scrollSpy = vi.fn();
    (target as HTMLElement).scrollIntoView = scrollSpy;
    fireEvent.click(screen.getByRole('button', { name: 'Xem nội quy' }));
    expect(scrollSpy).toHaveBeenCalled();
    expect(document.activeElement).toBe(target);
    expect(screen.getAllByRole('button', { name: 'Lập biên bản' }).length).toBeGreaterThan(0);
  });
  it('renders the "Sửa bảng phạt" config entries only for the roles /config/penalty-reasons admits', () => {
    const denied = renderTable({ rows: [], total: 0, canEditRules: false });
    expect(screen.queryByRole('link', { name: /Sửa bảng phạt/ })).toBeNull();
    denied.unmount();

    renderTable({ rows: [], total: 0, canEditRules: true });
    expect(screen.getAllByRole('link', { name: /Sửa bảng phạt/ }).length).toBeGreaterThan(0);
  });
  it('marks every violation-log header sortable and reports the active sort', () => {
    const onSortChange = vi.fn();
    const { rerender } = renderTable({ rows: [row()], total: 1, sort: null, onSortChange });

    const headers = [...document.querySelectorAll('.penalty-log-table thead th')];
    const sortable = headers.filter((th) => th.querySelector('button.table-sort-button'));
    // Lái xe / Lý do / Ngày / Chuyến / Số tiền — the cancel column stays decorative.
    expect(sortable).toHaveLength(5);
    expect(sortable.every((th) => th.getAttribute('aria-sort') === 'none')).toBe(true);

    fireEvent.click(within(sortable[4] as HTMLElement).getByRole('button'));
    expect(onSortChange).toHaveBeenCalledWith('amount');

    rerender(
      <MemoryRouter>
        <PenaltyTable {...baseProps} rows={[row()]} total={1} sort={{ by: 'amount', dir: 'asc' }} onSortChange={onSortChange} />
      </MemoryRouter>,
    );
    const amountHeader = [...document.querySelectorAll('.penalty-log-table thead th')]
      .find((th) => th.textContent?.includes('Số tiền'));
    expect(amountHeader?.getAttribute('aria-sort')).toBe('ascending');
  });

  it('renders the violation log as a record table with data-labels and Money cells', () => {
    renderTable({ rows: [row()], total: 1 });

    const logTable = document.querySelector('.penalty-log-table') as HTMLElement;
    expect(logTable).not.toBeNull();
    for (const header of ['Lái xe', 'Lý do', 'Ngày', 'Chuyến', 'Số tiền']) {
      expect(within(logTable).getByRole('columnheader', { name: header })).toBeTruthy();
    }
    const amountCell = document.querySelector('td[data-label="Số tiền"]');
    expect(amountCell).not.toBeNull();
    expect(amountCell?.textContent).toContain('500.000');
    expect(document.querySelector('td[data-label="Lái xe"]')?.textContent).toContain('Nguyễn Văn A');
    expect(document.querySelector('td[data-label="Chuyến"]')?.textContent).toContain('TR-0012');
    // Cancel affordance is a labelled action cell, not a labelled fact.
    expect(document.querySelector('td.record-table__action button[aria-label="Hủy kỷ luật"]')).not.toBeNull();
  });

  it('renders KPIs from the insights payload and chip counts from the list envelope', () => {
    // Only one row is loaded; the server payload claims full-set figures —
    // the strip and chips must show the server numbers.
    renderTable({ rows: [row()], total: 1, insights: insights(), statusCounts: statusCounts() });

    expect(screen.getAllByText(/1\.250\.000/).length).toBeGreaterThan(0); // insights.month.totalAmount
    expect(screen.getByText(/YTD 3\.400\.000/, { selector: '.summary-rail dt' })).toBeTruthy(); // ytd total folded into the rail label
    expect(screen.getByText('1/3')).toBeTruthy(); // safeDriverCount / driverTotal from insights
    const chip = (label: string) =>
      Array.from(document.querySelectorAll<HTMLButtonElement>('button.penalty-chip'))
        .find(b => b.textContent?.startsWith(label));
    expect(chip('Tất cả')?.textContent).toContain('7');
    expect(chip('Chờ duyệt')?.textContent).toContain('5');
    expect(chip('Đã hủy')?.textContent).toContain('2');
  });

  it('collapses the phone scoreboard by default; the toggle expands the ranking cards', () => {
    renderTable({ rows: [row()], total: 1, insights: insights(), statusCounts: statusCounts() });

    // Default-collapsed: no phone ranking cards until the toggle is pressed.
    expect(document.querySelectorAll('.penalty-m-card')).toHaveLength(0);
    const toggle = screen.getByRole('button', { name: /Bảng xếp hạng lái xe/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(toggle);
    expect(document.querySelectorAll('.penalty-m-card')).toHaveLength(3);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('SIL-576: scoreboard rows/cards are keyboard-operable drawer openers carrying the ROW as opener', () => {
    const onOpenDrawer = vi.fn();
    renderTable({ rows: [row()], total: 1, insights: insights(), statusCounts: statusCounts(), onOpenDrawer });

    // Desktop: the row is focusable and Enter/Space open the drawer with the
    // ROW element as the focus-restoration opener (QA proof chain: click row →
    // Escape → Enter must reopen — Enter can only reopen if the row handles
    // it AND focus came back to the row).
    const [target] = screen.getAllByRole('row', { name: /Lập biên bản cho/ });
    expect(target).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(target!, { key: 'Enter' });
    expect(onOpenDrawer).toHaveBeenLastCalledWith(expect.any(Number), target);
    fireEvent.keyDown(target!, { key: ' ' });
    expect(onOpenDrawer).toHaveBeenCalledTimes(2);
    // A key that is not activation never opens (typing/sorting keys stay free).
    fireEvent.keyDown(target!, { key: 'a' });
    expect(onOpenDrawer).toHaveBeenCalledTimes(2);

    // Phone cards carry the same contract (role=button + Enter).
    fireEvent.click(screen.getByRole('button', { name: /Bảng xếp hạng lái xe/ }));
    const [card] = screen.getAllByRole('button', { name: /Lập biên bản cho/ });
    fireEvent.keyDown(card!, { key: 'Enter' });
    expect(onOpenDrawer).toHaveBeenLastCalledWith(expect.any(Number), card);
    expect(onOpenDrawer).toHaveBeenCalledTimes(3);
  });

  it('renders the scoreboard from insights with server streaks and plates', () => {
    renderTable({ insights: insights() });

    const desktopTable = document.querySelector('.penalty-scoreboard-table') as HTMLElement;
    expect(desktopTable).not.toBeNull();
    expect(within(desktopTable).getByText('Trần An Toàn')).toBeTruthy();
    expect(within(desktopTable).getByText(/210/)).toBeTruthy();
    expect(within(desktopTable).getByText('51H-999.88')).toBeTruthy(); // server-provided plate
    // SIL-468: the window-violation and YTD-fine figures share one column.
    expect(within(desktopTable).getByRole('columnheader', { name: '90N / YTD' })).toBeTruthy();
    // Default window: violations90d (3 for Nguyễn Văn A) + fineYtd — one cell
    // ('3 / 1.800.000' own-text node; the unit ' đ' rides the child span).
    expect(within(desktopTable).getAllByText('3 / 1.800.000').length).toBeGreaterThan(0);
    for (const cell of within(desktopTable).getAllByText('3 / 1.800.000')) {
      // SIL-1413 (id 1813) supersession 2026-11-29: ₫ là ký hiệu VND duy nhất
      expect(cell.textContent?.endsWith(' ₫')).toBe(true);
    }
    // SIL-468: the Mức column is gone — the grade rides beside the name.
    expect(within(desktopTable).getAllByText('B').length).toBeGreaterThan(0);
    expect(within(desktopTable).queryByText('Mức')).toBeNull();
    expect(screen.getAllByText('Trần An Toàn').length).toBeGreaterThan(0); // insights.streakLeader leads the scoreboard
  });

  it('SIL-468: an all-zero window folds the table to a compact leaderboard plus a quiet chip', () => {
    const zeroInsights = ((): PenaltyInsights => {
      const base = insights();
      return {
        ...base,
        scoreboard: base.scoreboard.map((d) => ({
          ...d,
          violations7d: 0, violations30d: 0, violations90d: 0, violationsYtd: 0, fineYtd: 0,
          grade: 'A+',
        })),
      };
    })();
    renderTable({ insights: zeroInsights });

    const desktopTable = document.querySelector('.penalty-scoreboard-table') as HTMLElement;
    expect(desktopTable).not.toBeNull();
    // The merged column disappears; a quiet chip states why it did.
    expect(within(desktopTable).queryByRole('columnheader', { name: '90N / YTD' })).toBeNull();
    expect(screen.getByText('Không phát sinh trong kỳ')).toBeTruthy();
    // The compact leaderboard keeps rank · driver · streak.
    expect(within(desktopTable).getByRole('columnheader', { name: 'Chuỗi an toàn' })).toBeTruthy();
    expect(within(desktopTable).getByText('Trần An Toàn')).toBeTruthy();
    expect(within(desktopTable).getAllByText(/210/).length).toBeGreaterThan(0);
  });

  it('switches scoreboard windows client-side from the same insights payload', () => {
    renderTable({ insights: insights() });
    const desktopTable = () => document.querySelector('.penalty-scoreboard-table') as HTMLElement;

    // Ruling 2026-09-27: the window toggle rides the shared boxed Tabs group.
    fireEvent.click(within(screen.getByRole('tablist', { name: 'Chu kỳ bảng xếp hạng' })).getByRole('tab', { name: '7 ngày' }));

    expect(within(desktopTable()).getByRole('columnheader', { name: '7N / YTD' })).toBeTruthy();
    // Nguyễn Văn A: violations7d = 1 (was 3 under 90d) → grade recomputed A;
    // the fine half of the merged cell stays YTD.
    expect(within(desktopTable()).getAllByText('1 / 1.800.000').length).toBeGreaterThan(0);
    expect(within(desktopTable()).getAllByText('A').length).toBeGreaterThan(0);
    expect(within(desktopTable()).queryByText('B')).toBeNull();
  });

  it('derives the safe-streak KPI from insights and shows the cancel state', () => {
    renderTable({
      rows: [row({ id: 9, status: PenaltyStatus.CANCELED })],
      total: 1,
      insights: insights(),
    });
    expect(document.querySelector('tr.penalty-log-row--canceled')).not.toBeNull();
    expect(screen.getAllByText('210 ngày').length).toBeGreaterThan(0); // insights.longestStreak
  });

  it('forwards chip and pagination interactions', () => {
    const onStatusFilterChange = vi.fn();
    const onPageChange = vi.fn();
    renderTable({
      rows: [row()],
      total: 120,
      page: 2,
      pageSize: 50,
      totalPages: 3,
      statusCounts: statusCounts(),
      onStatusFilterChange,
      onPageChange,
    });

    fireEvent.click(screen.getByRole('button', { name: /Chờ duyệt/ }));
    expect(onStatusFilterChange).toHaveBeenCalledWith(PenaltyStatus.ACTIVE);

    // Pagination summary carries the server total, not the loaded row count.
    const pager = screen.getByRole('navigation', { name: 'Phân trang' });
    expect(within(pager).getByText('120')).toBeTruthy();
    fireEvent.click(within(pager).getByRole('button', { name: '3' }));
    expect(onPageChange).toHaveBeenCalledWith(3);
  });

  it('drives the shared filter bar: search writes through, reset clears the filters', () => {
    const onSearchChange = vi.fn();
    const onResetFilters = vi.fn();
    renderTable({
      rows: [row()],
      total: 1,
      search: 'an',
      onSearchChange,
      hasActiveFilters: true,
      onResetFilters,
    });

    const bar = document.querySelector('.filter-bar.list-filter-bar') as HTMLElement;
    expect(bar).not.toBeNull();

    const input = within(bar).getByRole('textbox', { name: 'Tìm biên bản' }) as HTMLInputElement;
    expect(input.value).toBe('an');
    expect(input.getAttribute('placeholder')).toBe('Tìm lái xe, mã chuyến, lý do...');
    fireEvent.change(input, { target: { value: 'an 2' } });
    expect(onSearchChange).toHaveBeenCalledWith('an 2');

    // With room on the strip the `Lái xe` criterion stays inline — one copy,
    // inside the bar; it folds into `Bộ lọc` only when the width demands it.
    expect(within(bar).getByText('Lái xe')).toBeTruthy();
    expect(bar.querySelector('#penalty-driver-filter')).not.toBeNull();
    expect(within(bar).queryByRole('button', { name: /^Bộ lọc/ })).toBeNull();

    fireEvent.click(within(bar).getByRole('button', { name: 'Xóa bộ lọc' }));
    expect(onResetFilters).toHaveBeenCalledTimes(1);
  });

  it('FB-049 / card 181026145630: no number is glued to its unit anywhere on /penalties', () => {
    renderTable({ rows: [], total: 0, insights: insights() });

    // Every value cell that pairs a number with a unit, on every surface the
    // page renders (desktop table, both table foots, the empty-state stats).
    const cells = [
      ...document.querySelectorAll<HTMLElement>('.penalty-streak-num, .penalty-money, .penalty-foot-value, .penalty-empty-stat .val'),
    ];
    expect(cells.length).toBeGreaterThan(0);
    for (const cell of cells) {
      const text = (cell.textContent || '').replace(/\s+/g, ' ');
      // A digit followed directly by a letter — "44ngày", "0đ" — is the exact
      // regression QA reported; the house law is digits, space, unit.
      expect(text, `glued number+unit in ${cell.className}: "${text}"`).not.toMatch(/\d\p{L}/u);
    }

    // Spot-check the strings QA pasted, so a fix cannot pass by trimming text.
    expect(document.querySelector('.penalty-streak-num')?.textContent).toMatch(/^210 ngày$/);
    expect(document.body.textContent).toContain('103 ngày');
    expect(document.body.textContent).toContain('2 lái xe đạt mốc 90 ngày');
    expect(document.querySelector('.penalty-empty-stat .val')?.textContent).toMatch(/^210 ngày$/);
  });

  it('FB-049: the phone scoreboard cards carry the same digit-space-unit text', () => {
    renderTable({ insights: insights() });

    fireEvent.click(screen.getByRole('button', { name: /Bảng xếp hạng lái xe/ }));

    const streaks = [...document.querySelectorAll<HTMLElement>('.penalty-m-card .mm .val')];
    expect(streaks.length).toBeGreaterThan(0);
    for (const cell of streaks) {
      expect((cell.textContent || '').replace(/\s+/g, ' ').trim(), cell.textContent || '').not.toMatch(/\d\p{L}/u);
    }
    const streakVals = [...document.querySelectorAll<HTMLElement>('.penalty-m-card .mm')]
      .filter((mm) => mm.querySelector('.lab')?.textContent === 'Chuỗi an toàn')
      .map((mm) => (mm.querySelector('.val')?.textContent || '').trim());
    expect(streakVals).toHaveLength(3);
    for (const v of streakVals) expect(v).toMatch(/^\d+ ngày$/);
    const legend = document.querySelector('.mobile-only > .penalty-table-foot .legend')?.textContent || '';
    expect(legend).toContain('103 ngày');
    expect(legend).toMatch(/2 đạt 90 ngày/);
  });

  it('shows the empty state with server YTD figures when the page has no rows', () => {
    renderTable({ rows: [], total: 0, insights: insights() });

    expect(screen.getByText('Toàn đội đang giữ chuẩn nghiệp vụ')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy(); // insights.ytd.count
    expect(screen.getAllByText(/3\.400\.000/).length).toBeGreaterThan(0); // insights.ytd.total
  });
});
