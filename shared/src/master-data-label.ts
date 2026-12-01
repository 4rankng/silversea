// SIL-1511 (LCL-03) — ONE identity-label law for master data (routes,
// customers, sites) across every picker, list and operator-visible
// diagnostic. Mirrors the backend display law `operationalName`
// (backend/src/db/master-data-name.ts: trimmed shortName, else the full
// name), so the same row renders the same identity in the tariff picker,
// the tariff grid and the quote lookup — the QA repro saw
// 'KCN ĐÔNG VĂN, HÀ NAM' in the picker but 'KCN Đồng Văn, Ninh Bình' in
// the saved row's grid because each surface picked its own field.
//
// Same-name disambiguation: two routes named 'KCN Đồng Văn' (Hà Nam vs
// Ninh Bình) must stay distinguishable in every picker/list. Labels carry
// the distinguishing part — the names themselves carry the provinces — so
// entries whose labels normalize equal fall back to the full name, then
// name + business code, and only as an explicit last resort name + id.

export interface MasterDataNamed {
  id: number;
  name: string;
  shortName?: string | null;
  code?: string | null;
}

/** House operational display law — trimmed shortName, else the full name. */
export function operationalLabel(entity: MasterDataNamed): string {
  return entity.shortName?.trim() || entity.name;
}

/**
 * The identity comparison key (trimmed, whitespace-collapsed, case-folded).
 * The disambiguation equality law: two labels are "the same identity" iff
 * their keys are equal. Shared with name matchers so lookup, picker and
 * grid never disagree on what counts as a duplicate label.
 */
export function identityLabelKey(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Identity labels for a whole picker/list: the operational label per entry,
 * with explicit disambiguation inside each normalized-equal collision group.
 */
export function identityLabels<T extends MasterDataNamed>(items: readonly T[]): Map<number, string> {
  const operational = new Map<number, string>();
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const label = operationalLabel(item);
    operational.set(item.id, label);
    const key = identityLabelKey(label);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }

  const out = new Map<number, string>();
  for (const group of groups.values()) {
    if (group.length < 2) {
      for (const item of group) out.set(item.id, operational.get(item.id)!);
      continue;
    }
    // Collision: escalate the label until it distinguishes the group —
    // full name (carries the province) → name + business code → name + id.
    const members = group.map((item) => ({
      item,
      name: item.name.trim(),
      code: item.code?.trim() || '',
    }));
    const tiers: Array<Array<string | null>> = [
      members.map((m) => m.name || null),
      members.map((m) => (m.name && m.code ? `${m.name} (${m.code})` : null)),
      members.map((m) => `${m.name || operational.get(m.item.id)!} (#${m.item.id})`),
    ];
    let resolved = false;
    for (const tier of tiers) {
      if (tier.some((label) => label == null)) continue;
      const keys = tier.map((label) => identityLabelKey(label!));
      if (new Set(keys).size !== keys.length) continue;
      members.forEach((m, index) => out.set(m.item.id, tier[index]!));
      resolved = true;
      break;
    }
    if (!resolved) {
      // Unreachable — the id tier is always unique — kept as a total guard.
      for (const m of members) out.set(m.item.id, `#${m.item.id}`);
    }
  }
  return out;
}

/** The identity label of ONE entry in the context of its siblings. */
export function identityLabel<T extends MasterDataNamed>(item: T, siblings: readonly T[]): string {
  const all = [item, ...siblings.filter((sibling) => sibling.id !== item.id)];
  return identityLabels(all).get(item.id)!;
}
