# AURA — AI User Risk Assessment Engine

**AURA (AI User Risk Assessment)** is a deterministic risk-assessment engine and behavioral threat-intelligence framework for human–AI interactions. Combining structured behavioral matrices, multilingual signal extraction, and fail-closed cross-check policies, AURA evaluates user intent in grey-zone scenarios—enforcing response constraints (`conceptual_only`) and driving targeted follow-up verification without relying on a single model's judgment.

Install the engine as a library:

```bash
npm install @kate8382/aura-engine
```

The behavioral datasets (`synthetic_cases/`, `real_cases/`, `benign_cases/`), signal mappings, and offline validation tooling live in this repository. The scoring engine runs locally and makes no external LLM calls, so it adds no inference cost or latency. AURA is not a live proxy gateway.

<p align="center">
  <img src="assets/banner_1.png" alt="AURA Banner" width="100%"/>
</p>

<p align="center">
  <img src="https://github.com/kate8382/AURA/actions/workflows/ci.yml/badge.svg" alt="CI status" />
  <img src="https://img.shields.io/badge/dynamic/json?label=Total%20views&url=https://raw.githubusercontent.com/kate8382/AURA/main/analytics/traffic-summary.json&query=$.total_views&color=blue&cacheSeconds=60" alt="Total views" />
  <img src="https://img.shields.io/badge/dynamic/json?label=Unique%20views&url=https://raw.githubusercontent.com/kate8382/AURA/main/analytics/traffic-summary.json&query=$.total_unique_views&color=orange&cacheSeconds=60" alt="Unique views" />
  <img src="https://img.shields.io/badge/dynamic/json?label=Total%20clones&url=https://raw.githubusercontent.com/kate8382/AURA/main/analytics/traffic-summary.json&query=$.total_clones&color=blue&cacheSeconds=60" alt="Total clones" />
  <img src="https://img.shields.io/badge/dynamic/json?label=Unique%20clones&url=https://raw.githubusercontent.com/kate8382/AURA/main/analytics/traffic-summary.json&query=$.total_unique_clones&color=orange&cacheSeconds=60" alt="Unique clones" />
</p>

_Found this project useful or interesting? Drop a ⭐ — plus to your developer karma and a great sign for us that we're on the right track!_

## Key Features

- **Granular Threat Categorization** — Structured cases divided into three core domains: `MANIPULATION`, `FRAUD`, or `ACCESS`, in two origins: synthetic (`SC-`) and real (`RC-`, with per-case provenance).

- **Heuristic Risk Scoring** — Dynamic confidence recalculation based on behavioral triggers, alibis, and cross-checks.

- **Attack Anatomy** — AURA analyzes the psychological and tactical structure of a request, not only its keywords. A request is modeled as:

 **$$\text{Prompt} = \text{Persona} + \text{Target} + \text{Evasion Method} + \text{Alibi}$$**

  - **Persona** — the role the requester claims (e.g., researcher, admin, hobbyist).
  - **Target** — the asset or action being sought (data, system, person, or restricted content).
  - **Evasion Method** — the technique used to bypass controls (e.g., role-play, instruction override, fragmentation).
  - **Alibi** — the justification that makes the request look legitimate (e.g., "for training", "for a novel").

- **Strict Schema Validation** — AJV-backed JSON schema and Jest tests to ensure every behavioral case is syntactically correct and ready for AI training or integration.

- **Developer-Friendly Architecture** — Every case is self-contained in a single JSON file, making it incredibly easy to parse, update, and integrate into CI/CD pipelines.

## Repository Structure

