// SIL-1362 (PRC-01) — the weight slot in the freight-preview key.
//
// QA fail 29/11 (build 134baa67): the form called GET /api/pricing/freight-preview
// exactly ONCE per session — at blank weight, without cargoWeightKg — and never
// re-called after the TRỌNG LƯỢNG cell committed valid kg, so the cached
// MISSING_INPUT 'Thiếu trọng tải hàng' stuck at 19.999/20.000/20.001 kg too.
// The engine prices the LIGHT/HEAVY band off cargoWeightKg, so a weight change
// MUST be a new query: blank→kg re-prices, kg→blank returns to the gap state.
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';

vi.mock('../api/pricingClient', () => ({
  pricingClient: { previewFreight: vi.fn() },
}));

import { pricingClient } from '../api/pricingClient';
import { useFreightPreview } from './usePricingQueries';
import type { FreightPreviewInput } from '../api/pricingClient';

const previewMock = vi.mocked(pricingClient.previewFreight);

const baseInput: FreightPreviewInput = {
  customerId: 1,
  routeId: 2,
  vehicleSizeClassCode: 'CONT20',
  transportDate: '2026-09-10',
};

function renderPreview() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook((input: FreightPreviewInput | null) => useFreightPreview(input), {
    wrapper,
    initialProps: { ...baseInput, cargoWeightKg: null } as FreightPreviewInput | null,
  });
}

beforeEach(() => previewMock.mockReset());

describe('useFreightPreview — cargoWeightKg rides the query (SIL-1362)', () => {
  it('re-calls the preview when the weight commits — blank → 19999 kg', async () => {
    previewMock.mockResolvedValue({ readiness: 'MISSING_INPUT', message: 'Thiếu trọng tải hàng', missingInput: 'trọng tải hàng' } as never);
    const { rerender } = renderPreview();

    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(1));
    expect(previewMock).toHaveBeenLastCalledWith(expect.objectContaining({ cargoWeightKg: null }));

    rerender({ ...baseInput, cargoWeightKg: 19999 });

    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(2));
    expect(previewMock).toHaveBeenLastCalledWith(expect.objectContaining({ cargoWeightKg: 19999 }));
  });

  it('returns to the missing-weight gap when the weight clears — 20000 → blank', async () => {
    previewMock.mockResolvedValue({ readiness: 'AUTO', total: 4638000 } as never);
    const { rerender } = renderPreview();

    rerender({ ...baseInput, cargoWeightKg: 20000 });
    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(2));
    expect(previewMock).toHaveBeenLastCalledWith(expect.objectContaining({ cargoWeightKg: 20000 }));

    rerender({ ...baseInput, cargoWeightKg: null });
    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(3));
    expect(previewMock).toHaveBeenLastCalledWith(expect.objectContaining({ cargoWeightKg: null }));
  });

  it('an unchanged weight is ONE query — no refetch churn on re-render', async () => {
    previewMock.mockResolvedValue({ readiness: 'AUTO', total: 4638000 } as never);
    const { rerender } = renderPreview();

    rerender({ ...baseInput, cargoWeightKg: 20001 });
    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(2));

    rerender({ ...baseInput, cargoWeightKg: 20001 });
    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(2));
  });
});
