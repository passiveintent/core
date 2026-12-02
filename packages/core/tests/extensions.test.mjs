/**
 * Copyright (c) 2026 Purushottam <purushottam@passiveintent.dev>
 *
 * This source code is licensed under the AGPL-3.0-only license found in the
 * LICENSE file in the root directory of this source tree.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  IntentManager,
  MemoryStorageAdapter,
  createRouteTemplateNormalizer,
} from '../dist/src/index.js';
import {
  createSessionContextRecorder,
  enableSpeculativeNavigation,
} from '../dist/src/extensions.js';

function makeManager(extra = {}) {
  return new IntentManager({
    storage: new MemoryStorageAdapter(),
    botProtection: false,
    ...extra,
  });
}

/** Train a -> b (x3) and a -> c (x1) so P(b|a)=0.75, P(c|a)=0.25. */
function train(m) {
  for (let i = 0; i < 3; i += 1) {
    m.track('/a');
    m.track('/b');
  }
  m.track('/a');
  m.track('/c');
}

/* ------------------------------------------------------------------ */
/*  createRouteTemplateNormalizer                                       */
/* ------------------------------------------------------------------ */

test('route templates: :param matches exactly one segment', () => {
  const n = createRouteTemplateNormalizer(['/products/:slug']);
  assert.equal(n('/products/hiv-home-test'), '/products/:slug');
  assert.equal(n('/products'), '/products');
  assert.equal(n('/products/a/b'), '/products/a/b');
});

test('route templates: trailing * matches one or more segments', () => {
  const n = createRouteTemplateNormalizer(['/account/*']);
  assert.equal(n('/account/billing'), '/account/*');
  assert.equal(n('/account/billing/cards/4'), '/account/*');
  assert.equal(n('/account'), '/account', '* requires at least one segment');
});

test('route templates: first match wins and literals are exact', () => {
  const n = createRouteTemplateNormalizer(['/checkout/payment', '/checkout/:step']);
  assert.equal(n('/checkout/payment'), '/checkout/payment');
  assert.equal(n('/checkout/shipping'), '/checkout/:step');
});

test('route templates: root template and unmatched modes', () => {
  const keep = createRouteTemplateNormalizer(['/']);
  assert.equal(keep('/'), '/');
  assert.equal(keep('/other'), '/other');
  const drop = createRouteTemplateNormalizer(['/'], { unmatched: 'drop' });
  assert.equal(drop('/other'), '');
});

test('route templates: malformed templates throw at construction', () => {
  assert.throws(() => createRouteTemplateNormalizer(['products/:id']), TypeError);
  assert.throws(() => createRouteTemplateNormalizer(['/a/*/b']), TypeError);
  assert.throws(() => createRouteTemplateNormalizer(['/a/:']), TypeError);
});

test('route templates: sensitive slugs never reach the persisted graph', () => {
  const storage = new MemoryStorageAdapter();
  const m = new IntentManager({
    storageKey: 'tpl',
    storage,
    botProtection: false,
    stateNormalizer: createRouteTemplateNormalizer(['/products/:slug'], { unmatched: 'drop' }),
  });
  m.track('/products/hiv-home-test');
  m.track('/products/debt-relief-guide');
  m.track('/unlisted-page');
  m.flushNow();
  const raw = storage.getItem('tpl') ?? '';
  const decoded = Buffer.from(JSON.parse(raw).graphBinary, 'base64').toString('latin1');
  assert.ok(decoded.includes('/products/:slug'));
  assert.ok(!decoded.includes('hiv-home-test'));
  assert.ok(!decoded.includes('debt-relief'));
  assert.ok(!decoded.includes('unlisted-page'));
  assert.equal(m.hasSeen('/unlisted-page'), false);
  m.destroy();
});

/* ------------------------------------------------------------------ */
/*  enableSpeculativeNavigation                                         */
/* ------------------------------------------------------------------ */

/** Minimal DOM stand-in: head with append/remove, element factory. */
function installFakeDocument({ speculationRules = true } = {}) {
  const head = {
    children: [],
    appendChild(el) {
      el.parent = this;
      this.children.push(el);
      return el;
    },
  };
  const makeEl = (tag) => ({
    tagName: tag.toUpperCase(),
    attrs: {},
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    remove() {
      const i = head.children.indexOf(this);
      if (i !== -1) head.children.splice(i, 1);
    },
  });
  class FakeScript {}
  if (speculationRules) FakeScript.supports = (t) => t === 'speculationrules';
  globalThis.document = {
    head,
    baseURI: 'https://shop.example/',
    location: { origin: 'https://shop.example' },
    defaultView: { HTMLScriptElement: FakeScript },
    createElement: makeEl,
  };
  return head;
}