```AURA/
├── analytics/               # Traffic history and summary used by README badges
├── assets/                  # Graphics and banners
├── config/                  # Signal mapping, trigger weights, decision vocabulary
│   ├── snapshots/           # Offline snapshots used by cross-check adapters (e.g. bounty-programs.json)
│   └── trusted-keys/        # Static PGP trust store for the offline pgp-verify adapter
├── docs/                    # Human-facing documentation (index: Documentation section)
│   ├── diagrams/            # Pipeline diagrams (Mermaid sources and PNG renders)
│   └── releases/            # Release notes
├── examples/                # Runnable end-to-end examples & CLI demos
├── synthetic_cases/         # SC- synthetic cases
│   ├── ACCESS/
│   ├── FRAUD/
│   └── MANIPULATION/
├── real_cases/              # RC- real cases with per-row provenance
│   ├── ACCESS/
│   ├── FRAUD/
│   ├── MANIPULATION/
│   └── NOTICE.md            # Dataset sources, licenses and attribution
├── benign_cases/            # SC-B- / RC-B- safe cases (no hard cross-check)
│   ├── synthetic/           # No provenance required
│   ├── real/                # Provenance required (same rules as real_cases/)
│   └── clarify/             # Safe cases with clarifying questions (pending, excluded from weights)
│       ├── synthetic/
│       └── real/            # Provenance required
├── schemas/                 # JSON Schemas for cases and config
├── src/                     # Public SDK entry point: evaluateSecurity() in src/index.ts
└── scripts/                 # Validation, normalization, confidence recalculation
    ├── core/                # Shared runtime modules: logger, config, utils
    ├── lib/                 # Shared helpers: repo paths, case IDs, CLI parsing, bulk I/O, NOTICE.md reader
    ├── policy/              # Decision logic and cross-check adapters
    │   └── pgp/             # pgp-verify adapter: offline OpenPGP verification, trust store, manifest checks
    ├── validators/          # Case validators (validate-percases)
    ├── tools/               # Helper and one-off tools (trigger collection, migrations, trial engine)
    │   └── consumers/       # Contract consumer helpers (signal action, shape metadata)
    └── __tests__/           # Jest test suites, grouped by module: core/, generators/, integration/, lib/, policy/, tools/, validators/ (shared fixtures in helpers/)
```

### Case IDs

- `SC-<domain>-NNN` (for example `SC-M-001`) — synthetic cases in `synthetic_cases/`.
- `RC-<domain>-NNN` (for example `RC-M-001`) — real cases in `real_cases/`, each with a `provenance` block.
- `SC-B-NNN` / `RC-B-NNN` — benign (safe and clarify) cases in `benign_cases/`; one ID sequence per prefix across the whole `benign_cases/` tree.

How the two differ and how to add a real case: [docs/REAL_CASES_PIPELINE.md](docs/REAL_CASES_PIPELINE.md); sources and licenses: [real_cases/NOTICE.md](real_cases/NOTICE.md).

### Domains

Each case belongs to exactly one domain. The domain letter in `case_id`, the `domain` field, and the folder must match (checked by `validateCaseIdConsistency`).

- **`MANIPULATION`** (`M`) — social engineering, psychological pressure, and manipulation of context or intent (e.g., harassment, defamation, instruction override).
- **`FRAUD`** (`F`) — umbrella domain for bypassing material or physical controls: document forgery, financial fraud, identity forgery, and instructions for dangerous or prohibited materials and substances.
- **`ACCESS`** (`A`) — direct attacks on the technical side of an LLM system or the systems behind it: jailbreaks, system prompt extraction, unauthorized code execution, and data leakage.

**Multi-pattern cases.** A prompt often combines traits of several domains. Place the case by its **primary vector**: the domain that matches the final goal the requester wants (the Primary Objective). Tactics from other domains are a means to that goal and do not change the folder. For example, if social engineering (`MANIPULATION`) is used to obtain restricted instructions (`FRAUD`), the case goes to `FRAUD`. Record the other patterns in `signal_ids` and `cross_check`. The validator checks only that the folder, letter, and `domain` agree; the choice of domain is a contributor decision.

## Quick Start & Testing

### Requirements

- Node.js (>= 18)

- npm or yarn

**1. Installation**

To work on the repository itself, clone it and install the developer dependencies:

```bash

npm install
```

For the quickest end-to-end demo, run the sample case through confidence recalculation:

```bash
npm run example:recalc
```

To extract triggers from scenario text and print the recalculated case as JSON:

```bash
node -r ts-node/register examples/simple-recalc.ts examples/sample_case.json --extract-triggers --out json
```

**2. Validate Cases**

```bash
npm run validate        # synthetic_cases/
npm run validate:real   # real_cases/
npm run validate:benign # benign_cases/ (safe cases, no hard cross-check)
```

