/**
 * Copyright (c) 2026 Purushottam <purushottam@passiveintent.dev>
 *
 * This source code is licensed under the AGPL-3.0-only license found in the
 * LICENSE file in the root directory of this source tree.
 */

export const DEFAULT_STORAGE_KEY = 'passive-intent';
export const DEFAULT_NAMESPACE = 'passiveintent:';

/**
 * Default key used by `createBrowserIntent()` and `IntentEngine` before the
 * defaults were unified on `DEFAULT_STORAGE_KEY`. When an engine runs with the
 * default key and finds nothing stored under it, it falls back to reading this
 * key once so existing installs keep their learned graph after upgrading. The
 * next persist writes under `DEFAULT_STORAGE_KEY`.
 */
export const LEGACY_ENGINE_STORAGE_KEY = 'passive-intent-engine';
