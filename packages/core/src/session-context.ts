/**
 * Copyright (c) 2026 Purushottam <purushottam@passiveintent.dev>
 *
 * This source code is licensed under the AGPL-3.0-only license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * Session context — a compact, structured summary of what the engine has
 * observed in the current session, designed to be handed to an LLM (an
 * on-device model such as Chrome's built-in Prompt API, or a server-side
 * model) or to any rules layer that wants more than one event at a time.
 *
 * ```ts
 * const intent = createBrowserIntent();
 * const ctx = createSessionContextRecorder(intent, {
 *   allowPredictions: (s) => PUBLIC_ROUTES.has(s),
 * });
 *
 * // later, e.g. when the user opens a support widget:
 * const answer = await session.prompt(
 *   `You are a shopping assistant.\n${ctx.toPrompt()}\nUser: ${question}`,
 * );
 * ```
 *
 * Privacy notes:
 *  - Nothing is transmitted by this module. Where the summary goes is the
 *    host application's decision, and sending it off-device is an egress the
 *    host must disclose like any other.
 *  - Contains only normalized state labels and numeric signal values — no
 *    timestamps of wall-clock time, no user identifiers.
 *  - Likely-next predictions are included only for states that pass the
 *    `allowPredictions` predicate (the same fail-closed contract as
 *    `predictNextStates`). Without it, `likelyNext` is always empty.
 */

import type { IntentEventMap, PassiveIntentTelemetry } from './types/events.js';

/** Minimal engine surface required (satisfied by `IntentManager`). */
export interface SessionContextSource {
  on<K extends keyof IntentEventMap>(
    event: K,
    listener: (payload: IntentEventMap[K]) => void,
  ): () => void;
  predictNextStates(
    threshold: number,
    sanitize: (state: string) => boolean,
  ): { state: string; probability: number }[];
  getTelemetry(): PassiveIntentTelemetry;
}

export type SessionSignalType =
  | 'high_entropy'
  | 'trajectory_anomaly'
  | 'dwell_time_anomaly'
  | 'hesitation_detected'
  | 'exit_intent'
  | 'attention_return'
  | 'user_idle'
  | 'user_resumed'
  | 'bot_detected';

export interface SessionSignal {
  type: SessionSignalType;
  /** State the signal refers to. */
  state: string;
  /** Primary magnitude, when the signal has one (z-score, normalized entropy, ms). */
  value?: number;
  /** Milliseconds since the recorder was created. */
  atMs: number;
}

export interface SessionContext {
  /** Most recent state, or `null` before the first `track()`. */
  currentState: string | null;
  /** Recent states, oldest first, capped at `maxTrajectory`. */
  trajectory: string[];
  /** Allowlisted likely next states, highest probability first. */
  likelyNext: { state: string; probability: number }[];
  /** Recent signals, oldest first, capped at `maxSignals`. */
  recentSignals: SessionSignal[];
  /**
   * Coarse friction level derived from recent signals:
   * `none` → no anomaly signals; `low` → exploratory only (entropy, idle);
   * `elevated` → dwell or trajectory anomaly; `high` → hesitation detected or
   * two or more elevated signals on the current state.
   */
  friction: 'none' | 'low' | 'elevated' | 'high';
  botSuspected: boolean;
  /** Milliseconds since the recorder was created. */
  sessionMs: number;
}

export interface SessionContextRecorderOptions {
  /** Max states kept in `trajectory`. Default `8`. */
  maxTrajectory?: number;
  /** Max entries kept in `recentSignals`. Default `10`. */
  maxSignals?: number;
  /** Allowlist for `likelyNext`. Without it, predictions are omitted. */
  allowPredictions?: (state: string) => boolean;
  /** Minimum probability for `likelyNext`. Default `0.3`. */
  minProbability?: number;
  /** Clock override for tests. Default `performance.now` or `Date.now`. */
  now?: () => number;
}

export interface SessionContextRecorder {
  /** Snapshot of the current session context. */
  get(): SessionContext;
  /** Compact plain-text rendering of `get()`, suitable for an LLM prompt. */
  toPrompt(): string;
  /** Stop listening to the engine. Further `get()` calls return the last state. */
  dispose(): void;
}

const ELEVATED: ReadonlySet<SessionSignalType> = new Set([
  'trajectory_anomaly',
  'dwell_time_anomaly',
]);

function round(n: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function defaultNow(): () => number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return () => performance.now();
  }
  return () => Date.now();
}

/**
 * Subscribe to an engine and maintain a rolling session summary.
 */