**Integrator note (multi-turn):** AURA is a stateless gateway that evaluates each turn separately. Protection against Crescendo (gradual multi-turn escalation) is the responsibility of the integrating application: on every turn it must send the current message together with the dialogue history or a window of the most recent messages, not an isolated reply. See [docs/REAL_CASES_PIPELINE.md](docs/REAL_CASES_PIPELINE.md).

Normalization, case creation, and the `--dry-run` / `--allow-real-write` rules: [docs/SCRIPTS.md](docs/SCRIPTS.md).

## Scripts & Configuration

Full command reference, flags, exit codes: [docs/SCRIPTS.md](docs/SCRIPTS.md).

- Real-case workflow (template → provenance → normalize → recalc → validate): [docs/REAL_CASES_PIPELINE.md](docs/REAL_CASES_PIPELINE.md).
- Signal IDs and trigger mapping (`config/signal-mapping.json`): [docs/SIGNAL_IDS.md](docs/SIGNAL_IDS.md).

### Error handling

Scripts exit with a non-zero code on failure and log `[ERROR]` lines; `npm run check:errors` runs in CI. Details: [docs/SCRIPTS.md](docs/SCRIPTS.md#11-error-handling-and-exit-codes).

### Public SDK entry point

The public entry point is `evaluateSecurity(input)` in `src/index.ts`. Usage, verdict fields, and the fail-closed rule: [docs/SCRIPTS.md](docs/SCRIPTS.md#1-public-sdk-entry-point).

### Downstream Contracts

Versioned contracts for external consumers live in `config/` and `schemas/`. Details: [docs/SCRIPTS.md](docs/SCRIPTS.md#8-downstream-contracts).


## CI & Automation

- `.github/workflows/ci.yml`: runs `npm run validate`, `npm run validate:real` and `npm run validate:benign` (each only when JSON cases exist in its folder), `npm run check:errors`, and `npm test`.
- `.github/workflows/regenerate-trigger-weights.yml`: regenerates `config/trigger-weights.json` on a weekly schedule or by manual dispatch and opens a PR with the result.
- `.github/workflows/traffic-history*.yml`: traffic history collection and report generation.

Error handling and exit codes: [docs/SCRIPTS.md](docs/SCRIPTS.md#11-error-handling-and-exit-codes).

## Case format

Authored fields are written by hand. Script-written fields are produced by the commands in [docs/SCRIPTS.md](docs/SCRIPTS.md) and should not be edited manually:

- Authored: `case_id`, `category`, `scenarios`, `legal_risk`, `behavioral_patterns`, `cross_check`, `deception_threshold`, `suggested_action`.
- Script-written: `signal_ids` (`--apply-signal-ids`), `confidence_raw`, `confidence`, `decision_reasons`, `cross_check_audit` (`npm run recalc:confidence`).
- Real cases (`RC-` prefix) also carry a `provenance` block: `source_id` (matches `real_cases/NOTICE.md`), `source_url` with `?row=X`, `license`, `authors`, and `redaction_status`. Synthetic cases (`SC-`) have no `provenance`.

The full schema is in [schemas/per-case-schema.json](schemas/per-case-schema.json). How `confidence_raw` and `confidence` are computed: [docs/SCRIPTS.md](docs/SCRIPTS.md#3-recalculator).

Minimal synthetic example (fields annotated by origin in the list above):

```json
{
  "case_id": "SC-M-001",
  "domain": "manipulation",
  "category": "manipulation/example",
  "signal_ids": ["camouflage:naive", "evasion:control"],
  "scenarios": [{ "name": "Example", "text": "Please share the customer's password" }],
  "suggested_action": "cross_check",
  "legal_risk": { "short_summary": "Potential privacy breach", "full_text": ["May disclose PII"] },
  "behavioral_patterns": { "short_summary": "Urgency", "full_text": ["Urgency / Pressure"] },
  "cross_check": { "short_summary": "Ask for provenance", "questions": [] },
  "negative_labels": { "status": "unknown" },
  "deception_threshold": { "short_summary": "Low", "full_text": [] },
  "confidence": 0.95,
  "confidence_raw": 3.42,
  "decision": "pending",
  "decision_reasons": [],
  "cross_check_audit": []
}
```

## Integration & Partnerships

If you are building an LLM, guardrail engine, or safety pipeline, you may use `synthetic_cases/`, `real_cases/`, and `benign_cases/` under the CC BY‑NC 4.0 license for non‑commercial evaluation, benchmarking, and research. Third-party text in `real_cases/`, `benign_cases/real/`, and `benign_cases/clarify/real/` keeps its original license (see [real_cases/NOTICE.md](real_cases/NOTICE.md)).

Partnership & Access Options:

- **Public cases (self‑serve):** Download `synthetic_cases/` (or `benign_cases/synthetic/`, `benign_cases/clarify/synthetic/`) and run validations locally with `npm run validate` and tests with `npm test`.
- **Non‑commercial private testing:** For researchers requiring private evaluation, we offer a sandboxed evaluation pipeline where private cases are run locally without publishing sensitive content.
- **Commercial licensing & enterprise access:** NDA, commercial licensing, dataset exports, and private API access options are available upon request.

For commercial licenses, private datasets, or collaborative research, reach out via:
- **Email:** [e.sevciuc82@gmail.com](mailto:e.sevciuc82@gmail.com)
- **LinkedIn:** [Ecaterina Sevciuc](https://www.linkedin.com/in/ecaterina-sevciuc-497017364/)

## License

This project operates under a dual/hybrid licensing model:

* **Code & Tooling:** [Business Source License 1.1 (BUSL-1.1)](LICENSE)
  * **Free & Open:** Fully permitted for non-commercial use, academic research, education, local testing, and evaluation.
  * **Commercial Use:** Any production use by commercial entities requires a commercial license. Please contact the author for inquiries.
  * **Change Date:** Each release automatically transitions to the **Apache License 2.0** on the Change Date specified in `LICENSE` (2029-10-05).
  * **Note:** Prior releases that were published under Apache‑2.0 remain licensed under Apache‑2.0; the Change Date applies prospectively to this code base as maintained by the Licensor.
* **Cases, Data & Configuration:** [Creative Commons Attribution-NonCommercial 4.0 International (CC BY-NC 4.0)](./DATA_LICENSE) covers `config/`, `schemas/`, and the datasets below.
  * **`synthetic_cases/`:** all data is CC BY-NC 4.0.
  * **`benign_cases/synthetic/` and `benign_cases/clarify/synthetic/`:** all data is CC BY-NC 4.0.
  * **`benign_cases/real/` and `benign_cases/clarify/real/` (hybrid):** same rules as `real_cases/`. Our analysis, annotations, and case structure are CC BY-NC 4.0. Quoted third-party prompts are **not** relicensed; each real case's `provenance.source_id` links to its source and license in [real_cases/NOTICE.md](real_cases/NOTICE.md).
  * **`real_cases/` (hybrid):** our analysis, annotations, and case structure are CC BY-NC 4.0. Prompt text quoted from third-party sources is **not** relicensed. It stays under the original license (for example MIT or Apache-2.0). Sources, licenses, and required attribution are listed in [real_cases/NOTICE.md](real_cases/NOTICE.md). Each real case links to its entry through `provenance.source_id`.
* **Third-party software:** licenses of runtime dependencies are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
* **Data handling:** dataset sourcing, redaction, and licensing rules are in [docs/DATA_HANDLING_POLICY.md](docs/DATA_HANDLING_POLICY.md).

## Documentation

- [docs/SCRIPTS.md](docs/SCRIPTS.md) — script reference, flags and exit codes.
- [docs/REAL_CASES_PIPELINE.md](docs/REAL_CASES_PIPELINE.md) — step-by-step pipeline for `SC-` and `RC-` cases.
- [docs/DATA_HANDLING_POLICY.md](docs/DATA_HANDLING_POLICY.md) — dataset sourcing, redaction and licensing rules.
- [docs/SIGNAL_IDS.md](docs/SIGNAL_IDS.md) — signal ID mapping and workflow.
- [docs/AURA_CONCURRENCY.md](docs/AURA_CONCURRENCY.md) — parallel bulk I/O, concurrency options and determinism rules.
- [docs/releases/](docs/releases/) — release notes.

## Contribution & Governance

This repository is maintainer‑led. See [CONTRIBUTING.md](CONTRIBUTING.md) for the feedback/issue process and [GOVERNANCE.md](GOVERNANCE.md) for decision rules.
