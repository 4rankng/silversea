/**
 * SIL-1427 — the global month chip (MonthNavigator, .topbar-date) is hidden
 * on /timesheet*: all three timesheet surfaces (/timesheet,
 * /timesheet/doi-chieu, /timesheet/bao-cao) own their month through the URL
 * (?m=&y= via useMonthRoute), so the useMonth() chip cannot drive the open
 * page and would only add a second, dead month control to the viewport.
 * Any other route — /trips here — keeps the chip.
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Role } from '@tingting/shared';

const router = vi.hoisted(() => ({ pathname: '/dashboard' }));

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useLocation: () => ({ pathname: router.pathname }),
}));
vi.mock('../../context/SearchContext', () => ({
  useSearch: () => ({ searchQuery: '', setSearchQuery: vi.fn() }),
}));
vi.mock('../../hooks/useCatalogQueries', () => ({ useSalaryPeriod: () => ({ data: undefined }) }));
vi.mock('../../hooks/useMonth', () => ({ useMonth: () => ({ month: 11, year: 2026, setMonthYear: vi.fn() }) }));
vi.mock('../../hooks/useDriverQueries', () => ({ useDriverVehicle: () => ({ data: null }) }));
vi.mock('../../hooks/useClickOutside', () => ({ useClickOutside: () => {} }));
vi.mock('../../hooks/useFocusTrap', () => ({ useFocusTrap: () => {} }));
vi.mock('../../hooks/usePopoverDialog', () => ({ usePopoverDialog: () => {} }));
vi.mock('../../hooks/useTopbarEntrance', () => ({ useTopbarEntrance: () => ({ current: null }) }));
vi.mock('../../lib/focusRestore', () => ({ restoreFocusTo: vi.fn() }));
vi.mock('./NotificationBell', () => ({ NotificationBell: () => null }));

import { Topbar } from './Topbar';

function renderTopbar() {
  return render(
    <Topbar
      user={{ role: Role.ACCOUNTANT, fullName: 'QA', username: 'qa', capabilities: [] }}
      isDriver={false}
      pageTitle="Chấm công lái xe"
      sidebarOpen
      menuButtonRef={{ current: null }}
      onToggleSidebar={vi.fn()}
    />,
  );
}

describe('SIL-1427 — month chip hidden on /timesheet*', () => {
  it('/timesheet: no Chọn tháng trigger and no .topbar-date at all', () => {
    router.pathname = '/timesheet';
    const { container } = renderTopbar();
    expect(screen.queryByRole('button', { name: /Chọn tháng/ })).toBeNull();
    expect(container.querySelector('.topbar-date')).toBeNull();
  });

  it.each(['/timesheet/doi-chieu', '/timesheet/bao-cao'])('%s: the chip is hidden too', (pathname) => {
    router.pathname = pathname;
    const { container } = renderTopbar();
    expect(container.querySelector('.topbar-date')).toBeNull();
    expect(screen.queryByRole('button', { name: /Chọn tháng/ })).toBeNull();
  });

  it('/trips: the global month chip stays', () => {
    router.pathname = '/trips';
    renderTopbar();
    expect(screen.getByRole('button', { name: /Chọn tháng/ })).toBeTruthy();
  });
});
