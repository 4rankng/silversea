/**
 * SIL-1413 (id 1813) supersession 2026-11-29 — /ops/fleet-tracking column
 * budgets: identifier leaves (Biển số xe / Rơ-moóc / Lệnh đang gán) keep a
 * whole nowrap run at the named 110/115/145px floors (CSS law pins live in
 * OpsFleetTrackingPage.styles.test.ts), the free-text driver name cuts at
 * 200px with the full name in the title tooltip, and the register's hide rule
 * ("tự ẩn cột nào toàn —") hides a th/td pair whose data is missing for every
 * rendered truck — tabular band only; the ≤700px mobile cards keep every
 * field.
 */
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../hooks/useOpsQueries', () => ({ useOpsFleet: vi.fn() }));
vi.mock('../hooks/useMonth', () => ({ useMonth: () => ({ month: 11, year: 2026 }) }));

import OpsFleetTrackingPage from './OpsFleetTrackingPage';
import { useOpsFleet } from '../hooks/useOpsQueries';

const truck = (over: Record<string, unknown> = {}) => ({
  truckId: 1,
  licensePlate: '51C-123.45',
  trailerPlate: null,
  tripId: null,
  billRef: null,
  driverName: null,
  status: null,
  lastEventType: null,
  updatedAt: null,
  shipmentId: null,
  ...over,
});

function renderPage(items: Array<Record<string, unknown>>) {
  vi.mocked(useOpsFleet).mockReturnValue({
    data: { items },
    dataUpdatedAt: Date.now(),
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: vi.fn(),
  } as never);
  return render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <OpsFleetTrackingPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('OpsFleetTrackingPage — SIL-1413 (id 1813) all-empty columns hide themselves', () => {
  it('flags the th/td pair when every rendered truck leaves the value blank, and restores it with data', () => {
    const first = renderPage([truck(), truck({ truckId: 2, licensePlate: '51C-678.90' })]);
    for (const col of ['trailer', 'order', 'driver']) {
      expect(document.querySelector(`th.ops-fleet__col--${col}`)?.className, col).toContain('ops-fleet__col--all-empty');
      expect(document.querySelector(`tbody td.ops-fleet__col--${col}`)?.className, col).toContain('ops-fleet__col--all-empty');
    }
    // The plate is row identity — it never takes part.
    expect(document.querySelector('th.ops-fleet__col--plate')?.className).not.toContain('ops-fleet__col--all-empty');
    first.unmount();

    // Reversible: one truck carrying the values brings the pairs back.
    renderPage([truck({ trailerPlate: 'RIMOOC-01', tripId: 7, billRef: 'BL-1', driverName: 'Nguyễn Văn A' })]);
    for (const col of ['trailer', 'order', 'driver']) {
      expect(document.querySelector(`th.ops-fleet__col--${col}`)?.className, col).not.toContain('ops-fleet__col--all-empty');
    }
  });
});

describe('OpsFleetTrackingPage — SIL-1413 (id 1813) free-text driver cut', () => {
  it('the driver name carries its full text in the title tooltip', () => {
    renderPage([truck({ driverName: 'Nguyễn Văn A' })]);
    const cut = document.querySelector('tbody td.ops-fleet__col--driver .ops-fleet__cut');
    expect(cut?.textContent).toBe('Nguyễn Văn A');
    expect(cut?.getAttribute('title')).toBe('Nguyễn Văn A');
  });

  it('the order reference cuts ONE line with its full value in the title tooltip (D3 retest 29/11 — no hard-cut codes)', () => {
    renderPage([truck({ tripId: 7, billRef: 'QA-R13-RETURN-SITACHON' })]);
    const cut = document.querySelector('tbody td.ops-fleet__col--order .ops-fleet__cut');
    // Before the fix the long reference was CLIPPED hard by the fixed-layout
    // column — no ellipsis, no way to the full value (uiux trigger #9).
    expect(cut?.textContent!.length).toBeGreaterThan(0);
    expect(cut?.getAttribute('title')).toBe(cut?.textContent);
  });

  it('missing values keep their explicit labels (never a bare dash)', () => {
    renderPage([truck()]);
    expect(screen.getByText('Chưa có rơ-moóc')).toBeInTheDocument();
    expect(screen.getByText('Chưa gán lệnh')).toBeInTheDocument();
  });
});
