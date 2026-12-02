/**
 * Copyright (c) 2026 Purushottam <purushottam@passiveintent.dev>
 *
 * This source code is licensed under the AGPL-3.0-only license found in the
 * LICENSE file in the root directory of this source tree.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { IntentManager, MemoryStorageAdapter, createBrowserIntent } from '../dist/src/index.js';
import { computeLift, createOutcomeRecorder } from '../dist/src/extensions.js';
import { resolveAssignmentGroup } from '../dist/src/engine/holdout.js';
import { AnomalyDispatcher } from '../dist/src/engine/anomaly-dispatcher.js';

const KEY = 'passive-intent:holdout';

function manager(storage, holdoutConfig, extra = {}) {
  return new IntentManager({ storage, botProtection: false, holdoutConfig, ...extra });
}

/* ── Sticky holdout assignment ──────────────────────────────────────────── */

test('holdout: sticky assignment is reused across instances sharing storage', () => {
  const storage = new MemoryStorageAdapter();
  const first = manager(storage, { percentage: 50 });
  const group = first.getTelemetry().assignmentGroup;
  first.destroy();
  assert.deepEqual(JSON.parse(storage.getItem(KEY)), { g: group, p: 50 });
  for (let i = 0; i < 25; i += 1) {
    const m = manager(storage, { percentage: 50 });
    assert.equal(m.getTelemetry().assignmentGroup, group);
    m.destroy();
  }
});

test('holdout: stored assignment is honored and survives a different random draw', () => {
  const storage = new MemoryStorageAdapter();
  storage.setItem(KEY, JSON.stringify({ g: 'control', p: 10 }));
  const m = manager(storage, { percentage: 10 });
  assert.equal(m.getTelemetry().assignmentGroup, 'control');
  m.destroy();
});

test('holdout: changing the percentage re-draws and overwrites the stored assignment', () => {
  const storage = new MemoryStorageAdapter();
  storage.setItem(KEY, JSON.stringify({ g: 'control', p: 10 }));
  const m = manager(storage, { percentage: 20 });
  const stored = JSON.parse(storage.getItem(KEY));
  assert.equal(stored.p, 20);
  assert.equal(stored.g, m.getTelemetry().assignmentGroup);
  m.destroy();
});

test('holdout: sticky:false never reads or writes the assignment', () => {
  const storage = new MemoryStorageAdapter();
  storage.setItem(KEY, JSON.stringify({ g: 'control', p: 50 }));
  const r = resolveAssignmentGroup(storage, KEY, 50, false, () => 0.99);
  assert.deepEqual(r, { group: 'treatment', toPersist: null });

  const fresh = new MemoryStorageAdapter();
  const m = manager(fresh, { percentage: 50, sticky: false });
  assert.equal(fresh.getItem(KEY), null);
  m.destroy();
});

test('holdout: 0% and 100% are deterministic and not persisted', () => {
  const storage = new MemoryStorageAdapter();
  const t = manager(storage, { percentage: 0 });
  const c = manager(storage, { percentage: 100 });
  assert.equal(t.getTelemetry().assignmentGroup, 'treatment');
  assert.equal(c.getTelemetry().assignmentGroup, 'control');
  assert.equal(storage.getItem(KEY), null);
  t.destroy();
  c.destroy();
});

test('holdout: foreign or corrupt stored values are never overwritten', () => {
  for (const bad of ['not json', '{"g":"maybe","p":50}', '{"g":"control"}', '[]', 'null']) {
    const storage = new MemoryStorageAdapter();
    storage.setItem(KEY, bad);
    const r = resolveAssignmentGroup(storage, KEY, 50, true, () => 0.1);
    assert.equal(r.group, 'control', bad);
    assert.equal(r.toPersist, null, bad);
  }
});

test('holdout: another manager graph under the holdout key survives', () => {
  const storage = new MemoryStorageAdapter();
  const other = new IntentManager({ storage, storageKey: 'shop:holdout', botProtection: false });
  other.track('/a');
  other.track('/b');
  other.flushNow();
  other.destroy();
  const graph = storage.getItem('shop:holdout');
  assert.ok(graph);
  const m = manager(storage, { percentage: 50 }, { storageKey: 'shop' });
  m.destroy();
  assert.equal(storage.getItem('shop:holdout'), graph);
});

