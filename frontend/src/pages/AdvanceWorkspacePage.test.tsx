import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import AdvanceWorkspacePage, {
  buildAdvanceWorkspaceSearch,
  resolveAdvanceWorkspaceView,
} from './AdvanceWorkspacePage';

vi.mock('./AdminAdvancesPage', () => ({
  default: ({ embedded }: { embedded?: boolean }) => (
    <div>Advance requests panel · {embedded ? 'embedded' : 'standalone'}</div>
  ),
}));

vi.mock('./AdminAdvanceSettlementsPage', () => ({
  default: ({ embedded }: { embedded?: boolean }) => (
    <div>Advance settlements panel · {embedded ? 'embedded' : 'standalone'}</div>
  ),
}));

// SIL-779 — the Báo cáo hoàn ứng merges into this workspace as its fourth
// view; the report's own contract is pinned by its dedicated suite.
vi.mock('./accounting/OpsReconciliationReportPage', () => ({
  default: ({ embedded }: { embedded?: boolean }) => (
    <div>Reconciliation report panel · {embedded ? 'embedded' : 'standalone'}</div>
  ),
}));

function renderWorkspace(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <AdvanceWorkspacePage />
    </MemoryRouter>,
  );
}

describe('AdvanceWorkspacePage', () => {
  it('defaults invalid or missing view values to advance requests', () => {
    expect(resolveAdvanceWorkspaceView(null)).toBe('requests');
    expect(resolveAdvanceWorkspaceView('unknown')).toBe('requests');
    expect(resolveAdvanceWorkspaceView('settlements')).toBe('settlements');
  });

  it('switches views without carrying a stale focus target', () => {
    const search = buildAdvanceWorkspaceSearch(
      new URLSearchParams('view=requests&focus=17&fdur=900&source=agent'),
      'settlements',
    );
    expect(search).toBe('?view=settlements&source=agent');
  });

  it('renders the request workflow as the canonical default', () => {
    renderWorkspace('/advances');
    expect(screen.getByRole('heading', { level: 1, name: 'Tạm ứng & hoàn ứng' })).toBeTruthy();
    // Design law 2026-09-29 — one page heading: the screen name is THE
    // heading, rendered exactly once, and the active tab label never rides a
    // second heading beside it (the old section h2 repeat is gone).
    expect(screen.getAllByRole('heading', { name: 'Tạm ứng & hoàn ứng' })).toHaveLength(1);
    expect(screen.getAllByRole('heading')).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: /Yêu cầu tạm ứng/ })).toBeNull();
    expect(screen.getByText('Advance requests panel · embedded')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Yêu cầu tạm ứng/ }).getAttribute('aria-selected')).toBe('true');
    // Maker-checker removal: the approval-center surface is gone entirely.
    expect(screen.queryByRole('link', { name: /Trung tâm phê duyệt/ })).toBeNull();
  });

  it('renders the settlement workflow from the durable query-backed view', () => {
    renderWorkspace('/advances?view=settlements');
    expect(screen.getByText('Advance settlements panel · embedded')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Phiếu hoàn ứng/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('SIL-779: renders the merged Báo cáo hoàn ứng as an embedded workspace view', () => {
    renderWorkspace('/advances?view=report');
    expect(screen.getByText('Reconciliation report panel · embedded')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Báo cáo hoàn ứng/ }).getAttribute('aria-selected')).toBe('true');
    // The active tab label is the view's ONLY name (design law 2026-09-29) —
    // the old section h2 that repeated it verbatim as a second heading is
    // gone; the screen name stays the page's single heading.
    expect(screen.queryByRole('heading', { name: 'Báo cáo hoàn ứng' })).toBeNull();
    expect(screen.getAllByRole('heading', { name: 'Tạm ứng & hoàn ứng' })).toHaveLength(1);
  });
});
