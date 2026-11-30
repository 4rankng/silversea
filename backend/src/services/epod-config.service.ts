import { eq } from 'drizzle-orm';
import { db } from '../db';
import * as s from '../db/schema';
import { epodConfigSchema, type EpodConfig } from '@tingting/shared';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** CR12-05 (SIL-1466) — app_settings row behind the runtime e-POD switch. */
export const EPOD_REQUIRE_ON_COMPLETE_KEY = 'epod.require_on_complete';

export async function getEpodConfigFrom(
  q: typeof db | Tx = db,
): Promise<EpodConfig> {
  const [row] = await q.select({ value: s.appSettings.value })
    .from(s.appSettings)
    .where(eq(s.appSettings.key, EPOD_REQUIRE_ON_COMPLETE_KEY))
    .limit(1);
  return epodConfigSchema.parse({ requireEpodOnComplete: row?.value === 'true' });
}

export async function getEpodConfig(
  q: typeof db | Tx = db,
): Promise<EpodConfig> {
  return getEpodConfigFrom(q);
}

export async function getEpodConfigUpdatedAt(
  q: typeof db | Tx = db,
): Promise<string | null> {
  const [row] = await q.select({ updatedAt: s.appSettings.updatedAt })
    .from(s.appSettings)
    .where(eq(s.appSettings.key, EPOD_REQUIRE_ON_COMPLETE_KEY))
    .limit(1);
  return row?.updatedAt?.toISOString() ?? null;
}

export async function saveEpodConfig(
  next: EpodConfig,
  q: typeof db | Tx = db,
): Promise<{ settings: EpodConfig; updatedAt: string }> {
  const now = new Date();
  await q.insert(s.appSettings)
    .values({ key: EPOD_REQUIRE_ON_COMPLETE_KEY, value: String(next.requireEpodOnComplete) })
    .onConflictDoUpdate({
      target: s.appSettings.key,
      set: { value: String(next.requireEpodOnComplete), updatedAt: now },
    });
  return { settings: next, updatedAt: now.toISOString() };
}
