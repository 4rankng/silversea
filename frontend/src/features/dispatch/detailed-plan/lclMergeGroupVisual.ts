import type { CSSProperties } from 'react';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';

/**
 * Curated high-contrast qualitative palette for LCL merge-group left-edge bars.
 * Every color meets WCAG 1.4.11 (>= 3:1 non-text contrast against #FFFFFF) and
 * stays visually distinct on a dense operational grid.
 */
export const LCL_MERGE_GROUP_PALETTE = [
  '#2563EB',
  '#EA580C',
  '#0D9488',
  '#7C3AED',
  '#DB2777',
  '#CA8A04',
  '#15803D',
  '#B91C1C',
  '#0284C7',
  '#9333EA',
  '#4D7C0F',
  '#9A3412',
] as const;

type LclGroupRowLike = Pick<DispatchDetailPlanRow, 'cargoMode' | 'lcl'>;

/** Returns the active LCL merge-group id for a row, or null for FCL / ungrouped LCL rows. */
export function lclMergeGroupKey(row: LclGroupRowLike): string | null {
  if (row.cargoMode !== 'LCL') return null;
  const groupId = row.lcl?.group?.groupId?.trim();
  return groupId ? groupId : null;
}

/** Deterministic FNV-1a 32-bit hash mapping each merge group to one stable color across sorts, filters, and reloads. */
export function lclMergeGroupColor(groupId: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < groupId.length; i += 1) {
    hash ^= groupId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return LCL_MERGE_GROUP_PALETTE[(hash >>> 0) % LCL_MERGE_GROUP_PALETTE.length];
}

export function lclMergeGroupRowStyle(groupId: string | null): CSSProperties | undefined {
  if (groupId == null) return undefined;
  return { '--lcl-group-bar-color': lclMergeGroupColor(groupId) } as CSSProperties;
}

/**
 * Reorders a row sequence so LCL lots sharing a merge group sit contiguously.
 * Each group anchors at the position of its first-appearing member and sorts its
 * members by group order ascending (preserving input order on missing/equal order).
 * Non-grouped rows keep their relative order untouched. Idempotent.
 */
export function clusterLclMergeGroups<T extends LclGroupRowLike>(rows: readonly T[]): T[] {
  const membersByGroup = new Map<string, Array<{ row: T; index: number; order: number }>>();
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const groupId = lclMergeGroupKey(row);
    if (groupId == null) continue;
    const order = row.lcl?.group?.order ?? Number.MAX_SAFE_INTEGER;
    const list = membersByGroup.get(groupId);
    if (list) list.push({ row, index: i, order });
    else membersByGroup.set(groupId, [{ row, index: i, order }]);
  }
  if (membersByGroup.size === 0) return [...rows];

  const emitted = new Set<string>();
  const result: T[] = [];
  for (const row of rows) {
    const groupId = lclMergeGroupKey(row);
    if (groupId == null) {
      result.push(row);
      continue;
    }
    if (emitted.has(groupId)) continue;
    emitted.add(groupId);
    const members = membersByGroup.get(groupId)!;
    members.sort((a, b) => a.order - b.order || a.index - b.index);
    for (const entry of members) result.push(entry.row);
  }
  return result;
}
