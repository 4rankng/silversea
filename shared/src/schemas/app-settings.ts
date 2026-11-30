import { z } from 'zod';

const creditWarningThresholdSchema = z.number()
  .min(0.01, 'Ngưỡng cảnh báo phải lớn hơn 0')
  .max(0.99, 'Ngưỡng cảnh báo phải nhỏ hơn 1');

const vndCapSchema = z.number()
  .int('Ngưỡng tiền phải là số nguyên VND')
  .min(0, 'Ngưỡng tiền không được âm');

/** Runtime feature switches exposed in the Admin application-settings page. */
export const appSettingsSchema = z.object({
  // Q01/Q02: default early-warning threshold used when a customer does not
  // define its own override (e.g. 0.8 = 80%).
  creditWarningThresholdDefault: creditWarningThresholdSchema.default(0.8),
  // Q02: max VND over-limit amount that tier-1 finance approval can cover.
  // 0 keeps the system fail-closed until the business configures a cap.
  creditTierOneAmountCap: vndCapSchema.default(0),
  // Q09: null closes salary for the whole company. A positive business-unit
  // id limits readiness and the close total to active drivers linked to that
  // configured payroll unit.
  salaryPayrollBusinessUnitId: z.number().int().positive().nullable().default(null),
});

/**
 * CR12-05 (SIL-1466) — driver-trip completion e-POD switch. Kept OUT of
 * `appSettingsSchema` on purpose: the admin PUT persists only the governed
 * financial trio, so a field added there would parse but silently never
 * save. This schema rides the dedicated /api/epod-config singleton instead
 * (same storage table, own endpoint, driver-reachable read).
 *
 * false (default, UAT): [Hoàn tất] works with 0 e-POD photos. true
 * (Go-live): the two-group evidence set blocks submit + complete again —
 * FE buttons AND the server-side completion gate, no code change needed.
 */
export const epodConfigSchema = z.object({
  requireEpodOnComplete: z.boolean().default(false),
});

export type EpodConfig = z.infer<typeof epodConfigSchema>;

export type AppSettings = z.infer<typeof appSettingsSchema>;
