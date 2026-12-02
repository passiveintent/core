/**
 * Copyright (c) 2026 Purushottam <purushottam@passiveintent.dev>
 *
 * This source code is licensed under the AGPL-3.0-only license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * Outcome loop: measure whether acting on intent signals actually lifts
 * conversion, using the engine's A/B holdout.
 *
 * Two halves:
 *
 *  1. **In the browser**, `createOutcomeRecorder()` keeps an anonymous,
 *     per-session tally: which signals the visitor was eligible for, which
 *     interventions the host showed, and whether they converted. `record()`
 *     returns a small JSON object the host sends to its own analytics. Nothing
 *     is transmitted by this module.
 *  2. **Wherever records are aggregated** (a warehouse query, a server, a
 *     notebook), `computeLift()` compares the holdout arms. It is pure and has
 *     no DOM dependency.
 *
 * ```ts
 * const intent = createBrowserIntent({ holdoutConfig: { percentage: 10 } });
 * const outcome = createOutcomeRecorder(intent, { experiment: 'exit-offer-v1' });
 *
 * intent.on('exit_intent', () => {
 *   if (!outcome.shouldIntervene()) return; // control: count, don't show
 *   showOffer();
 *   outcome.shown('exit_offer');
 * });
 *
 * // at checkout: intent.trackConversion({ type: 'purchase', value: 49 });
 * addEventListener('pagehide', () =>
 *   navigator.sendBeacon('/analytics/outcome', JSON.stringify(outcome.record())),
 * );
 * ```
 *
 * Why eligibility matters: comparing all treatment sessions with all control
 * sessions dilutes the effect with visitors who never triggered a signal.
 * In the control arm the engine suppresses most signals, so the recorder
 * counts `holdout_suppressed` events as eligibility instead. `computeLift()`
 * can then compare only sessions that were eligible for the same signal in
 * both arms.
 */

import type { IntentEventMap, PassiveIntentTelemetry } from './types/events.js';

/** Signals an outcome record tracks eligibility for. */
export type OutcomeSignal =
  | 'high_entropy'
  | 'trajectory_anomaly'
  | 'dwell_time_anomaly'
  | 'hesitation_detected'
  | 'exit_intent'
  | 'attention_return'
  | 'user_idle';

/** Anonymous per-session outcome record. Contains no identifiers or state labels. */
export interface OutcomeRecord {
  /** Schema version. */
  v: 1;
  /** Experiment label passed to the recorder, or `null`. */
  experiment: string | null;
  group: 'treatment' | 'control';
  /** Times each signal fired (treatment) or would have fired (control). */
  eligible: Partial<Record<OutcomeSignal, number>>;
  /** Times each intervention was shown, keyed by the host's label. */
  interventions: Record<string, number>;
  /** `true` when at least one conversion was recorded. */
  converted: boolean;
  /** Number of `conversion` events. */
  conversions: number;
  /** Sum of conversion `value`s. Currencies are not converted. */
  value: number;
  /** `true` when the engine flagged the session as automated. */
  bot: boolean;
  /** Milliseconds since the recorder was created. */
  sessionMs: number;
}

/** Minimal engine surface required (satisfied by `IntentManager`). */
export interface OutcomeSource {
  on<K extends keyof IntentEventMap>(
    event: K,
    listener: (payload: IntentEventMap[K]) => void,
  ): () => void;
  getTelemetry(): PassiveIntentTelemetry;
}

export interface OutcomeRecorderOptions {
  /** Label stored on every record so experiments can be told apart. */
  experiment?: string;
  /** Clock override for tests. Default `performance.now` or `Date.now`. */
  now?: () => number;
}

export interface OutcomeRecorder {
  /** Assigned holdout group. */
  readonly group: 'treatment' | 'control';
  /**
   * `true` in treatment. Use it to gate interventions on signals the engine
   * does not suppress in control (`exit_intent`, `attention_return`,
   * `user_idle`), and on anything else the host triggers itself.
   */
  shouldIntervene(): boolean;
  /** Record that the host displayed an intervention, e.g. `'exit_offer'`. */
  shown(intervention: string): void;
  /** Snapshot of the session's outcome record. */
  record(): OutcomeRecord;
  /** Stop listening to the engine. `record()` keeps returning the last tally. */
  dispose(): void;
}

const SUPPRESSIBLE: ReadonlySet<string> = new Set([
  'high_entropy',
  'trajectory_anomaly',
  'dwell_time_anomaly',
  'hesitation_detected',
]);

function defaultNow(): () => number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return () => performance.now();
  }
  return () => Date.now();
}

/**
 * Subscribe to an engine and keep a per-session outcome tally.
 */