test('holdout: NaN percentage behaves as 0 and is not persisted', () => {
  const storage = new MemoryStorageAdapter();
  assert.deepEqual(resolveAssignmentGroup(storage, KEY, NaN, true), {
    group: 'treatment',
    toPersist: null,
  });
  const m = manager(storage, { percentage: NaN });
  assert.equal(m.getTelemetry().assignmentGroup, 'treatment');
  assert.equal(storage.getItem(KEY), null);
  m.destroy();
});

test('holdout: a read failure is reported as STORAGE_READ and still persists a fresh draw', () => {
  const errors = [];
  const writes = new Map();
  const storage = {
    getItem(k) {
      if (k === KEY) throw new Error('denied');
      return null;
    },
    setItem(k, v) {
      writes.set(k, v);
    },
  };
  const m = new IntentManager({
    storage,
    botProtection: false,
    holdoutConfig: { percentage: 50 },
    onError: (e) => errors.push(e),
  });
  assert.ok(errors.some((e) => e.code === 'STORAGE_READ' && e.message.includes('holdout')));
  assert.equal(JSON.parse(writes.get(KEY)).g, m.getTelemetry().assignmentGroup);
  m.destroy();
});

test('holdout: a throwing storage adapter does not break construction', () => {
  const errors = [];
  const storage = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('denied');
    },
  };
  const m = new IntentManager({
    storage,
    botProtection: false,
    holdoutConfig: { percentage: 50 },
    onError: (e) => errors.push(e),
  });
  assert.ok(['treatment', 'control'].includes(m.getTelemetry().assignmentGroup));
  assert.ok(errors.some((e) => e.message.includes('holdout')));
  m.destroy();
});

test('holdout: custom storageKey namespaces the assignment', () => {
  const storage = new MemoryStorageAdapter();
  const m = manager(storage, { percentage: 50 }, { storageKey: 'shop' });
  assert.notEqual(storage.getItem('shop:holdout'), null);
  assert.equal(storage.getItem(KEY), null);
  m.destroy();
});

