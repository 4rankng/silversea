// QA 29 Nov 006 REP-02 — the monthly export URL carries the selected
// tractor; omitting it exported the whole fleet for a single-tractor filter.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getBlob } = vi.hoisted(() => ({ getBlob: vi.fn() }));

vi.mock('../lib/api', () => ({
  api: { getBlob },
}));

import { fleetProductivityClient } from './fleetProductivityClient';

describe('getMonthlyExportBlob — truckId rides the query (QA 29 Nov 006 REP-02)', () => {
  beforeEach(() => getBlob.mockReset());

  it('appends truckId when a tractor is selected', async () => {
    getBlob.mockResolvedValueOnce(new Blob(['bc']));
    await fleetProductivityClient.getMonthlyExportBlob(2026, 11, 9);
    expect(getBlob).toHaveBeenCalledWith(
      '/fleet/productivity/monthly/export?year=2026&month=11&truckId=9',
    );
  });

  it('stays fleet-wide when no tractor is selected', async () => {
    getBlob.mockResolvedValueOnce(new Blob(['bc']));
    await fleetProductivityClient.getMonthlyExportBlob(2026, 11, undefined);
    expect(getBlob).toHaveBeenCalledWith(
      '/fleet/productivity/monthly/export?year=2026&month=11',
    );
  });
});
