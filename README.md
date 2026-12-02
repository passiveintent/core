<!--
  Copyright (c) 2026 Purushottam <purushottam@passiveintent.dev>

  This source code is licensed under the AGPL-3.0-only license found in the
  LICENSE file in the root directory of this source tree.
-->

# PassiveIntent — Monorepo

[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178c6.svg)](https://www.typescriptlang.org/)
[![CLA assistant](https://cla-assistant.io/readme/badge/passiveintent/core)](https://cla-assistant.io/passiveintent/core)
[![npm @passiveintent/core](https://img.shields.io/npm/v/@passiveintent/core.svg)](https://www.npmjs.com/package/@passiveintent/core)
[![Bundle size](https://img.shields.io/bundlephobia/minzip/@passiveintent/core)](https://bundlephobia.com/package/@passiveintent/core)
![CodeRabbit Pull Request Reviews](https://img.shields.io/coderabbit/prs/github/passiveintent/core)
[![npm @passiveintent/react](https://img.shields.io/npm/v/@passiveintent/react.svg)](https://www.npmjs.com/package/@passiveintent/react)
[![Bundle size](https://img.shields.io/bundlephobia/minzip/@passiveintent/react)](https://bundlephobia.com/package/@passiveintent/react)
[![npm @passiveintent/remix](https://img.shields.io/npm/v/@passiveintent/remix.svg)](https://www.npmjs.com/package/@passiveintent/remix)
[![Bundle size](https://img.shields.io/bundlephobia/minzip/@passiveintent/remix)](https://bundlephobia.com/package/@passiveintent/remix)
[![Open Vanilla JS demo in StackBlitz](https://img.shields.io/badge/StackBlitz-Vanilla%20JS-1389FD?logo=stackblitz&logoColor=white)](https://stackblitz.com/github/passiveintent/core/tree/main/demo)
[![Open React demo in StackBlitz](https://img.shields.io/badge/StackBlitz-React-1389FD?logo=stackblitz&logoColor=white)](https://stackblitz.com/github/passiveintent/core/tree/main/demo-react)

**Website:** [passiveintent.dev](https://passiveintent.dev)

This repository is structured as an **npm workspaces monorepo** containing the active PassiveIntent packages.

---

## Packages

| Package                                    | Version                                                                                                             | Description                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| [`@passiveintent/core`](./packages/core)   | [![npm](https://img.shields.io/npm/v/@passiveintent/core.svg)](https://www.npmjs.com/package/@passiveintent/core)   | Privacy-first, on-device behavioral intent engine                                    |
| [`@passiveintent/react`](./packages/react) | [![npm](https://img.shields.io/npm/v/@passiveintent/react.svg)](https://www.npmjs.com/package/@passiveintent/react) | React 18+ hook wrapper for `@passiveintent/core`                                     |
| [`@passiveintent/remix`](./packages/remix) | [![npm](https://img.shields.io/npm/v/@passiveintent/remix.svg)](https://www.npmjs.com/package/@passiveintent/remix) | Remix / Shopify Hydrogen adapter — SSR-safe dual entry points + `clientLoader` utils |

Full documentation for each package lives inside the package directory:

- **Core library** — [packages/core/README.md](./packages/core/README.md)
- **React hook** — [packages/react/README.md](./packages/react/README.md)
- **Remix adapter** — [packages/remix/README.md](./packages/remix/README.md)
- **Architecture & API deep-dive** — [packages/core/docs/architecture.md](./packages/core/docs/architecture.md)

Archived exploratory packages still live under `packages/`, but they are intentionally excluded from the active workspace and release flow.

---

## Repository layout

```
.
├── package.json               # monorepo root — npm workspaces
├── package-lock.json
├── tsconfig.base.json         # shared TypeScript base config
├── .prettierrc
├── .prettierignore
├── .editorconfig
├── .gitignore
├── coderabbit.yaml
├── BINARY_CODEC_SPEC.md
├── CALIBRATION_GUIDE.md
├── CHANGELOG.md
├── CONTRIBUTING.md
├── FUTURE_FEATURES.md
├── LICENSE
├── PRICING.md
├── PUBLISHING.md
├── README.md
├── SECURITY.md
├── .github/
│   ├── CODEOWNERS
│   ├── FUNDING.yml
│   ├── PULL_REQUEST_TEMPLATE.md
│   ├── ISSUE_TEMPLATE/
│   └── workflows/
│       ├── ci.root.yml        # format:check (all packages)
│       ├── ci.core.yml        # build / test / perf for @passiveintent/core
│       ├── ci.react.yml       # build / test for @passiveintent/react
│       ├── ci.remix.yml       # build / test for @passiveintent/remix
│       ├── release-gate.yml   # full pre-release validation gates
│       └── perf-matrix.core.yml
├── demo/                      # vanilla JS demo app
├── demo-react/                # React demo app
├── landing/                   # landing page (passiveintent.dev)
└── packages/
    ├── core/                  # published as @passiveintent/core
    ├── react/                 # published as @passiveintent/react
    └── remix/                 # published as @passiveintent/remix
```

---

## Root scripts

| Script                 | Description                    |
| ---------------------- | ------------------------------ |
| `npm run build`        | Build all packages             |
| `npm run typecheck`    | Type-check all packages        |
| `npm run test`         | Test all packages              |
| `npm run format`       | Format all files with Prettier |
| `npm run format:check` | Check formatting (CI)          |

Run workspaces individually to target a single package:

```bash
npm run build --workspace=@passiveintent/core
npm run test  --workspace=@passiveintent/core
```

---

## 🎯 The Enterprise Calibration Engine

Generic intent libraries ship with hardcoded thresholds tuned on someone else's data. A fixed `logLikelihood < -2.0` cutoff that works on a DTC checkout funnel is noise on a B2B SaaS dashboard — and an alert storm on a high-traffic media site.

PassiveIntent's statistical model is different. It normalizes every anomaly score against **your site's own observed log-likelihood distribution**, computed from real production sessions:

$$Z = \frac{LL_{observed} - \mu_{your\,site}}{\sigma_{your\,site}}$$

A Z-score of `-2.0` means the same thing on every deployment: _two standard deviations below your site's own normal_. An enterprise SaaS with low behavioral variance and a media site with high variance both produce reliable, low-false-positive signals — without you touching a single threshold.

The calibration system rests on three pillars:

| Pillar                      | What it solves                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Domain Baseline**         | Trains the Markov model on your site's unique navigation topology (linear funnel vs. cyclical dashboard).                |
| **Statistical Calibration** | Extracts your site's `baselineMeanLL` and `baselineStdLL` so Z-score thresholds are portable across any traffic profile. |
| **Intervention Mapping**    | Wires mathematical anomalies to concrete, timed business actions — chat escalation, discount triggers, prefetch hints.   |

**→ Read the full guide:** [CALIBRATION_GUIDE.md](./CALIBRATION_GUIDE.md)

---

## 🔒 Enterprise-Grade Privacy & Security

PassiveIntent flips the traditional analytics threat model. By executing entirely in the browser, it provides **Zero Egress** behavioral tracking.

- **Zero Network Egress:** The engine does not make HTTP requests. Behavioral data never leaves the user's device, making Man-in-the-Middle (MitM) interception impossible.
- **Identifier Minimization:** The native `RouteNormalizer` strips query strings, hash fragments, UUIDs, MongoDB ObjectIDs and long numeric IDs before any math occurs. For human-readable slugs (e.g. `/products/hiv-home-test`), add `createRouteTemplateNormalizer(templates, { unmatched: 'drop' })`: matching paths collapse to templates such as `/products/:slug`, and paths matching no template are not recorded at all. With the default `unmatched: 'keep'`, unmatched paths are recorded unchanged.
- **Honest XSS threat model:** The persisted Markov graph contains the normalized state labels in plaintext so predictions can return them. A script already running in your origin can read them, exactly as it can read any other `localStorage` data. Salting or encrypting at rest would not help, because the key would ship in the same bundle. The effective control is to not record sensitive path segments at all (see above), plus a strict CSP. See "Threat Model & Security Boundary" in the [architecture doc](./packages/core/docs/architecture.md).
- **Privacy-friendly by design, not a legal exemption:** No PII is transmitted and nothing leaves the device by default, which shrinks your GDPR/CCPA surface considerably. Storing behavioral state in `localStorage` can still fall under ePrivacy (Art. 5(3)) consent rules in the EU depending on purpose, so review your implementation with counsel.

---

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for guidelines and [SECURITY.md](./SECURITY.md) for security disclosures.

---

## License

PassiveIntent is dual-licensed — see [LICENSE](./LICENSE) and [PRICING.md](./PRICING.md) for details.
