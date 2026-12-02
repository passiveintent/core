/**
 * Copyright (c) 2026 Purushottam <purushottam@passiveintent.dev>
 *
 * This source code is licensed under the AGPL-3.0-only license found in the
 * LICENSE file in the root directory of this source tree.
 */

import type { StorageAdapter } from '../adapters.js';

export type AssignmentGroup = 'treatment' | 'control';

/** Storage key suffix for the persisted holdout assignment. */
export const HOLDOUT_KEY_SUFFIX = ':holdout';

interface StoredAssignment {
  /** Assigned group. */
  g: AssignmentGroup;
  /** Holdout percentage the assignment was drawn under. */
  p: number;
}

/** `null` = nothing stored; `'foreign'` = something else lives under the key. */
function parseStored(raw: string | null): StoredAssignment | 'foreign' | null {
  if (raw === null || raw === undefined) return null;
  try {
    const v = JSON.parse(raw) as Partial<StoredAssignment> | null;
    if (
      v !== null &&
      typeof v === 'object' &&
      (v.g === 'treatment' || v.g === 'control') &&
      typeof v.p === 'number' &&
      Number.isFinite(v.p)
    ) {
      return { g: v.g, p: v.p };
    }
  } catch {
    /* not JSON */
  }
  return 'foreign';
}

/**
 * `true` when `resolveAssignmentGroup` would read storage for these settings:
 * a sticky, fractional (0 < percentage < 100) holdout.
 */
export function holdoutUsesStorage(percentage: number, sticky: boolean): boolean {
  return sticky && percentage > 0 && percentage < 100;
}

export interface ResolvedAssignment {
  group: AssignmentGroup;
  /** Serialized assignment to write under the holdout key, or `null`. */
  toPersist: string | null;
  /** Set when reading the stored assignment threw. */
  readError?: unknown;
}

/**
 * Resolve the A/B holdout group for this engine instance.
 *
 * A per-instance random draw re-assigns the same user on every page load in a
 * multi-page app, which mixes control and treatment exposure for one person
 * and biases lift estimates. With `sticky` (the default) the assignment is
 * persisted under `<storageKey>:holdout` and reused while the holdout
 * percentage is unchanged. Changing the percentage re-draws.
 *
 * Only fractional holdouts (0 < percentage < 100) are read or persisted; 0
 * and 100 are deterministic and leave any stored assignment untouched, so
 * returning to the same fractional percentage keeps each visitor's arm.
 * `NaN` is treated as 0.
 *
 * A value under the key that is not a holdout record (for example another
 * manager's graph whose `storageKey` happens to end in `:holdout`) is never
 * overwritten: the group is drawn for this instance only.
 *
 * Read failures fall back to a fresh draw and are returned as `readError`;
 * this function never throws.
 */
export function resolveAssignmentGroup(
  storage: StorageAdapter,
  key: string,
  percentage: number,
  sticky: boolean,
  random: () => number = Math.random,
): ResolvedAssignment {
  const pct = Number.isNaN(percentage) ? 0 : percentage;
  if (pct <= 0) return { group: 'treatment', toPersist: null };
  if (pct >= 100) return { group: 'control', toPersist: null };

  const group: AssignmentGroup = random() * 100 < pct ? 'control' : 'treatment';
  if (!sticky) return { group, toPersist: null };

  let stored: StoredAssignment | 'foreign' | null;
  try {
    stored = parseStored(storage.getItem(key));
  } catch (err) {
    return { group, toPersist: JSON.stringify({ g: group, p: pct }), readError: err };
  }
  if (stored === 'foreign') return { group, toPersist: null };
  if (stored !== null && stored.p === pct) return { group: stored.g, toPersist: null };
  return { group, toPersist: JSON.stringify({ g: group, p: pct }) };
}
