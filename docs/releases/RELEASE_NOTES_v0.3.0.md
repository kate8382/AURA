# Release v0.3.0

**Milestone:** [Release v0.3.0](https://github.com/kate8382/AURA/milestones?state=all)

## Summary

v0.3.0 packages AURA as the npm library `@kate8382/aura-engine@0.3.0`. The package exposes a deterministic public API (`evaluateSecurity`) with a local policy file (`config/policy.json`) that defines thresholds and the `review_triggers` floor. The release also adds an optional semantic grey-zone reviewer, expands trigger extraction, and trims the published tarball to runtime files only.

## Architecture Diagrams

- **Consumer view** (what a developer gets after `npm install @kate8382/aura-engine@0.3.0`): [aura-consumer-v0.3.0.mmd](https://github.com/kate8382/AURA/blob/release/0.3.0-package-files/docs/diagrams/aura-consumer-v0.3.0.mmd)
- **Full project view** (offline contour, shared modules, build and packaging): [aura-v0.3.0.mmd](https://github.com/kate8382/AURA/blob/release/0.3.0-package-files/docs/diagrams/aura-v0.3.0.mmd)

### Consumer view

```mermaid
flowchart LR
    app["Consumer application<br/>npm install @kate8382/aura-engine@0.3.0"]

    subgraph entry["Root export '.' (dist/src/index.js)"]
        eval["evaluateSecurity(input)<br/>deterministic, in memory"]
        reviewer["evaluateSecurityWithReviewer(input, adapter)<br/>optional grey-zone adapter<br/>can only raise severity"]
    end

    subgraph shipped["Shipped files"]
        dist["dist/<br/>compiled engine + .d.ts"]
        policy["config/policy.json<br/>review_threshold, block_threshold,<br/>review_triggers"]
        runtime["config/*.json<br/>trigger weights, signal mapping,<br/>semantic concepts, context frames,<br/>bounty snapshot, trusted-keys manifest"]
        schemas["schemas/*.json<br/>input and verdict schemas"]
    end

    scoring["Deterministic scoring<br/>trigger extraction, fuzzy normalization,<br/>concept routing, confidence"]
    verdict{{"Verdict<br/>allow / review / block<br/>conceptual_only response constraint"}}
    enforce["Application enforces verdict<br/>AURA makes no external LLM calls"]

    app --> eval
    app -. optional .-> reviewer
    dist -. executes .-> eval
    dist -. executes .-> reviewer
    policy --> scoring
    runtime --> scoring
    schemas -. validates input and verdict .-> eval
    eval --> scoring
    reviewer --> scoring
    scoring --> verdict
    reviewer -. "grey zone only" .-> verdict
    verdict --> enforce
```

### Full project view

```mermaid
flowchart TB
    subgraph offline["Offline contour (repository only, not shipped)"]
        datasets["Datasets<br/>synthetic_cases/, real_cases/, benign_cases/"]
        gens["scripts/generators/<br/>extract-triggers, generate-trigger-weights,<br/>recalc_confidence, normalize-percases"]
        valid["scripts/validators/<br/>validate-percases, validate-semantic-concepts"]
        tests["scripts/__tests__/<br/>unit, integration, golden, package-pack"]
        pgpstore["scripts/policy/pgp/ + config/trusted-keys/<br/>PGP verify, manifest, trust store"]
    end

    subgraph core["Shared modules"]
        scorecore["scripts/core/<br/>config, fuzzy-normalize, cjk-segments,<br/>semantic-review, logger, utils"]
        policymod["scripts/policy/<br/>evaluateDecision, semanticRouting,<br/>crossCheckAdapter"]
    end

    config["config/<br/>policy.json (thresholds, review_triggers),<br/>trigger-weights, signal-mapping,<br/>semantic-concepts, context-frames"]
    schemas["schemas/*.json"]

    subgraph src["src/ public API"]
        api["src/index.ts<br/>evaluateSecurity, evaluateSecurityWithReviewer"]
    end

    build["npm run build<br/>tsc -p tsconfig.build.json -> dist/"]
    pack["npm pack / publish<br/>files whitelist: dist, config, schemas<br/>excludes .bak and policy.example.json"]
    npm[("npm registry<br/>@kate8382/aura-engine@0.3.0")]
    consumer["Consumer application"]

    datasets --> gens
    gens --> config
    valid --> datasets
    valid --> schemas
    tests --> gens
    tests --> valid
    tests --> policymod
    pgpstore --> policymod
    api --> scorecore
    api --> policymod
    policymod --> config
    scorecore --> config
    api --> build
    build --> pack
    config --> pack
    schemas --> pack
    pack --> npm
    npm --> consumer
    consumer -- "evaluateSecurity(input)" --> api
```

## Key Features & Epics

### 1. SDK & Public API Packaging (Epic [#163](https://github.com/kate8382/AURA/issues/163))

- **Public evaluation API ([#157](https://github.com/kate8382/AURA/issues/157)):** `evaluateSecurity` is exported from the package root (`src/index.ts`). It is deterministic and runs in memory.
- **Build and entry points ([#158](https://github.com/kate8382/AURA/issues/158)):** `build` compiles to `dist/` with declaration files. The `exports` map exposes only `.`.
- **Developer guide ([#159](https://github.com/kate8382/AURA/issues/159)):** integration guide and quickstart example.
- **Async reviewer and adapter types ([#213](https://github.com/kate8382/AURA/issues/213)):** `evaluateSecurityWithReviewer` and the semantic adapter types. The reviewer is optional and can only raise severity.

### 2. Policy Defaults (Issue [#210](https://github.com/kate8382/AURA/issues/210), PR [#220](https://github.com/kate8382/AURA/pull/220))

- Added `config/policy.json` with `review_threshold` (0.6), `block_threshold` (0.85), and `review_triggers`.
- Review routing has a trigger floor, so matching `review_triggers` routes to review even when the score is low.

### 3. Trigger Extraction (Issue [#215](https://github.com/kate8382/AURA/issues/215), PR [#219](https://github.com/kate8382/AURA/pull/219))

- Broad access, fraud, and manipulation extraction patterns, with false-positive regression tests.

### 4. Semantic Grey-Zone Layer (Epic [#187](https://github.com/kate8382/AURA/issues/187))

- Input and verdict contract for the grey-zone reviewer ([#188](https://github.com/kate8382/AURA/issues/188)).
- Grey-zone routing to the reviewer with fail-closed fallback ([#189](https://github.com/kate8382/AURA/issues/189)).
- Reference mock adapter, multilingual grey-zone tests, and integration docs ([#190](https://github.com/kate8382/AURA/issues/190)).

### 5. Policy, Fuzzy Matching & Intent (Epic [#162](https://github.com/kate8382/AURA/issues/162))

- Compact semantic concept clusters for intent matching ([#152](https://github.com/kate8382/AURA/issues/152)).
- Unicode-aware deterministic fuzzy normalizer ([#153](https://github.com/kate8382/AURA/issues/153)) and fuzzy matching in the scoring fallback ([#154](https://github.com/kate8382/AURA/issues/154)).
- Answer scoring and dialogue tracking for evasion ([#155](https://github.com/kate8382/AURA/issues/155)).
- Fail-closed review routing with the `conceptual_only` response constraint ([#156](https://github.com/kate8382/AURA/issues/156)).
- Explicit no-results behaviour for cross-check ([#172](https://github.com/kate8382/AURA/issues/172)).

### 6. Script & Test Architecture (Epic [#161](https://github.com/kate8382/AURA/issues/161))

- Shared modules moved to `scripts/core/`, case validators to `scripts/validators/`, generators to `scripts/generators/`, and policy modules to `scripts/policy/` ([#147](https://github.com/kate8382/AURA/issues/147), [#148](https://github.com/kate8382/AURA/issues/148), [#150](https://github.com/kate8382/AURA/issues/150), [#149](https://github.com/kate8382/AURA/issues/149)).
- Single repo-root resolver and removal of depth-dependent `__dirname` paths ([#146](https://github.com/kate8382/AURA/issues/146)).
- Migration map and finalized `SCRIPTS.md` ([#151](https://github.com/kate8382/AURA/issues/151)).

### 7. Technical Debt & Schema Alignment (Epic [#160](https://github.com/kate8382/AURA/issues/160))

- Resolved npm audit advisories in transitive dependencies ([#142](https://github.com/kate8382/AURA/issues/142)).
- Mock-flag bypass removed from production cross-check adapters ([#144](https://github.com/kate8382/AURA/issues/144)).
- Test coverage for the validation and confidence core ([#145](https://github.com/kate8382/AURA/issues/145)).

## Package Contents

- The npm `files` whitelist excludes `*.bak` files, `config/policy.example.json`, and `config/trusted-keys/README.md`.
- Runtime files that are read from disk are kept: `config/policy.json`, trigger and signal configs, `config/snapshots/bounty-programs.json`, `config/trusted-keys/manifest.json`, and `schemas/`.
- `npm pack --dry-run` lists 91 files (about 114.7 kB packed), down from 94 files (119.1 kB).

## Known Limitations

- The `evaluateSecurityWithReviewer` path requires a caller-supplied semantic adapter. The package does not ship an LLM client.
- Epic [#163](https://github.com/kate8382/AURA/issues/163) remains open in GitHub until the release is merged.

## Upgrade Notes

- `package.json` version is `0.3.0`. Install with `npm install @kate8382/aura-engine@0.3.0`.
- Pipeline diagrams are now named by release: `aura-v0.1.0` and `aura-v0.2.0`. Links inside tagged release notes still point to the old file names at their tags.
