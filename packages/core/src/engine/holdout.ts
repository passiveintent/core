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

function parseStored(raw: string | null): StoredAssignment | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<StoredAssignment>;
    if ((v.g === 'treatment' || v.g === 'control') && typeof v.p === 'number') {
      return { g: v.g, p: v.p };
    }
  } catch {
    /* not ours or corrupt: fall through to a fresh draw */
  }
  return null;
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
 * Only fractional holdouts (0 < percentage < 100) are persisted; 0 and 100
 * are deterministic. Storage failures fall back to a fresh draw and never
 * throw.
 *
 * @returns the group plus the serialized value to write, if any.
 */
export function resolveAssignmentGroup(
  storage: StorageAdapter,
  key: string,
  percentage: number,
  sticky: boolean,
  random: () => number = Math.random,
): { group: AssignmentGroup; toPersist: string | null } {
  if (percentage <= 0) return { group: 'treatment', toPersist: null };
  if (percentage >= 100) return { group: 'control', toPersist: null };

  if (sticky) {
    let stored: StoredAssignment | null = null;
    try {
      stored = parseStored(storage.getItem(key));
    } catch {
      stored = null;
    }
    if (stored && stored.p === percentage) return { group: stored.g, toPersist: null };
  }

  const group: AssignmentGroup = random() * 100 < percentage ? 'control' : 'treatment';
  const toPersist = sticky ? JSON.stringify({ g: group, p: percentage }) : null;
  return { group, toPersist };
}
