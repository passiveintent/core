/**
 * Copyright (c) 2026 Purushottam <purushottam@passiveintent.dev>
 *
 * This source code is licensed under the AGPL-3.0-only license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { mkdtempSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execSync } from 'node:child_process';

const tempRoot = mkdtempSync(join(tmpdir(), 'passive-intent-pack-'));

let tarballPath = '';
try {
  const tarballName = execSync('npm pack --silent', { encoding: 'utf-8' }).trim();
  tarballPath = join(process.cwd(), tarballName);
  const consumerDir = join(tempRoot, 'consumer');

  mkdirSync(consumerDir, { recursive: true });
  writeFileSync(
    join(consumerDir, 'package.json'),
    JSON.stringify({ name: 'consumer-smoke', version: '1.0.0', type: 'module' }, null, 2),
  );

  execSync(`npm install --silent "${tarballPath}"`, { cwd: consumerDir, stdio: 'inherit' });

  const smoke = `
import { IntentManager, MarkovGraph, BloomFilter } from '@passiveintent/core';
import {
  BrowserLifecycleAdapter,
  ContinuousGraphModel,
  LocalStorageAdapter,
  MouseKinematicsAdapter,
} from '@passiveintent/core/plugins/web';
import {
  computeLift,
  createOutcomeRecorder,
  createSessionContextRecorder,
  enableSpeculativeNavigation,
} from '@passiveintent/core/extensions';
import { createRouteTemplateNormalizer } from '@passiveintent/core';
const g = new MarkovGraph();
g.incrementTransition('home', 'search');
const b = new BloomFilter();
b.add('home');
const m = new IntentManager({ storageKey: 'smoke-test', botProtection: false });
new ContinuousGraphModel();
new LocalStorageAdapter();
new BrowserLifecycleAdapter();
new MouseKinematicsAdapter();
const ctx = createSessionContextRecorder(m);
enableSpeculativeNavigation(m, { allow: ['/search'] }); // no-op without document
if (createRouteTemplateNormalizer(['/p/:slug'])('/p/x') !== '/p/:slug') {
  throw new Error('route template smoke validation failed');
}
m.track('home');
m.track('search');
if (ctx.get().currentState !== 'search') {
  throw new Error('extensions smoke validation failed');
}
const outcome = createOutcomeRecorder(m);
m.trackConversion({ type: 'purchase', value: 1 });
if (!outcome.record().converted || computeLift([outcome.record()]).treatment.sessions !== 1) {
  throw new Error('outcome smoke validation failed');
}
if (!b.check('home') || g.getProbability('home', 'search') <= 0) {
  throw new Error('Package smoke validation failed');
}
console.log('package smoke test passed');
`;

  // Write smoke test to file instead of using stdin (Node 24+ doesn't support --input-type with stdin)
  const smokeFilePath = join(consumerDir, 'smoke-test.mjs');
  writeFileSync(smokeFilePath, smoke);
  execSync(`node ${smokeFilePath}`, {
    cwd: consumerDir,
    stdio: 'inherit',
  });

  console.log('verify-package: success');
} finally {
  try {
    if (tarballPath) unlinkSync(tarballPath);
  } catch {
    // ignore cleanup errors
  }
  rmSync(tempRoot, { recursive: true, force: true });
}
