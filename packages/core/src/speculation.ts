/**
 * Copyright (c) 2026 Purushottam <purushottam@passiveintent.dev>
 *
 * This source code is licensed under the AGPL-3.0-only license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * Predictive prefetch / prerender via the Speculation Rules API.
 *
 * On every `state_change` the engine's Markov graph is asked for likely next
 * routes; those that pass the caller's allowlist are written into a single
 * `<script type="speculationrules">` element so the browser can fetch (or
 * fully prerender) them before the user clicks. Browsers without Speculation
 * Rules support get `<link rel="prefetch">` hints instead.
 *
 * Learning happens on-device from the user's own navigation, so unlike
 * analytics-driven predictive prefetching this needs no data export.
 *
 * ```ts
 * const intent = createBrowserIntent();
 * const stop = enableSpeculativeNavigation(intent, {
 *   allow: new Set(['/pricing', '/signup', '/checkout']),
 * });
 * ```
 *
 * Safety defaults:
 *  - An allowlist (`allow`) is **required**; nothing is speculated without it.
 *  - Default action is `'prefetch'` (fetches the document only). `'prerender'`
 *    executes the target page's JavaScript, including analytics, so opt in
 *    deliberately.
 *  - Templated labels (any segment starting with `:` or equal to `*`, e.g.
 *    `/products/:id`) are skipped unless `toUrl` maps them to a real URL.
 *  - Only same-origin `http(s)` URLs are emitted, as absolute URLs.
 *  - SSR-safe: a no-op returning a no-op disposer when `document` is absent.
 */

import type { StateChangePayload } from './types/events.js';

/** Minimal surface required from the engine (satisfied by `IntentManager`). */
export interface SpeculationSource {
  on(event: 'state_change', listener: (payload: StateChangePayload) => void): () => void;
  predictNextStates(
    threshold: number,
    sanitize: (state: string) => boolean,
  ): { state: string; probability: number }[];
}

export interface SpeculativeNavigationOptions {
  /**
   * Routes that may be speculated. A `Set`/array of state labels, or a
   * predicate. Required — speculation without an allowlist is refused.
   */
  allow: ReadonlySet<string> | readonly string[] | ((state: string) => boolean);
  /** Minimum transition probability in [0, 1]. Default `0.4`. */
  minProbability?: number;
  /** Maximum number of URLs speculated at once. Default `2`. */
  maxUrls?: number;
  /** `'prefetch'` (default) or `'prerender'`. */
  action?: 'prefetch' | 'prerender';
  /**
   * Speculation Rules `eagerness`. Default `'moderate'` (Chrome speculates on
   * ~200 ms hover or pointerdown), which keeps wasted bandwidth low while still
   * starting before the click. `'immediate'` speculates as soon as rules land.
   */
  eagerness?: 'immediate' | 'eager' | 'moderate' | 'conservative';
  /**
   * Map a state label to a URL path. Use this when labels are templates or
   * differ from real paths. Return `null` to skip a candidate.
   * Default: the label itself, skipped when it contains template segments.
   */
  toUrl?: (state: string) => string | null;
  /** Called with the URLs written on each update (useful for logging/tests). */
  onUpdate?: (urls: string[]) => void;
}

const SCRIPT_ATTR = 'data-passiveintent-speculation';

function isTemplated(label: string): boolean {
  const parts = label.split('/');
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i];
    if (p.charCodeAt(0) === 58 /* ':' */ || p === '*') return true;
  }
  return false;
}

function toAllowPredicate(
  allow: SpeculativeNavigationOptions['allow'],
): ((state: string) => boolean) | null {
  if (typeof allow === 'function') return allow;
  if (allow instanceof Set) return (s) => allow.has(s);
  if (Array.isArray(allow)) {
    const set = new Set(allow);
    return (s) => set.has(s);
  }
  return null;
}

function supportsSpeculationRules(doc: Document): boolean {
  const Script = doc.defaultView?.HTMLScriptElement as
    | (typeof HTMLScriptElement & { supports?: (type: string) => boolean })
    | undefined;
  return typeof Script?.supports === 'function' && Script.supports('speculationrules');
}

/**
 * Wire Markov-graph predictions to browser speculative loading.
 * Returns a disposer that unsubscribes and removes any inserted elements.
 *
 * @throws {TypeError} when `allow` is missing or of the wrong type.
 */
export function enableSpeculativeNavigation(
  source: SpeculationSource,
  options: SpeculativeNavigationOptions,
): () => void {
  const allowPredicate = toAllowPredicate(options?.allow);
  if (allowPredicate === null) {
    throw new TypeError(
      'enableSpeculativeNavigation: `allow` (Set, array or predicate) is required',
    );
  }

  const doc: Document | undefined = typeof document !== 'undefined' ? document : undefined;
  if (!doc || !doc.head) return () => {};

  const minProbability = options.minProbability ?? 0.4;
  const maxUrls = Math.max(0, Math.floor(options.maxUrls ?? 2));
  const action = options.action === 'prerender' ? 'prerender' : 'prefetch';
  const eagerness = options.eagerness ?? 'moderate';
  const toUrl =
    options.toUrl ?? ((state: string): string | null => (isTemplated(state) ? null : state));
  const origin = doc.location?.origin;
  const useRules = supportsSpeculationRules(doc);

  let inserted: HTMLElement[] = [];
  let lastKey = '';

  const clear = (): void => {
    for (let i = 0; i < inserted.length; i += 1) inserted[i].remove();
    inserted = [];
  };

  const resolveUrls = (): string[] => {
    const candidates = source.predictNextStates(minProbability, allowPredicate);
    const urls: string[] = [];
    for (let i = 0; i < candidates.length && urls.length < maxUrls; i += 1) {
      let mapped: string | null;
      try {
        mapped = toUrl(candidates[i].state);
      } catch {
        mapped = null;
      }
      if (!mapped) continue;
      let parsed: URL;
      try {
        parsed = new URL(mapped, doc.baseURI);
      } catch {
        continue;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      if (origin && parsed.origin !== origin) continue;
      // Emit the absolute URL. A bare pathname is re-parsed by the browser, and
      // a same-origin path such as '//other.example/x' would then resolve to
      // another host, bypassing the origin check above.
      const href = parsed.origin + parsed.pathname + parsed.search;
      if (!urls.includes(href)) urls.push(href);
    }
    return urls;
  };

  const update = (): void => {
    const urls = resolveUrls();
    const key = urls.join('\n');
    if (key === lastKey) return;
    lastKey = key;
    clear();
    if (urls.length > 0) {
      if (useRules) {
        const script = doc.createElement('script');
        script.type = 'speculationrules';
        script.setAttribute(SCRIPT_ATTR, '');
        script.textContent = JSON.stringify({
          [action]: [{ source: 'list', urls, eagerness }],
        });
        doc.head.appendChild(script);
        inserted.push(script);
      } else {
        for (let i = 0; i < urls.length; i += 1) {
          const link = doc.createElement('link');
          link.rel = 'prefetch';
          link.href = urls[i];
          link.setAttribute(SCRIPT_ATTR, '');
          doc.head.appendChild(link);
          inserted.push(link);
        }
      }
    }
    options.onUpdate?.(urls);
  };

  const unsubscribe = source.on('state_change', update);

  return () => {
    unsubscribe();
    clear();
    lastKey = '';
  };
}