export function createOutcomeRecorder(
  source: OutcomeSource,
  options: OutcomeRecorderOptions = {},
): OutcomeRecorder {
  const now = options.now ?? defaultNow();
  const startedAt = now();
  const experiment = typeof options.experiment === 'string' ? options.experiment : null;
  const group = source.getTelemetry().assignmentGroup;

  const eligible: Partial<Record<OutcomeSignal, number>> = {};
  const interventions: Record<string, number> = Object.create(null) as Record<string, number>;
  let conversions = 0;
  let value = 0;
  let disposed = false;

  const bump = (signal: OutcomeSignal): void => {
    eligible[signal] = (eligible[signal] ?? 0) + 1;
  };

  const unsubs: Array<() => void> = [
    source.on('exit_intent', () => bump('exit_intent')),
    source.on('attention_return', () => bump('attention_return')),
    source.on('user_idle', () => bump('user_idle')),
    source.on('conversion', (p) => {
      conversions += 1;
      if (typeof p?.value === 'number' && Number.isFinite(p.value)) value += p.value;
    }),
  ];

  if (group === 'control') {
    unsubs.push(
      source.on('holdout_suppressed', (p) => {
        if (SUPPRESSIBLE.has(p.kind)) bump(p.kind);
      }),
    );
  } else {
    unsubs.push(
      source.on('high_entropy', () => bump('high_entropy')),
      source.on('trajectory_anomaly', () => bump('trajectory_anomaly')),
      source.on('dwell_time_anomaly', () => bump('dwell_time_anomaly')),
      source.on('hesitation_detected', () => bump('hesitation_detected')),
    );
  }

  return {
    group,
    shouldIntervene: () => group === 'treatment',
    shown: (intervention: string) => {
      if (disposed || typeof intervention !== 'string' || intervention === '') return;
      interventions[intervention] = (interventions[intervention] ?? 0) + 1;
    },
    record: (): OutcomeRecord => {
      let bot = false;
      try {
        bot = source.getTelemetry().botStatus === 'suspected_bot';
      } catch {
        bot = false;
      }
      return {
        v: 1,
        experiment,
        group,
        eligible: { ...eligible },
        interventions: { ...interventions },
        converted: conversions > 0,
        conversions,
        value,
        bot,
        sessionMs: Math.round(now() - startedAt),
      };
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (let i = 0; i < unsubs.length; i += 1) unsubs[i]();
    },
  };
}

/* ------------------------------------------------------------------ */
/*  Analysis                                                           */
/* ------------------------------------------------------------------ */

export interface LiftArm {
  /** Sessions in the arm after filtering. */
  sessions: number;
  /** Sessions with at least one conversion. */
  converted: number;
  /** `converted / sessions`, or `0` for an empty arm. */
  rate: number;
  /** Sum of conversion values. */
  value: number;
  /** `value / sessions`, or `0` for an empty arm. */
  valuePerSession: number;
}

export interface LiftOptions {
  /** Only include records with this experiment label. */
  experiment?: string;
  /**
   * Only include sessions eligible for this signal (in both arms).
   *
   * This is a selection made **after** assignment, so it is only unbiased for
   * a trigger the treatment cannot affect. If the intervention can change
   * whether the signal fires (a visitor who converts after an earlier offer
   * may never produce `exit_intent`), treatment loses sessions that control
   * keeps and the lift can be over- or understated. When in doubt, leave
   * `signal` unset: the unfiltered comparison is intent-to-treat and
   * unbiased, only diluted.
   */
  signal?: OutcomeSignal;
  /**
   * Intervention label used for `exposureRate`. Default: any intervention.
   * Does not filter sessions: filtering treatment by exposure would compare
   * a self-selected group against all of control.
   */
  intervention?: string;
  /** Drop sessions flagged as bots. Default `true`. */
  excludeBots?: boolean;
  /** Minimum sessions per arm for `sufficient`. Default `30`. */
  minSessions?: number;
  /** Minimum converted sessions per arm for `sufficient`. Default `5`. */
  minConversions?: number;
}

/**
 * Result of `computeLift()`. Inference fields (`ci95`, `zScore`, `pValue`,
 * `sufficient`) assume one independent record per visitor; see `computeLift`.
 */
export interface LiftResult {
  control: LiftArm;
  treatment: LiftArm;
  /** `treatment.rate - control.rate`. */
  absoluteLift: number;
  /** `absoluteLift / control.rate`, or `null` when control never converted. */
  relativeLift: number | null;
  /** 95% confidence interval for `absoluteLift` (unpooled normal approximation). */
  ci95: [number, number];
  /** Pooled two-proportion z statistic, or `null` when undefined. */
  zScore: number | null;
  /** Two-sided p-value for `zScore`, or `null` when undefined. */
  pValue: number | null;
  /**
   * `true` when both arms meet `minSessions` and `minConversions`. Below that
   * the normal approximation is unreliable; treat the numbers as anecdotes.
   */
  sufficient: boolean;
  /** Share of treatment sessions that were shown the intervention. */
  exposureRate: number;
  /** Records left out, by reason. */
  excluded: { invalid: number; experiment: number; bot: number; ineligible: number };
}

const Z_95 = 1.959963984540054;

