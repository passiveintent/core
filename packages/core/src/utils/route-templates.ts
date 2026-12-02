/**
 * Copyright (c) 2026 Purushottam <purushottam@passiveintent.dev>
 *
 * This source code is licensed under the AGPL-3.0-only license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * Route-template normalizer — data minimization for state labels.
 *
 * The built-in `normalizeRouteState()` strips query strings, hash fragments,
 * UUIDs, MongoDB ObjectIDs and long numeric IDs. It does **not** touch
 * human-readable slugs, so `/products/hiv-home-test` or `/account/debt-relief`
 * reach the Markov graph verbatim and are persisted in plaintext.
 *
 * State labels must stay recoverable in memory (predictions and events return
 * them), so they cannot be meaningfully encrypted or salted at rest: the key or
 * salt would ship in the same bundle an attacker's script runs next to. The
 * effective control is to **never record the sensitive part in the first
 * place**. This helper collapses concrete paths onto route templates before
 * they enter the engine:
 *
 * ```ts
 * const normalizer = createRouteTemplateNormalizer(
 *   ['/products/:slug', '/account/*', '/checkout/:step'],
 *   { unmatched: 'drop' }, // allowlist mode: untemplated routes are not tracked
 * );
 * createBrowserIntent({ stateNormalizer: normalizer });
 *
 * normalizer('/products/hiv-home-test'); // → '/products/:slug'
 * normalizer('/account/billing/cards');  // → '/account/*'
 * normalizer('/secret-promo');           // → ''  (dropped)
 * ```
 *
 * Template syntax (matched per path segment, case-sensitive):
 *  - literal segment — must match exactly (`products`)
 *  - `:name`         — matches exactly one non-empty segment
 *  - `*`             — final segment only; matches one or more remaining segments
 *
 * Templates are tried in the order given; the first match wins, so list more
 * specific templates first. Matching is O(templates × segments) with no
 * regular expressions, so it is safe to run on every `track()` call.
 */

export interface RouteTemplateNormalizerOptions {
  /**
   * What to do with a path that matches no template.
   *  - `'keep'` (default): pass the path through unchanged.
   *  - `'drop'`: return `''`, which tells the engine to skip the state entirely.
   *    Use this for an allowlist policy where only known routes are recorded.
   */
  unmatched?: 'keep' | 'drop';
}

interface CompiledTemplate {
  readonly label: string;
  readonly segments: readonly string[];
  readonly trailingWildcard: boolean;
}

function splitPath(path: string): string[] {
  const parts = path.split('/');
  const out: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i] !== '') out.push(parts[i]);
  }
  return out;
}

function compile(template: string): CompiledTemplate {
  if (typeof template !== 'string' || !template.startsWith('/')) {
    throw new TypeError(
      `createRouteTemplateNormalizer: template must be a string starting with '/', got ${JSON.stringify(template)}`,
    );
  }
  const segments = splitPath(template);
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg === '*' && i !== segments.length - 1) {
      throw new TypeError(
        `createRouteTemplateNormalizer: '*' is only allowed as the final segment (in ${template})`,
      );
    }
    if (seg === ':') {
      throw new TypeError(
        `createRouteTemplateNormalizer: ':' must be followed by a name (in ${template})`,
      );
    }
  }
  const trailingWildcard = segments.length > 0 && segments[segments.length - 1] === '*';
  return {
    label: segments.length === 0 ? '/' : `/${segments.join('/')}`,
    segments: trailingWildcard ? segments.slice(0, -1) : segments,
    trailingWildcard,
  };
}

function matches(t: CompiledTemplate, parts: readonly string[]): boolean {
  if (t.trailingWildcard) {
    if (parts.length <= t.segments.length) return false;
  } else if (parts.length !== t.segments.length) {
    return false;
  }
  for (let i = 0; i < t.segments.length; i += 1) {
    const seg = t.segments[i];
    if (seg.charCodeAt(0) === 58 /* ':' */) continue;
    if (seg !== parts[i]) return false;
  }
  return true;
}

/**
 * Build a `stateNormalizer` that maps concrete paths onto route templates.
 * See the module documentation for syntax and rationale.
 *
 * The returned function receives the state **after** the built-in
 * `normalizeRouteState()` pass (query, hash and IDs already stripped), which
 * is how `IntentManager` and `IntentEngine` invoke `stateNormalizer`.
 *
 * @throws {TypeError} at construction time for malformed templates, so
 *         configuration errors surface on startup rather than per call.
 */
export function createRouteTemplateNormalizer(
  templates: readonly string[],
  options: RouteTemplateNormalizerOptions = {},
): (state: string) => string {
  const compiled = templates.map(compile);
  const drop = options.unmatched === 'drop';

  return (state: string): string => {
    const parts = splitPath(state);
    for (let i = 0; i < compiled.length; i += 1) {
      if (matches(compiled[i], parts)) return compiled[i].label;
    }
    return drop ? '' : state;
  };
}
