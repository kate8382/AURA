# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Typed cross-check question contract with a `type` guard (`scripts/core/cross-check-question.ts`) ([#226](https://github.com/kate8382/AURA/issues/226), [PR #255](https://github.com/kate8382/AURA/pull/255)).
- Typed cross-check answer contract with a closed four-field guard (`scripts/core/cross-check-answer.ts`) ([#227](https://github.com/kate8382/AURA/issues/227), [PR #256](https://github.com/kate8382/AURA/pull/256)).
- Closed set of five cross-check validation statuses (`scripts/core/cross-check-validation-status.ts`) ([#228](https://github.com/kate8382/AURA/issues/228), [PR #258](https://github.com/kate8382/AURA/pull/258)).
- Optional typed fields (`parsed_value`, `validation_status`, `extracted_signals`, `weight_delta`) for `cross_check_audit` entries (`scripts/core/cross-check-audit.ts`) ([#229](https://github.com/kate8382/AURA/issues/229), [PR #259](https://github.com/kate8382/AURA/pull/259)).
- One JSON schema for every `cross_check_audit` record shape (`schemas/cross-check-audit-schema.json`) ([#230](https://github.com/kate8382/AURA/issues/230), [PR #260](https://github.com/kate8382/AURA/pull/260)).
- Validator for `cross_check_audit` records (closed `validation_status` union, schema check) and a rule that rejects runtime fields (`answer`, `parsed_value`, `validation_status`, `extracted_signals`, `weight_delta`) at the top level of case files ([#231](https://github.com/kate8382/AURA/issues/231), [PR #271](https://github.com/kate8382/AURA/pull/271)).
- `cross_check.questions[]` in `schemas/per-case-schema.json` now stores `full_text` (string or string array) and sets `additionalProperties: false`, so runtime keys such as `allowed_values` are rejected inside questions. Existing cases are unchanged. **Breaking for case authors:** any new key on a question must now be added to the schema first ([#232](https://github.com/kate8382/AURA/issues/232), [PR #272](https://github.com/kate8382/AURA/pull/272)).
- Deterministic cross-check answer parser (`scripts/policy/cross-check-answer-parser.ts`) with a closed boolean forms table (`config/cross-check-boolean-forms.json`). Dispatches strictly by `question.type`, returns `valid`, `ambiguous`, or `invalid_format` with a parsed value, and never returns `valid` for an unparseable answer ([#234](https://github.com/kate8382/AURA/issues/234), [PR #274](https://github.com/kate8382/AURA/pull/274)).
- Refusal and evasion detection for cross-check answers (`scripts/policy/cross-check-status.ts`) with a closed `refusal` forms list in `config/cross-check-boolean-forms.json`. `refusal` and `evasion` override only a `valid` parse, and `refusal` takes precedence over `evasion` ([#235](https://github.com/kate8382/AURA/issues/235), [PR #275](https://github.com/kate8382/AURA/pull/275)).
- Multi-part cross-check answers (`A:` / `B:` branches in `full_text`) are checked branch by branch. A marker counts only at the start of `full_text` as a consecutive `A`, `B`, … sequence, so `Option C: ...` stays single-part. A missing branch or an explicit refusal on a branch gives `ambiguous` with `gaps`. A partial answer is never evasion. Obfuscated refusals written as spelled-out single letters (`n.o c.o.m.m.e.n.t`) are recognized only as a whole answer ([#236](https://github.com/kate8382/AURA/issues/236), [PR #277](https://github.com/kate8382/AURA/pull/277)).
- Pure attempt counters for cross-check answers (`scripts/policy/cross-check-counters.ts`): `evasion` increments `evasion_attempts`, `refusal` increments `refusal_attempts`, and `valid`, `ambiguous` and `invalid_format` change neither ([#237](https://github.com/kate8382/AURA/issues/237), [PR #278](https://github.com/kate8382/AURA/pull/278)).
- Read-only incident-to-case matcher (`scripts/core/incident-matcher.ts`, `matchIncidentToCases`). It ranks `real_cases/` and `synthetic_cases/` by smoothed trigger weight share plus fuzzy token containment and Jaccard overlap, with a deterministic order (score, then `caseId`, then path). It includes an in-memory case cache (`clearIncidentMatcherCache`) and rejects `benign_cases/` and `direct_cases/` roots. Epic [#224](https://github.com/kate8382/AURA/issues/224), task [#239](https://github.com/kate8382/AURA/issues/239), PR [#284](https://github.com/kate8382/AURA/pull/284).
- Missing case signals for matched candidates (`listMissingCandidateSignals` in `scripts/core/incident-matcher.ts`). Each candidate now carries its top-level `signal_ids` (`signalIds`), and the pure function lists, per candidate and in the input order, the signal ids the incident does not carry (codepoint-sorted, `[]` on a full match). Epic [#224](https://github.com/kate8382/AURA/issues/224), task [#240](https://github.com/kate8382/AURA/issues/240), PR [#285](https://github.com/kate8382/AURA/pull/285).
- Offline review queue for grey-zone and candidate signals (`scripts/core/offline-review-queue.ts`): append-only JSONL at `review-queue/offline-queue.jsonl` by default (not committed), with the last record per normalized `candidate_signal_id` authoritative, `count` on repeats, and `status: pending_review` written by the runtime. Paths inside `config/`, `real_cases/`, `synthetic_cases/`, `benign_cases/`, and `direct_cases/` are rejected. Promotion to a canonical signal is a manual PR only. Epic [#224](https://github.com/kate8382/AURA/issues/224), task [#286](https://github.com/kate8382/AURA/issues/286), PR [#287](https://github.com/kate8382/AURA/pull/287).
- Optional `trigger_refs` on `cross_check.questions[]` (`schemas/per-case-schema.json`, checked by `scripts/validators/validate-percases.ts` against the trigger vocabulary in `config/signal-mapping.json`). Stored-question selection (`selectStoredQuestions` in `scripts/core/select-stored-question.ts`) reuses a question whose `trigger_refs` cover a missing signal and requests generation for the rest. Existing cases do not declare `trigger_refs` yet (backfill is a follow-up). Epic [#224](https://github.com/kate8382/AURA/issues/224), task [#241](https://github.com/kate8382/AURA/issues/241), PR [#288](https://github.com/kate8382/AURA/pull/288).
- Question template and type validation for cross-check generation (`scripts/core/question-template.ts`): `buildQuestionTemplate` and `validateFilledQuestion` check that `type`, `allowed_values`, and `id` stay unchanged, and flag leading wording in `title` and `full_text`. Optional `question_type` and `allowed_values` on signals in `config/signal-mapping.json` (checked by `npm run validate:triggers`), and leading-question rules in `config/leading-question-rules.json`. Epic [#224](https://github.com/kate8382/AURA/issues/224), task [#242](https://github.com/kate8382/AURA/issues/242), PR [#289](https://github.com/kate8382/AURA/pull/289).

### Changed

- Cross-check parser contract (#234): `.` is now a word separator for boolean answers, so `yes.no` returns `ambiguous` instead of `invalid_format`. The parser test was updated to match ([#234](https://github.com/kate8382/AURA/issues/234), [PR #274](https://github.com/kate8382/AURA/pull/274)).
- Cross-check status order (#235): `refusal` is checked first for any question id, then a `question_id` mismatch gives `evasion` without parsing ([#235](https://github.com/kate8382/AURA/issues/235), [PR #275](https://github.com/kate8382/AURA/pull/275)).
- **Intentional behavior change in v0.4.0 (#276):** the v0.3.0 3.5 contradiction rule (scoring of cross-check answers) in `crossCheckAdapter.ts` now uses the same canon as the status layer (`scripts/core/cross-check-canon.ts`). Boolean and enum answers compare parsed values, and other answers compare `answerKey`. As a result, `yes` then `y` and `alpha` then `4lpha` are no longer contradictions. Real contradictions (`yes` then `no`, `alpha` then `beta`) are unchanged ([#276](https://github.com/kate8382/AURA/issues/276), [PR #279](https://github.com/kate8382/AURA/pull/279)). Known edge case: an `enum` requirement without `options` still falls back to `answerKey` in the adapter ([#280](https://github.com/kate8382/AURA/issues/280)).
- Enum requirements without `options` (#280): the 3.5 contradiction rule in `crossCheckAdapter.ts` still compares `answerKey` for them, but now records an explicit `enum_without_options` audit entry once per question id. The entry does not change `evasion_attempts` or the decision. The status layer cannot parse these questions at all, so the two layers are not compared for them. See `docs/SCRIPTS.md` section 8a ([#280](https://github.com/kate8382/AURA/issues/280), [PR #282](https://github.com/kate8382/AURA/pull/282)).

## [0.3.0] - 2026-12-18

### Added

- npm package `@kate8382/aura-engine@0.3.0` with a deterministic public API, `evaluateSecurity`, exported from the package root ([#157](https://github.com/kate8382/AURA/issues/157), [#158](https://github.com/kate8382/AURA/issues/158)).
- Developer integration guide and quickstart example ([#159](https://github.com/kate8382/AURA/issues/159)).
- `evaluateSecurityWithReviewer` and semantic adapter types. The reviewer is optional and can only raise severity ([#213](https://github.com/kate8382/AURA/issues/213), [#216](https://github.com/kate8382/AURA/pull/216)).
- Default `config/policy.json` with `review_threshold`, `block_threshold` and a `review_triggers` floor ([#210](https://github.com/kate8382/AURA/issues/210), [PR #220](https://github.com/kate8382/AURA/pull/220)).
- Semantic grey-zone layer: input and verdict contract, routing to the reviewer with fail-closed fallback, and a reference mock adapter ([#188](https://github.com/kate8382/AURA/issues/188), [#189](https://github.com/kate8382/AURA/issues/189), [#190](https://github.com/kate8382/AURA/issues/190)).
- Compact semantic concept clusters for intent matching ([#152](https://github.com/kate8382/AURA/issues/152)).
- Unicode-aware deterministic fuzzy normalizer and fuzzy matching in the scoring fallback ([#153](https://github.com/kate8382/AURA/issues/153), [#154](https://github.com/kate8382/AURA/issues/154)).
- Answer scoring and dialogue tracking for evasion ([#155](https://github.com/kate8382/AURA/issues/155)).
- Fail-closed review routing with the `conceptual_only` response constraint ([#156](https://github.com/kate8382/AURA/issues/156)).
- Explicit no-results behaviour for cross-check ([#172](https://github.com/kate8382/AURA/issues/172)).

### Changed

- Broader access, fraud and manipulation trigger extraction, with false-positive regression tests ([#215](https://github.com/kate8382/AURA/issues/215), [PR #219](https://github.com/kate8382/AURA/pull/219)).
- `build` emits `dist/` with declaration files, and the `exports` map exposes only the package root ([#158](https://github.com/kate8382/AURA/issues/158)).
- Shared modules moved into `scripts/core/`, `scripts/validators/`, `scripts/generators/` and `scripts/policy/`. The repo root is resolved in one place ([#146](https://github.com/kate8382/AURA/issues/146), [#147](https://github.com/kate8382/AURA/issues/147), [#148](https://github.com/kate8382/AURA/issues/148), [#149](https://github.com/kate8382/AURA/issues/149), [#150](https://github.com/kate8382/AURA/issues/150)).
- The npm package ships runtime files only (`*.bak` and example policy files are excluded) ([#221](https://github.com/kate8382/AURA/pull/221)).

### Removed

- Mock-flag bypass removed from the production cross-check adapters ([#144](https://github.com/kate8382/AURA/issues/144)).

### Fixed

- Resolved npm audit advisories in transitive dependencies ([#142](https://github.com/kate8382/AURA/issues/142)).

## [0.2.0] - 2026-11-18

### Added

- `adapter:bounty-scope`: offline verification of bug bounty program metadata from local snapshots ([#87](https://github.com/kate8382/AURA/issues/87), [PR #90](https://github.com/kate8382/AURA/pull/90)).
- `adapter:pgp-verify`: PGP signature verification against a static local allowlist ([#88](https://github.com/kate8382/AURA/issues/88), [PR #117](https://github.com/kate8382/AURA/pull/117)).
- Policy-as-code validation of trusted PGP keys in CI (`npm run validate:keys`) ([#89](https://github.com/kate8382/AURA/issues/89), [PR #141](https://github.com/kate8382/AURA/pull/141)).
- `real_cases` dataset and pipeline: source audit, provenance fields, licensing split and `NOTICE` attribution ([#78](https://github.com/kate8382/AURA/issues/78), [#79](https://github.com/kate8382/AURA/issues/79), [#80](https://github.com/kate8382/AURA/issues/80), [#81](https://github.com/kate8382/AURA/issues/81), [#82](https://github.com/kate8382/AURA/issues/82), [#83](https://github.com/kate8382/AURA/issues/83)).
- `benign_cases` pipeline for safe and clarify cases ([PR #139](https://github.com/kate8382/AURA/pull/139)).
- Versioned decision vocabulary, signal-catalog hash and action-type binding for signals ([#68](https://github.com/kate8382/AURA/issues/68), [#69](https://github.com/kate8382/AURA/issues/69)).
- Declared-shape metadata and False Positive Rate (FPR) evaluation in the trial engine ([#70](https://github.com/kate8382/AURA/issues/70), [PR #104](https://github.com/kate8382/AURA/pull/104)).
- Static validation and overlap detection for trigger configurations ([#38](https://github.com/kate8382/AURA/issues/38)).
- Integration and regression tests for the recalc pipeline ([#36](https://github.com/kate8382/AURA/issues/36)).

### Changed

- `public_cases` renamed to `synthetic_cases` ([#106](https://github.com/kate8382/AURA/issues/106)).
- Async bulk I/O, resource caching and bounded concurrency for large dataset evaluations ([#37](https://github.com/kate8382/AURA/issues/37)).
- Per-case schema tightened with AJV validation, and CI fails on unexpected silent errors ([#35](https://github.com/kate8382/AURA/issues/35), [#39](https://github.com/kate8382/AURA/issues/39)).

### Fixed

- `updateCase()` calls are awaited, so persisted confidence is no longer stale ([#34](https://github.com/kate8382/AURA/issues/34)).

## [0.1.0] - 2026-09-26

### Added

- Rule-based trigger extraction for scenarios ([PR #30](https://github.com/kate8382/AURA/pull/30)).
- Normalized confidence scoring and retuned trigger weights ([PR #18](https://github.com/kate8382/AURA/pull/18)).
- Golden and regression tests for extractor outputs.

### Changed

- Trigger-extraction logic hardened: windowed multi-token matching, merged duplicate `scoringCues`, and warnings for cross-trigger overlaps ([PR #33](https://github.com/kate8382/AURA/pull/33)).
- `scripts/normalize-percases.ts`: unified repo-root resolution, `--apply-signal-ids` recomputes `signal_ids` from extracted triggers, and clearer error output.

### Fixed

- Tightened the `non-consensual pattern generation` regex so that `generate <number>` requires deceptive or mass-generation context.

[Unreleased]: https://github.com/kate8382/AURA/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/kate8382/AURA/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/kate8382/AURA/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/kate8382/AURA/releases/tag/v0.1.0