export function createSessionContextRecorder(
  source: SessionContextSource,
  options: SessionContextRecorderOptions = {},
): SessionContextRecorder {
  const maxTrajectory = Math.max(1, Math.floor(options.maxTrajectory ?? 8));
  const maxSignals = Math.max(1, Math.floor(options.maxSignals ?? 10));
  const minProbability = options.minProbability ?? 0.3;
  const allow = options.allowPredictions;
  const now = options.now ?? defaultNow();
  const startedAt = now();

  const trajectory: string[] = [];
  const signals: SessionSignal[] = [];
  let currentState: string | null = null;

  const push = (type: SessionSignalType, state: string, value?: number): void => {
    const entry: SessionSignal = { type, state, atMs: Math.round(now() - startedAt) };
    if (value !== undefined && Number.isFinite(value)) entry.value = round(value);
    signals.push(entry);
    if (signals.length > maxSignals) signals.shift();
  };

  const unsubs: Array<() => void> = [
    source.on('state_change', ({ to }) => {
      currentState = to;
      trajectory.push(to);
      if (trajectory.length > maxTrajectory) trajectory.shift();
    }),
    source.on('high_entropy', (p) => push('high_entropy', p.state, p.normalizedEntropy)),
    source.on('trajectory_anomaly', (p) => push('trajectory_anomaly', p.stateTo, p.zScore)),
    source.on('dwell_time_anomaly', (p) => push('dwell_time_anomaly', p.state, p.zScore)),
    source.on('hesitation_detected', (p) =>
      push('hesitation_detected', p.state, Math.max(p.trajectoryZScore, p.dwellZScore)),
    ),
    source.on('exit_intent', (p) => push('exit_intent', p.state)),
    source.on('attention_return', (p) => push('attention_return', p.state, p.hiddenDuration)),
    source.on('user_idle', (p) => push('user_idle', p.state, p.idleMs)),
    source.on('user_resumed', (p) => push('user_resumed', p.state, p.idleMs)),
    source.on('bot_detected', (p) => push('bot_detected', p.state)),
  ];
  let disposed = false;

  const friction = (): SessionContext['friction'] => {
    if (signals.length === 0) return 'none';
    let elevatedOnCurrent = 0;
    let anyElevated = false;
    let anySignal = false;
    for (let i = 0; i < signals.length; i += 1) {
      const s = signals[i];
      if (s.type === 'hesitation_detected') return 'high';
      if (ELEVATED.has(s.type)) {
        anyElevated = true;
        if (s.state === currentState) elevatedOnCurrent += 1;
      }
      if (s.type === 'high_entropy' || s.type === 'user_idle' || ELEVATED.has(s.type)) {
        anySignal = true;
      }
    }
    if (elevatedOnCurrent >= 2) return 'high';
    if (anyElevated) return 'elevated';
    return anySignal ? 'low' : 'none';
  };

  const get = (): SessionContext => {
    let likelyNext: SessionContext['likelyNext'] = [];
    if (allow && currentState !== null && !disposed) {
      try {
        likelyNext = source
          .predictNextStates(minProbability, allow)
          .slice(0, 3)
          .map(({ state, probability }) => ({ state, probability: round(probability) }));
      } catch {
        likelyNext = [];
      }
    }
    let botSuspected = false;
    try {
      botSuspected = source.getTelemetry().botStatus === 'suspected_bot';
    } catch {
      botSuspected = false;
    }
    return {
      currentState,
      trajectory: trajectory.slice(),
      likelyNext,
      recentSignals: signals.map((s) => ({ ...s })),
      friction: friction(),
      botSuspected,
      sessionMs: Math.round(now() - startedAt),
    };
  };

  const toPrompt = (): string => {
    const c = get();
    const lines = [
      '[session context]',
      `current: ${c.currentState ?? 'unknown'}`,
      `path: ${c.trajectory.length ? c.trajectory.join(' > ') : 'none'}`,
      `friction: ${c.friction}`,
      `session: ${Math.round(c.sessionMs / 1000)}s`,
    ];
    if (c.likelyNext.length) {
      lines.push(
        `likely next: ${c.likelyNext.map((n) => `${n.state} (${n.probability})`).join(', ')}`,
      );
    }
    if (c.recentSignals.length) {
      lines.push(
        `signals: ${c.recentSignals
          .map((s) => `${s.type}@${s.state}${s.value !== undefined ? `=${s.value}` : ''}`)
          .join('; ')}`,
      );
    }
    if (c.botSuspected) lines.push('note: automated traffic suspected');
    return lines.join('\n');
  };

  return {
    get,
    toPrompt,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (let i = 0; i < unsubs.length; i += 1) unsubs[i]();
    },
  };
}