test('holdout: createAsync reads and writes the assignment through asyncStorage', async () => {
  const map = new Map([[KEY, JSON.stringify({ g: 'control', p: 30 })]]);
  const asyncStorage = {
    async getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    async setItem(k, v) {
      map.set(k, v);
    },
  };
  const a = await IntentManager.createAsync({
    asyncStorage,
    botProtection: false,
    holdoutConfig: { percentage: 30 },
  });
  assert.equal(a.getTelemetry().assignmentGroup, 'control');
  a.destroy();

  map.clear();
  const b = await IntentManager.createAsync({
    asyncStorage,
    botProtection: false,
    holdoutConfig: { percentage: 30 },
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(JSON.parse(map.get(KEY)), {
    g: b.getTelemetry().assignmentGroup,
    p: 30,
  });
  b.destroy();
});

function makeAsyncStorage(initial = [], { delayMs = 0, failHoldoutRead = false } = {}) {
  const map = new Map(initial);
  const reads = [];
  const wait = () => new Promise((r) => setTimeout(r, delayMs));
  return {
    map,
    reads,
    async getItem(k) {
      reads.push(k);
      await wait();
      if (failHoldoutRead && k.endsWith(':holdout')) throw new Error('denied');
      return map.has(k) ? map.get(k) : null;
    },
    async setItem(k, v) {
      await wait();
      map.set(k, v);
    },
  };
}

test('holdout: concurrent createAsync calls land in the same arm', async () => {
  for (let trial = 0; trial < 10; trial += 1) {
    const asyncStorage = makeAsyncStorage([], { delayMs: 2 });
    const cfg = { asyncStorage, botProtection: false, holdoutConfig: { percentage: 50 } };
    const ms = await Promise.all([1, 2, 3, 4].map(() => IntentManager.createAsync(cfg)));
    const groups = new Set(ms.map((m) => m.getTelemetry().assignmentGroup));
    assert.equal(groups.size, 1);
    assert.equal(JSON.parse(asyncStorage.map.get(KEY)).g, [...groups][0]);
    for (const m of ms) m.destroy();
  }
});

test('holdout: concurrent createAsync calls with different percentages each persist their own', async () => {
  const asyncStorage = makeAsyncStorage([], { delayMs: 2 });
  const [a, b] = await Promise.all([
    IntentManager.createAsync({
      asyncStorage,
      botProtection: false,
      holdoutConfig: { percentage: 25 },
    }),
    IntentManager.createAsync({
      asyncStorage,
      botProtection: false,
      holdoutConfig: { percentage: 75 },
    }),
  ]);
  const stored = JSON.parse(asyncStorage.map.get(KEY));
  assert.equal(stored.p, 75);
  assert.equal(stored.g, b.getTelemetry().assignmentGroup);
  a.destroy();
  b.destroy();
});

test('holdout: createAsync skips the holdout read when it is not used', async () => {
  for (const holdoutConfig of [
    { percentage: 50, sticky: false },
    { percentage: 0 },
    { percentage: 100 },
    undefined,
  ]) {
    const asyncStorage = makeAsyncStorage();
    const m = await IntentManager.createAsync({
      asyncStorage,
      botProtection: false,
      holdoutConfig,
    });
    assert.deepEqual(asyncStorage.reads, ['passive-intent']);
    assert.equal(asyncStorage.map.has(KEY), false);
    m.destroy();
  }
});

test('holdout: createAsync reports a failed holdout read and persists a fresh draw', async () => {
  const errors = [];
  const asyncStorage = makeAsyncStorage([], { failHoldoutRead: true });
  const m = await IntentManager.createAsync({
    asyncStorage,
    botProtection: false,
    holdoutConfig: { percentage: 50 },
    onError: (e) => errors.push(e),
  });
  assert.ok(errors.some((e) => e.code === 'STORAGE_READ'));
  assert.equal(JSON.parse(asyncStorage.map.get(KEY)).g, m.getTelemetry().assignmentGroup);
  m.destroy();
});

test('holdout: createBrowserIntent forwards holdoutConfig', () => {
  const m = createBrowserIntent({ holdoutConfig: { percentage: 100 } });
  assert.equal(m.getTelemetry().assignmentGroup, 'control');
  m.destroy();
});

/* ── holdout_suppressed ─────────────────────────────────────────────────── */

function makeDispatcher(assignmentGroup) {
  const calls = [];
  let t = 1000;
  const dispatcher = new AnomalyDispatcher({
    emitter: { emit: (event, payload) => calls.push({ event, payload }) },
    timer: { now: () => t },
    assignmentGroup,
    eventCooldownMs: 0,
    hesitationCorrelationWindowMs: 2000,
    driftPolicy: { recordAnomaly() {} },
  });
  return { dispatcher, calls, advance: (ms) => (t += ms) };
}

function trajectory() {
  return {
    kind: 'trajectory_anomaly',
    payload: {
      stateFrom: '/a',
      stateTo: '/b',
      realLogLikelihood: -2,
      expectedBaselineLogLikelihood: -1,
      zScore: -4.5,
      confidence: 'high',
      sampleSize: 50,
    },
  };
}

function dwell() {
  return {
    kind: 'dwell_time_anomaly',
    payload: {
      state: '/b',
      dwellMs: 9000,
      meanMs: 2000,
      stdMs: 500,
      zScore: 3.1,
      confidence: 'high',
      sampleSize: 12,
    },
    isPositiveZScore: true,
  };
}

test('holdout_suppressed: control replaces hesitation_detected with a marker', () => {
  const { dispatcher, calls, advance } = makeDispatcher('control');
  dispatcher.dispatch(trajectory());
  advance(500);
  dispatcher.dispatch(dwell());
  assert.deepEqual(
    calls.map((c) => [c.event, c.payload.kind]),
    [
      ['holdout_suppressed', 'trajectory_anomaly'],
      ['holdout_suppressed', 'dwell_time_anomaly'],
      ['holdout_suppressed', 'hesitation_detected'],
    ],
  );
  assert.equal(calls[2].payload.state, '/b');
});

test('holdout_suppressed: never emitted in treatment', () => {
  const { dispatcher, calls, advance } = makeDispatcher('treatment');
  dispatcher.dispatch(trajectory());
  advance(500);
  dispatcher.dispatch(dwell());
  assert.deepEqual(
    calls.map((c) => c.event),
    ['trajectory_anomaly', 'dwell_time_anomaly', 'hesitation_detected'],
  );
});

/* ── createOutcomeRecorder ──────────────────────────────────────────────── */

function fakeSource(group, botStatus = 'human') {
  const listeners = new Map();
  return {
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event).delete(fn);
    },
    emit(event, payload) {
      for (const fn of listeners.get(event) ?? []) fn(payload);
    },
    getTelemetry: () => ({ assignmentGroup: group, botStatus }),
  };
}

