/**
 * Copyright (c) 2026 Purushottam <purushottam@passiveintent.dev>
 *
 * This source code is licensed under the AGPL-3.0-only license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * `@passiveintent/core/extensions` — opt-in integrations that build on the
 * engine's public API. Shipped as a separate entry point so the main bundle
 * size is unchanged for apps that do not use them.
 *
 * ```ts
 * import { enableSpeculativeNavigation, createSessionContextRecorder } from '@passiveintent/core/extensions';
 * ```
 */

export { enableSpeculativeNavigation } from './speculation.js';
export type { SpeculationSource, SpeculativeNavigationOptions } from './speculation.js';

export { createSessionContextRecorder } from './session-context.js';
export type {
  SessionContext,
  SessionContextRecorder,
  SessionContextRecorderOptions,
  SessionContextSource,
  SessionSignal,
  SessionSignalType,
} from './session-context.js';

export { createOutcomeRecorder, computeLift } from './outcome.js';
export type {
  LiftArm,
  LiftOptions,
  LiftResult,
  OutcomeRecord,
  OutcomeRecorder,
  OutcomeRecorderOptions,
  OutcomeSignal,
  OutcomeSource,
} from './outcome.js';
