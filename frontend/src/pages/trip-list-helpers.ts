/**
 * TripListPage — refactored to use the design-system + features/trips
 * extraction. The page is now a thin orchestrator (~200 LOC instead of 942):
 *
 *   1. Read URL/month state.
 *   2. Drive the query state via `useTableQueryState`.
 *   3. Render the page chrome (hero, filters, table card).
 *   4. Pass column definitions + mobile card renderer from features/trips.
 *
 * All previously-inlined helpers (buildTripCode, calcConsumption, missing
 * indicators, data completeness, status pill class map, export-to-CSV)
 * now live in `features/trips/`. Column definitions live in
 * `features/trips/tripColumns.tsx`. The mobile card lives in
 * `features/trips/TripMobileCard.tsx`.
 *
 * This refactor is **behavior-preserving**: same data, same columns,
 * same mobile layout, same filter pills, same export.
 */
import { FuelMode, TripStatus, type TripDetail, type UpdateTripFiguresRequest } from '@tingting/shared';
import type { TripQuickEditDraft } from '../features/trips';

export function draftNumber(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return '';
  return String(n).replace(/\.00$/, '');
}

export function parseDraftNumber(value: string): number | undefined {
  const normalized = value.replace(/[^\d.,]/g, '').replace(',', '.');
  if (!normalized) return undefined;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : undefined;
}

export function quickDraftFromTrip(trip: TripDetail): TripQuickEditDraft {
  return {
    fuelLiters: draftNumber(trip.fuelLitersOverride ?? trip.fuelLiters),
    roadAllowance: draftNumber(trip.roadAllowanceOverride ?? trip.totalRoadAllowance),
    driverSalary: draftNumber(trip.driverSalary),
    revenue: draftNumber(trip.revenue),
  };
}

export function isEditableInQuickMode(trip: TripDetail): boolean {
  // O2C: costs stay editable after COMPLETED; only CANCELED is non-editable.
  return trip.status !== TripStatus.CANCELED;
}

export function draftChanged(trip: TripDetail, draft?: TripQuickEditDraft): boolean {
  if (!draft) return false;
  const original = quickDraftFromTrip(trip);
  return draft.fuelLiters !== original.fuelLiters
    || draft.roadAllowance !== original.roadAllowance
    || draft.driverSalary !== original.driverSalary
    || draft.revenue !== original.revenue;
}

export function figuresPayloadFromDraft(trip: TripDetail, draft: TripQuickEditDraft): UpdateTripFiguresRequest {
  const original = quickDraftFromTrip(trip);
  const fuelLiters = parseDraftNumber(draft.fuelLiters);
  const roadAllowance = parseDraftNumber(draft.roadAllowance);
  const driverSalary = parseDraftNumber(draft.driverSalary);
  const revenue = parseDraftNumber(draft.revenue);
  const fuelLitersChanged = draft.fuelLiters !== original.fuelLiters;
  const roadAllowanceChanged = draft.roadAllowance !== original.roadAllowance;
  const driverSalaryChanged = draft.driverSalary !== original.driverSalary;
  const revenueChanged = draft.revenue !== original.revenue;

  // SIL-2142 — the quick edit sends the DELTA: only the columns the operator
  // changed, plus the schema-required echoes (legs/version/fuelMode). The
  // governed completed-trip funnel scope-checks a dispatcher's payload
  // against the trip's stored row, so the old full-figure echo (built with
  // null→0 coercions) refused untouched rows wholesale; a delta cannot trip
  // the guard, and the server keeps every absent key's stored value
  // (updateTripFigures keep-current law). fuelMode stays an explicit echo:
  // the schema requires it and an unchanged echo passes the guard unchanged.
  return {
    legs: (trip.legs ?? []).map((leg) => ({
      sequence: leg.sequence,
      origin: leg.origin,
      destination: leg.destination,
      km: Number(leg.km),
      loadingType: leg.loadingType,
    })),
    version: trip.version,
    fuelMode: fuelLitersChanged ? FuelMode.FLAT_RATE : trip.fuelMode,
    ...(fuelLitersChanged
      ? { fuelLitersOverride: fuelLiters ?? null }
      : {}),
    ...(roadAllowanceChanged
      ? { roadAllowanceOverride: roadAllowance ?? null }
      : {}),
    ...(driverSalaryChanged
      ? { driverSalary: driverSalary ?? 0 }
      : {}),
    ...(revenueChanged
      ? { revenue: revenue ?? 0 }
      : {}),
  };
}

export function columnClass(columnId: string): string {
  if (columnId === 'truck') return 'col-truck';
  if (columnId === 'route') return 'col-route';
  if (columnId === 'container') return 'col-container';
  if (columnId === 'consumption') return 'col-consumption';
  if (columnId === 'road') return 'col-road right';
  if (columnId === 'revenue') return 'col-revenue right';
  if (columnId === 'driverSalary') return 'col-driver-salary right';
  if (columnId === 'totalCost') return 'col-total-cost right';
  if (columnId === 'grossProfit') return 'col-gross-profit right';
  if (columnId === 'status') return 'col-status center';
  return '';
}