test('outcome: treatment counts real signals, interventions and conversions', () => {
  let clock = 0;
  const src = fakeSource('treatment');
  const rec = createOutcomeRecorder(src, { experiment: 'x1', now: () => clock });
  assert.equal(rec.group, 'treatment');
  assert.equal(rec.shouldIntervene(), true);

  src.emit('hesitation_detected', { state: '/c' });
  src.emit('exit_intent', { state: '/c', likelyNext: null });
  src.emit('exit_intent', { state: '/c', likelyNext: null });
  src.emit('holdout_suppressed', { kind: 'high_entropy', state: '/c' }); // ignored in treatment
  rec.shown('exit_offer');
  rec.shown('');
  src.emit('conversion', { type: 'purchase', value: 20 });
  src.emit('conversion', { type: 'purchase', value: 10 });
  src.emit('conversion', { type: 'signup' });
  clock = 4200;

  assert.deepEqual(rec.record(), {
    v: 1,
    experiment: 'x1',
    group: 'treatment',
    eligible: { hesitation_detected: 1, exit_intent: 2 },
    interventions: { exit_offer: 1 },
    converted: true,
    conversions: 3,
    value: 30,
    bot: false,
    sessionMs: 4200,
  });
});

test('outcome: control counts holdout_suppressed as eligibility and never intervenes', () => {
  const src = fakeSource('control');
  const rec = createOutcomeRecorder(src);
  assert.equal(rec.shouldIntervene(), false);
  src.emit('holdout_suppressed', { kind: 'dwell_time_anomaly', state: '/p' });
  src.emit('holdout_suppressed', { kind: 'hesitation_detected', state: '/p' });
  src.emit('user_idle', { state: '/p', idleMs: 120000 });
  const r = rec.record();
  assert.equal(r.experiment, null);
  assert.equal(r.converted, false);
  assert.deepEqual(r.eligible, { dwell_time_anomaly: 1, hesitation_detected: 1, user_idle: 1 });
});

test('outcome: dispose stops counting; bot flag comes from telemetry', () => {
  const src = fakeSource('treatment', 'suspected_bot');
  const rec = createOutcomeRecorder(src);
  rec.dispose();
  src.emit('conversion', { type: 'purchase', value: 5 });
  rec.shown('x');
  const r = rec.record();
  assert.equal(r.conversions, 0);
  assert.deepEqual(r.interventions, {});
  assert.equal(r.bot, true);
});

test('outcome: works against a real IntentManager', () => {
  const m = manager(new MemoryStorageAdapter(), { percentage: 100 });
  const rec = createOutcomeRecorder(m);
  m.track('/a');
  m.trackConversion({ type: 'purchase', value: 12 });
  const r = rec.record();
  assert.equal(r.group, 'control');
  assert.equal(r.conversions, 1);
  assert.equal(r.value, 12);
  rec.dispose();
  m.destroy();
});

/* ── computeLift ────────────────────────────────────────────────────────── */

function rec(group, converted, extra = {}) {
  return {
    v: 1,
    experiment: null,
    group,
    eligible: {},
    interventions: {},
    converted,
    conversions: converted ? 1 : 0,
    value: converted ? 10 : 0,
    bot: false,
    sessionMs: 1000,
    ...extra,
  };
}

function cohort(group, n, x, extra) {
  return Array.from({ length: n }, (_, i) => rec(group, i < x, extra));
}

test('computeLift: matches a hand-computed two-proportion z-test', () => {
  const records = [...cohort('control', 1000, 100), ...cohort('treatment', 1000, 130)];
  const r = computeLift(records);
  assert.equal(r.control.sessions, 1000);
  assert.equal(r.treatment.converted, 130);
  assert.ok(Math.abs(r.absoluteLift - 0.03) < 1e-12);
  assert.ok(Math.abs(r.relativeLift - 0.3) < 1e-12);
  // pooled p = 0.115, se = sqrt(0.115 * 0.885 * 0.002) = 0.0142671
  assert.ok(Math.abs(r.zScore - 2.10274) < 1e-4, String(r.zScore));
  assert.ok(Math.abs(r.pValue - 0.03549) < 2e-4, String(r.pValue));
  // unpooled se = sqrt(.13*.87/1000 + .1*.9/1000) = 0.0142513
  assert.ok(Math.abs(r.ci95[0] - (0.03 - 1.959964 * 0.0142513)) < 1e-5);
  assert.ok(Math.abs(r.ci95[1] - (0.03 + 1.959964 * 0.0142513)) < 1e-5);
  assert.equal(r.treatment.value, 1300);
  assert.equal(r.treatment.valuePerSession, 1.3);
  assert.equal(r.sufficient, true);
});