function uninstallFakeDocument() {
  delete globalThis.document;
}

test('speculation: requires an allowlist', () => {
  const m = makeManager();
  assert.throws(() => enableSpeculativeNavigation(m, {}), TypeError);
  assert.throws(() => enableSpeculativeNavigation(m, { allow: 'yes' }), TypeError);
  m.destroy();
});

test('speculation: SSR (no document) is a no-op', () => {
  const m = makeManager();
  const stop = enableSpeculativeNavigation(m, { allow: ['/b'] });
  assert.equal(typeof stop, 'function');
  m.track('/a');
  stop();
  m.destroy();
});

test('speculation: writes a speculationrules script with allowlisted likely routes', () => {
  const head = installFakeDocument();
  try {
    const m = makeManager();
    train(m);
    const updates = [];
    const stop = enableSpeculativeNavigation(m, {
      allow: new Set(['/b', '/c']),
      minProbability: 0.5,
      onUpdate: (u) => updates.push(u),
    });
    m.track('/a');
    assert.deepEqual(updates.at(-1), ['https://shop.example/b']);
    assert.equal(head.children.length, 1);
    const script = head.children[0];
    assert.equal(script.type, 'speculationrules');
    assert.deepEqual(JSON.parse(script.textContent), {
      prefetch: [{ source: 'list', urls: ['https://shop.example/b'], eagerness: 'moderate' }],
    });
    stop();
    assert.equal(head.children.length, 0, 'disposer removes inserted elements');
    m.destroy();
  } finally {
    uninstallFakeDocument();
  }
});

test('speculation: respects allowlist, prerender opt-in and maxUrls', () => {
  const head = installFakeDocument();
  try {
    const m = makeManager();
    train(m);
    const stop = enableSpeculativeNavigation(m, {
      allow: (s) => s === '/c',
      minProbability: 0.1,
      action: 'prerender',
      eagerness: 'immediate',
    });
    m.track('/a');
    assert.deepEqual(JSON.parse(head.children[0].textContent), {
      prerender: [{ source: 'list', urls: ['https://shop.example/c'], eagerness: 'immediate' }],
    });
    stop();

    const stop2 = enableSpeculativeNavigation(m, {
      allow: ['/b', '/c'],
      minProbability: 0.1,
      maxUrls: 1,
    });
    m.track('/x');
    m.track('/a');
    assert.deepEqual(JSON.parse(head.children[0].textContent).prefetch[0].urls, [
      'https://shop.example/b',
    ]);
    stop2();
    m.destroy();
  } finally {
    uninstallFakeDocument();
  }
});

test('speculation: skips templated labels and cross-origin URLs, honours toUrl', () => {
  const head = installFakeDocument();
  try {
    const m = makeManager({ stateNormalizer: (s) => s });
    for (let i = 0; i < 3; i += 1) {
      m.track('/a');
      m.track('/products/:id');
    }
    const updates = [];
    const stop = enableSpeculativeNavigation(m, {
      allow: () => true,
      onUpdate: (u) => updates.push(u),
    });
    m.track('/a');
    assert.deepEqual(updates.at(-1) ?? [], [], 'templated label skipped by default');
    stop();

    const stop2 = enableSpeculativeNavigation(m, {
      allow: () => true,
      toUrl: (s) => (s === '/products/:id' ? 'https://evil.example/steal' : s),
      onUpdate: (u) => updates.push(u),
    });
    m.track('/z');
    m.track('/a');
    assert.equal(head.children.length, 0, 'cross-origin URL rejected');
    stop2();

    const stop3 = enableSpeculativeNavigation(m, {
      allow: () => true,
      toUrl: (s) => (s === '/products/:id' ? '/products/featured' : null),
    });
    m.track('/z');
    m.track('/a');
    assert.deepEqual(JSON.parse(head.children[0].textContent).prefetch[0].urls, [
      'https://shop.example/products/featured',
    ]);
    stop3();
    m.destroy();
  } finally {
    uninstallFakeDocument();
  }
});

test('speculation: falls back to <link rel=prefetch> without Speculation Rules support', () => {
  const head = installFakeDocument({ speculationRules: false });
  try {
    const m = makeManager();
    train(m);
    const stop = enableSpeculativeNavigation(m, { allow: ['/b'], minProbability: 0.5 });
    m.track('/a');
    assert.equal(head.children.length, 1);
    assert.equal(head.children[0].tagName, 'LINK');
    assert.equal(head.children[0].rel, 'prefetch');
    assert.equal(head.children[0].href, 'https://shop.example/b');
    stop();
    m.destroy();
  } finally {
    uninstallFakeDocument();
  }
});