/** Standard normal CDF via Abramowitz & Stegun 7.1.26 (|error| < 1.5e-7). */
function normalCdf(z: number): number {
  if (z === 0) return 0.5; // the polynomial is off by ~1e-9 at exactly 0
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    t *
    (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

function isCountMap(m: unknown): m is Record<string, number> {
  if (m === null || typeof m !== 'object' || Array.isArray(m)) return false;
  for (const c of Object.values(m as Record<string, unknown>)) {
    if (typeof c !== 'number' || !Number.isFinite(c)) return false;
  }
  return true;
}

/** Strict check of every field `computeLift` reads. */
function isRecord(r: unknown): r is OutcomeRecord {
  if (r === null || typeof r !== 'object') return false;
  const o = r as Partial<OutcomeRecord>;
  return (
    o.v === 1 &&
    (o.group === 'treatment' || o.group === 'control') &&
    typeof o.converted === 'boolean' &&
    typeof o.bot === 'boolean' &&
    (o.experiment === null || typeof o.experiment === 'string') &&
    isCountMap(o.eligible) &&
    isCountMap(o.interventions) &&
    typeof o.value === 'number' &&
    Number.isFinite(o.value)
  );
}

function arm(sessions: number, converted: number, value: number): LiftArm {
  return {
    sessions,
    converted,
    rate: sessions > 0 ? converted / sessions : 0,
    value,
    valuePerSession: sessions > 0 ? value / sessions : 0,
  };
}

/**
 * Compare conversion between holdout arms.
 *
 * The comparison is intent-to-treat: every treatment session counts, whether
 * or not the host actually showed an intervention. `exposureRate` says how
 * often it did. Records that fail a strict shape check are skipped and
 * counted in `excluded.invalid`, so this is safe to run on records collected
 * from browsers.
 *
 * **Unit of analysis.** The z-test, `ci95` and `sufficient` treat every record
 * as an independent observation. Holdout assignment is per visitor, but the
 * recorder emits one record per session, so a returning visitor contributes
 * several correlated records to one arm and the standard error comes out too
 * small. Records carry no identifier, so this function cannot deduplicate:
 * pass at most one record per visitor (for example, the first or last
 * session per visitor in your own pipeline). With repeat sessions, `zScore`,
 * `pValue` and `ci95` are not valid; use a cluster-robust analysis instead.
 */
export function computeLift(records: readonly unknown[], options: LiftOptions = {}): LiftResult {
  const excludeBots = options.excludeBots !== false;
  const minSessions = options.minSessions ?? 30;
  const minConversions = options.minConversions ?? 5;
  const excluded = { invalid: 0, experiment: 0, bot: 0, ineligible: 0 };

  let nC = 0;
  let xC = 0;
  let vC = 0;
  let nT = 0;
  let xT = 0;
  let vT = 0;
  let exposed = 0;

  for (let i = 0; i < records.length; i += 1) {
    const r = records[i];
    if (!isRecord(r)) {
      excluded.invalid += 1;
      continue;
    }
    if (options.experiment !== undefined && r.experiment !== options.experiment) {
      excluded.experiment += 1;
      continue;
    }
    if (excludeBots && r.bot === true) {
      excluded.bot += 1;
      continue;
    }
    if (options.signal !== undefined && !((r.eligible[options.signal] ?? 0) > 0)) {
      excluded.ineligible += 1;
      continue;
    }
    const value = r.value;
    if (r.group === 'control') {
      nC += 1;
      if (r.converted) xC += 1;
      vC += value;
    } else {
      nT += 1;
      if (r.converted) xT += 1;
      vT += value;
      const shown = r.interventions;
      const wasExposed =
        options.intervention !== undefined
          ? (shown[options.intervention] ?? 0) > 0
          : Object.values(shown).some((c) => c > 0);
      if (wasExposed) exposed += 1;
    }
  }

  const control = arm(nC, xC, vC);
  const treatment = arm(nT, xT, vT);
  const pC = control.rate;
  const pT = treatment.rate;
  const absoluteLift = pT - pC;

  let zScore: number | null = null;
  let pValue: number | null = null;
  let ci95: [number, number] = [0, 0];
  if (nC > 0 && nT > 0) {
    const pooled = (xC + xT) / (nC + nT);
    const sePooled = Math.sqrt(pooled * (1 - pooled) * (1 / nC + 1 / nT));
    if (sePooled > 0) {
      zScore = absoluteLift / sePooled;
      pValue = Math.min(1, 2 * (1 - normalCdf(Math.abs(zScore))));
    }
    const se = Math.sqrt((pT * (1 - pT)) / nT + (pC * (1 - pC)) / nC);
    ci95 = [absoluteLift - Z_95 * se, absoluteLift + Z_95 * se];
  }

  return {
    control,
    treatment,
    absoluteLift,
    relativeLift: pC > 0 ? absoluteLift / pC : null,
    ci95,
    zScore,
    pValue,
    sufficient:
      nC >= minSessions && nT >= minSessions && xC >= minConversions && xT >= minConversions,
    exposureRate: nT > 0 ? exposed / nT : 0,
    excluded,
  };
}
