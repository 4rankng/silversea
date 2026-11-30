// CR12-05 (SIL-1466) — the runtime `require_epod_on_complete` switch.
// Law under test:
//   1. `epod.require_on_complete` (app_settings KV, via
//      epod-config.service) parses STRICTLY: absent row / 'false' / garbage
//      all read false (UAT default — photos optional at completion); only
//      the literal 'true' arms the two-group gate.
//   2. getMissingRequiredPodTypesForCompletion reads the lot's OWN
//      mode-aware required set (SIL-1110 — hàng lẻ owes the biên bản alone)
//      against the LATEST submission's files, so the server gate answers
//      exactly what the driver's screen renders.
//   3. Filesystem pins: the completion gate consults the switch AFTER the
//      milestone gate (409 lists the missing e-POD labels); the driver
//      screens gate on the flag with the fail-safe required default while
//      loading; the switch surfaces in the driver router, the config
//      singleton router, and the admin settings page.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { TripPodFileType } from '@tingting/shared';

import { getEpodConfigFrom } from '../../services/epod-config.service';
import { getMissingRequiredPodTypesForCompletion } from '../../services/trip-pod.service';

const BACKEND_ROOT = resolve(import.meta.dirname, '../../..');

type StubRow = { value?: string | null };

function settingsExecutor(rows: StubRow[]) {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => rows,
        }),
      }),
    }),
  } as unknown as Parameters<typeof getEpodConfigFrom>[0];
}

describe('CR12-05 — epod.require_on_complete parses strictly (default OFF)', () => {
  test('absent row reads false — UAT default keeps photos optional', async () => {
    const settings = await getEpodConfigFrom(settingsExecutor([]));
    assert.equal(settings.requireEpodOnComplete, false);
  });

  test("only the literal 'true' arms the gate", async () => {
    assert.equal((await getEpodConfigFrom(settingsExecutor([{ value: 'true' }]))).requireEpodOnComplete, true);
    assert.equal((await getEpodConfigFrom(settingsExecutor([{ value: 'false' }]))).requireEpodOnComplete, false);
    assert.equal((await getEpodConfigFrom(settingsExecutor([{ value: 'TRUE' }]))).requireEpodOnComplete, false);
    assert.equal((await getEpodConfigFrom(settingsExecutor([{ value: null }]))).requireEpodOnComplete, false);
  });
});

type PodStub = {
  cargoMode?: string | null | undefined;
  submission?: { id: number } | undefined;
  files: Array<{ fileType: string }>;
};

function podExecutor(stub: PodStub) {
  return {
    select: (projection: Record<string, unknown> | undefined) => ({
      from: () => ({
        where: () => {
          if (projection != null && 'cargoMode' in projection) {
            return { limit: async () => (stub.cargoMode === undefined ? [] : [{ cargoMode: stub.cargoMode }]) };
          }
          if (projection != null && 'id' in projection) {
            return {
              orderBy: () => ({
                limit: async () => (stub.submission === undefined ? [] : [stub.submission]),
              }),
            };
          }
          const files = Promise.resolve(stub.files);
          return {
            limit: () => files,
            then: (
              onFulfilled?: (value: Array<{ fileType: string }>) => unknown,
              onRejected?: (reason: unknown) => unknown,
            ) => files.then(onFulfilled, onRejected),
          };
        },
      }),
    }),
  } as unknown as Parameters<typeof getMissingRequiredPodTypesForCompletion>[2];
}

