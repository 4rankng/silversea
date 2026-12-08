/**
 * SIL-1413 (id 1813) supersession 2026-11-29 — /users column budgets:
 * free-text cells (Họ tên / Email / Bộ phận) cut ONE baseline at 200px with
 * the full value in the title tooltip (SIL-467 factories pattern; the card
 * 20260922_37 no-truncation doctrine yields for exactly these cells), atomic
 * cells (Mã NV / Tên đăng nhập) keep a whole nowrap run, and the register's
 * hide rule ("tự ẩn cột nào toàn —") hides all-empty value columns as a
 * DISPLAY rule — reversible the moment data appears. D4: the filter strip is
 * flat on /users (redundant toolbar-card chrome removed) and the legend block
 * tightens to the shared strip rhythm.
 */
import type { ComponentProps } from 'react';
import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Role } from '@tingting/shared';
import { UserTable } from './UserTable';
import type { UserRow } from '../utils';

const user: UserRow = {
  id: 1,
  username: 'phuongnt',
  fullName: 'Nguyễn Thị Phương',
  email: null,
  phone: null,
  role: Role.ADMIN,
  status: 'ACTIVE',
  createdAt: '2026-07-28T00:00:00.000Z',
  employeeCode: null,
  driverId: null,
  assignedTruckId: null,
  baseSalary: null,
  socialInsurance: null,
};

function renderTable(paginated: UserRow[], overrides: Partial<ComponentProps<typeof UserTable>> = {}) {
  return render(
    <UserTable
      paginated={paginated}
      filteredTotal={paginated.length}
      roleCounts={{}}
      total={paginated.length}
      staffCount={0}
      driverCount={0}
      customerCount={0}
      inactiveCount={0}
      filter="all"
      search=""
      canManage
      deleting={null}
      onFilterChange={vi.fn()}
      onSearchChange={vi.fn()}
      onEdit={vi.fn()}
      onDelete={vi.fn()}
      onAdd={vi.fn()}
      sortBy={null}
      sortOrder="asc"
      onSort={vi.fn()}
      currentPage={1}
      pageSize={25}
      onPageChange={vi.fn()}
      {...overrides}
    />,
  );
}

describe('UserTable — SIL-1413 (id 1813) all-empty columns hide themselves', () => {
  it('flags every value column whose data is missing for ALL rendered rows, and restores it when data appears', () => {
    const first = renderTable([user]);
    // Fixture carries username + fullName only: Mã NV / Email / Bộ phận hide.
    for (const col of ['code', 'email', 'units']) {
      expect(document.querySelector(`th.user-col--${col}`)?.className, col).toContain('user-col--all-empty');
    }
    // Carriers of data never take part (name/username stay; the chip columns
    // have no hide class at all).
    for (const col of ['name', 'username']) {
      expect(document.querySelector(`th.user-col--${col}`)?.className, col).not.toContain('user-col--all-empty');
    }
    expect(document.querySelector('th[data-label="Phân quyền"]')?.className ?? '').not.toContain('user-col--all-empty');
    first.unmount();

    // Reversible: one row carrying the values brings the columns back.
    renderTable([{
      ...user,
      employeeCode: 'NV001',
      email: 'phuongnt@silversea.vn',
      businessUnitIds: [7],
    }], {
      businessUnitMap: new Map([[7, 'Phòng Điều vận']]),
    });
    for (const col of ['code', 'email', 'units']) {
      expect(document.querySelector(`th.user-col--${col}`)?.className, col).not.toContain('user-col--all-empty');
    }
  });

  it('the empty-state row spans only the VISIBLE columns', () => {
    renderTable([]);
    const cell = document.querySelector('tbody td[colspan]');
    expect(cell).toBeTruthy();
    // Fixture-independent: 7 columns minus the five value columns (all-empty
    // on an empty result) = 2 visible (Phân quyền + Trạng thái).
    expect(cell!.getAttribute('colspan')).toBe('2');
  });
});

describe('UserTable — SIL-1413 (id 1813) free-text cut + atomic runs', () => {
  it('Họ tên / Email / Bộ phận cut at 200px with the full value in the title tooltip', () => {
    renderTable([{
      ...user,
      fullName: 'Nguyễn Thị Phương'.repeat(4),
      email: 'phuongnt@silversea.vn',
      businessUnitIds: [7],
    }], { businessUnitMap: new Map([[7, 'Phòng Điều vận']]) });
    for (const title of ['Nguyễn Thị Phương'.repeat(4), 'phuongnt@silversea.vn', 'Phòng Điều vận']) {
      const cut = [...document.querySelectorAll('.desktop-only .user-cell-cut')].find((el) => el.getAttribute('title') === title);
      expect(cut, `title tooltip for ${title.slice(0, 20)}`).toBeTruthy();
    }
  });

  it('Mã NV / Tên đăng nhập stay a whole nowrap run (never cut)', () => {
    renderTable([{ ...user, employeeCode: 'NV001' }]);
    expect(document.querySelector('.desktop-only .user-atom.user-handle')?.textContent).toBe('phuongnt');
    expect(document.querySelectorAll('.desktop-only .user-atom').length).toBeGreaterThanOrEqual(2);
  });
});

describe('UserTable — SIL-1413 (id 1813) styles law', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/features/users/users.css'), 'utf8');
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');

  it('the cut class is one 200px baseline with ellipsis; atoms never clip', () => {
    const cut = bare.match(/\.user-cell-cut\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(cut).toMatch(/max-width:\s*200px/);
    expect(cut).toMatch(/white-space:\s*nowrap/);
    expect(cut).toMatch(/overflow:\s*hidden/);
    expect(cut).toMatch(/text-overflow:\s*ellipsis/);
    expect(bare).toMatch(/\.user-atom\s*\{\s*white-space:\s*nowrap;/);
  });

  it('all-empty columns hide via the display rule (no data or definition mutation)', () => {
    expect(bare).toMatch(/\.users-table-panel \.record-table \.user-col--all-empty\s*\{\s*display:\s*none;/);
  });

  it('D4: the filter strip drops its redundant card chrome and the legend block tightens', () => {
    const flat = bare.match(/\.users-admin-page \.filter-bar--card\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(flat).toMatch(/background:\s*transparent/);
    expect(flat).toMatch(/border:\s*0/);
    expect(flat).toMatch(/padding:\s*0/);
    const legend = bare.match(/\.users-list-legend\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(legend).toMatch(/padding:\s*8px 12px/);
    expect(legend).toMatch(/gap:\s*12px/);
    expect(bare).toMatch(/\.users-admin-page \.summary-rail\s*\{\s*margin:\s*8px 0 0;/);
  });

  it('no px-6 sites on cell/filter chrome: the strip is flush and the legend runs 12px horizontal', () => {
    // The px-3 law hunt on /users found no 24px horizontal padding on any
    // TABLE CELL or FILTER SURFACE — cells ride the shared record-table skin
    // (≤12px), the flattened strip is padding: 0, and the legend runs 8px
    // 12px. (.users-empty's 48px 24px is the centered empty-state MESSAGE,
    // not cell/filter chrome — it stays.)
    const legend = bare.match(/\.users-list-legend\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(legend).toMatch(/padding:\s*8px 12px/);
    const strip = bare.match(/\.users-admin-page \.filter-bar--card\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(strip).toMatch(/padding:\s*0/);
  });
});