test('computeLift: no difference gives z = 0 and p = 1', () => {
  const r = computeLift([...cohort('control', 200, 20), ...cohort('treatment', 200, 20)]);
  assert.equal(r.zScore, 0);
  assert.equal(r.pValue, 1);
});

test('computeLift: signal filter keeps only eligible sessions in both arms', () => {
  const eligible = { eligible: { exit_intent: 1 } };
  const records = [
    ...cohort('control', 50, 5, eligible),
    ...cohort('treatment', 50, 15, eligible),
    ...cohort('control', 500, 50),
    ...cohort('treatment', 500, 50),
  ];
  const all = computeLift(records);
  const matched = computeLift(records, { signal: 'exit_intent' });
  assert.equal(matched.control.sessions, 50);
  assert.equal(matched.treatment.sessions, 50);
  assert.equal(matched.excluded.ineligible, 1000);
  assert.ok(matched.absoluteLift > all.absoluteLift, 'eligibility matching undilutes the effect');
});

test('computeLift: skips invalid, bot and other-experiment records', () => {
  const records = [
    null,
    'x',
    { v: 2, group: 'control', converted: true },
    { v: 1, group: 'other', converted: true },
    { v: 1, group: 'treatment', converted: true },
    rec('treatment', true, { interventions: { offer: '1' } }),
    rec('control', true, { bot: true }),
    rec('treatment', true, { experiment: 'b' }),
    rec('control', false, { experiment: 'a' }),
    rec('treatment', true, { experiment: 'a' }),
  ];
  const r = computeLift(records, { experiment: 'a' });
  assert.deepEqual(r.excluded, { invalid: 6, experiment: 2, bot: 0, ineligible: 0 });
  assert.equal(r.control.sessions + r.treatment.sessions, 2);

  const withBots = computeLift(records, { excludeBots: false });
  assert.equal(withBots.excluded.bot, 0);
  assert.equal(computeLift(records).excluded.bot, 1);
});

test('computeLift: exposureRate is intent-to-treat and does not filter', () => {
  const records = [
    ...cohort('treatment', 3, 0, { interventions: { exit_offer: 1 } }),
    ...cohort('treatment', 1, 0, { interventions: { banner: 2 } }),
    ...cohort('treatment', 6, 0),
    ...cohort('control', 10, 0),
  ];
  assert.equal(computeLift(records).exposureRate, 0.4);
  const r = computeLift(records, { intervention: 'exit_offer' });
  assert.equal(r.exposureRate, 0.3);
  assert.equal(r.treatment.sessions, 10);
});

test('computeLift: empty and degenerate inputs are safe', () => {
  const empty = computeLift([]);
  assert.equal(empty.zScore, null);
  assert.equal(empty.pValue, null);
  assert.equal(empty.relativeLift, null);
  assert.deepEqual(empty.ci95, [0, 0]);
  assert.equal(empty.sufficient, false);

  const zeroes = computeLift([...cohort('control', 40, 0), ...cohort('treatment', 40, 0)]);
  assert.equal(zeroes.zScore, null);
  assert.equal(zeroes.relativeLift, null);

  const small = computeLift([...cohort('control', 20, 4), ...cohort('treatment', 20, 8)]);
  assert.equal(small.sufficient, false);
  assert.equal(
    computeLift([...cohort('control', 20, 4), ...cohort('treatment', 20, 8)], {
      minSessions: 20,
      minConversions: 4,
    }).sufficient,
    true,
  );
});

test('computeLift and the recorder keep conversion value precision', () => {
  const src = fakeSource('treatment');
  const recorder = createOutcomeRecorder(src);
  src.emit('conversion', { type: 'micro', value: 0.001 });
  const record = recorder.record();
  assert.equal(record.value, 0.001);
  const r = computeLift([record]);
  assert.equal(r.treatment.value, 0.001);
  assert.equal(r.treatment.valuePerSession, 0.001);
});