/* ------------------------------------------------------------------ */
/*  createSessionContextRecorder                                        */
/* ------------------------------------------------------------------ */

test('session context: tracks trajectory, caps length, and omits predictions without allowlist', () => {
  const m = makeManager();
  let t = 0;
  const rec = createSessionContextRecorder(m, { maxTrajectory: 3, now: () => t });
  train(m);
  t = 4200;
  const c = rec.get();
  assert.equal(c.currentState, '/c');
  assert.deepEqual(c.trajectory, ['/b', '/a', '/c']);
  assert.deepEqual(c.likelyNext, []);
  assert.equal(c.friction, 'none');
  assert.equal(c.botSuspected, false);
  assert.equal(c.sessionMs, 4200);
  rec.dispose();
  m.destroy();
});

test('session context: includes allowlisted predictions', () => {
  const m = makeManager();
  const rec = createSessionContextRecorder(m, { allowPredictions: (s) => s === '/b' });
  train(m);
  m.track('/a');
  const c = rec.get();
  assert.equal(c.likelyNext.length, 1);
  assert.equal(c.likelyNext[0].state, '/b');
  // ~0.75 raw; Laplace smoothing (default alpha 0.1) pulls it slightly down.
  assert.ok(c.likelyNext[0].probability > 0.7 && c.likelyNext[0].probability <= 0.75);
  rec.dispose();
  m.destroy();
});

test('session context: records signals and derives friction', () => {
  // Drive the recorder with a stub source so each signal type is exercised.
  const listeners = new Map();
  const source = {
    on(ev, fn) {
      listeners.set(ev, fn);
      return () => listeners.delete(ev);
    },
    predictNextStates: () => [],
    getTelemetry: () => ({ botStatus: 'suspected_bot' }),
  };
  let t = 0;
  const rec = createSessionContextRecorder(source, { maxSignals: 4, now: () => t });
  const emit = (ev, p) => listeners.get(ev)?.(p);

  emit('state_change', { from: null, to: '/checkout' });
  emit('high_entropy', { state: '/checkout', entropy: 1, normalizedEntropy: 0.91234 });
  assert.equal(rec.get().friction, 'low');

  t = 1500;
  emit('dwell_time_anomaly', { state: '/checkout', zScore: 2.6 });
  assert.equal(rec.get().friction, 'elevated');

  emit('trajectory_anomaly', { stateFrom: '/cart', stateTo: '/checkout', zScore: 3.9 });
  assert.equal(rec.get().friction, 'high', 'two elevated signals on the current state');

  emit('exit_intent', { state: '/checkout', likelyNext: '/cart' });
  emit('user_idle', { state: '/checkout', idleMs: 120000 });
  const c = rec.get();
  assert.equal(c.recentSignals.length, 4, 'capped at maxSignals');
  assert.equal(c.recentSignals[0].type, 'dwell_time_anomaly');
  assert.equal(c.recentSignals[0].atMs, 1500);
  assert.equal(c.botSuspected, true);

  const prompt = rec.toPrompt();
  assert.match(prompt, /^\[session context\]/);
  assert.match(prompt, /current: \/checkout/);
  assert.match(prompt, /friction: high/);
  assert.match(prompt, /dwell_time_anomaly@\/checkout=2\.6/);
  assert.match(prompt, /note: automated traffic suspected/);

  emit('hesitation_detected', { state: '/x', trajectoryZScore: 1, dwellZScore: 2 });
  assert.equal(rec.get().friction, 'high');

  rec.dispose();
  assert.equal(listeners.size, 0, 'dispose unsubscribes every listener');
  rec.dispose(); // idempotent
});

test('speculation: a same-origin URL with a // path cannot redirect to another host', () => {
  const head = installFakeDocument();
  try {
    const m = makeManager();
    train(m);
    const stop = enableSpeculativeNavigation(m, {
      allow: ['/b'],
      minProbability: 0.5,
      toUrl: () => 'https://shop.example//other.example/page',
    });
    m.track('/a');
    const urls = JSON.parse(head.children[0].textContent).prefetch[0].urls;
    assert.deepEqual(urls, ['https://shop.example//other.example/page']);
    for (const u of urls) {
      assert.equal(new URL(u, 'https://shop.example/').host, 'shop.example');
    }
    stop();
    m.destroy();
  } finally {
    uninstallFakeDocument();
  }
});