describe('CR12-05 — completion e-POD gap is mode-aware over the latest submission', () => {
  test('no submission at all → the lot owes its whole required set', async () => {
    const missing = await getMissingRequiredPodTypesForCompletion(1, 10, podExecutor({ submission: undefined, files: [] }));
    assert.deepEqual(missing.sort(), [TripPodFileType.SIGNED_DELIVERY_NOTE, TripPodFileType.YARD_OR_DROP_RECEIPT].sort());
  });

  test('hàng lẻ (LCL) owes the biên bản alone — no phantom phiếu bãi demand', async () => {
    const missing = await getMissingRequiredPodTypesForCompletion(1, 10, podExecutor({
      cargoMode: 'LCL',
      submission: { id: 7 },
      files: [],
    }));
    assert.deepEqual(missing, [TripPodFileType.SIGNED_DELIVERY_NOTE]);
  });

  test('FCL with only the phiếu bãi uploaded still owes the biên bản', async () => {
    const missing = await getMissingRequiredPodTypesForCompletion(1, 10, podExecutor({
      cargoMode: 'FCL',
      submission: { id: 7 },
      files: [{ fileType: TripPodFileType.YARD_OR_DROP_RECEIPT }],
    }));
    assert.deepEqual(missing, [TripPodFileType.SIGNED_DELIVERY_NOTE]);
  });

  test('complete evidence set → nothing missing, the gate lets completion through', async () => {
    const missing = await getMissingRequiredPodTypesForCompletion(1, 10, podExecutor({
      cargoMode: 'FCL',
      submission: { id: 7 },
      files: [
        { fileType: TripPodFileType.YARD_OR_DROP_RECEIPT },
        { fileType: TripPodFileType.SIGNED_DELIVERY_NOTE },
      ],
    }));
    assert.deepEqual(missing, []);
  });
});

describe('CR12-05 — wiring pins (the switch is read everywhere it must be)', () => {
  const fulfillmentSource = readFileSync(resolve(BACKEND_ROOT, 'src/services/driver-fulfillment.service.ts'), 'utf8');
  const detailSource = readFileSync(resolve(BACKEND_ROOT, '../frontend/src/pages/DriverTripDetailPage.tsx'), 'utf8');
  const podSource = readFileSync(resolve(BACKEND_ROOT, '../frontend/src/pages/DriverTripPodPage.tsx'), 'utf8');

  test('BE completion gate consults the switch after the milestone gate', () => {
    assert.ok(fulfillmentSource.includes('epodConfig.requireEpodOnComplete'), 'gate must read requireEpodOnComplete');
    assert.ok(fulfillmentSource.includes('Còn thiếu ảnh e-POD:'), 'the 409 must name the missing e-POD groups');
  });

  test('driver detail screen: fail-safe required default + optional relabel', () => {
    assert.ok(detailSource.includes("epodConfig ? epodConfig.requireEpodOnComplete : true"), 'loading/failure keeps the REQUIRED law armed');
    assert.ok(detailSource.includes('epodRequired ? missingPodFilesMessage'), 'block is switch-conditional');
    assert.ok(detailSource.includes('Tùy chọn / Chưa có'), 'optional evidence notice label');
    assert.ok(detailSource.includes('(epodRequired && !podReady)'), 'button disabled is switch-conditional');
  });

  test('e-POD screen: submit + complete blocks and the optional copy', () => {
    assert.ok(podSource.includes('epodRequired ? missingPodFilesMessage'), 'submit block is switch-conditional');
    assert.ok(podSource.includes('(epodRequired && !podReady)'), 'completion block is switch-conditional');
    assert.ok(podSource.includes('TÙY CHỌN theo cấu hình'), 'optional footer copy');
  });

  test('the switch is reachable: driver read, config singleton, admin UI', () => {
    const driverRouter = readFileSync(resolve(BACKEND_ROOT, 'src/routes/driver.ts'), 'utf8');
    const configRouter = readFileSync(resolve(BACKEND_ROOT, 'src/routes/config/operational-config.routes.ts'), 'utf8');
    const configPage = readFileSync(resolve(BACKEND_ROOT, '../frontend/src/pages/config/AppSettingsConfigPage.tsx'), 'utf8');
    assert.ok(driverRouter.includes("router.get('/epod-config'"), 'GET /api/driver/me/epod-config');
    assert.ok(configRouter.includes("router.get('/epod-config'"), 'GET /api/epod-config');
    assert.ok(configRouter.includes("router.put('/epod-config'"), 'PUT /api/epod-config');
    assert.ok(configRouter.includes('requireRoles(Role.ADMIN)'), 'PUT is ADMIN-only');
    assert.ok(configPage.includes('<EpodConfigSection />'), 'admin toggle section mounted');
  });
});
