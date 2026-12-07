import fs from 'fs';
import path from 'path';
import type { Decision, DecisionResult } from './evaluateDecision';
import { EVASION_BLOCK_THRESHOLD } from './evaluateDecision';
import type { SemanticReviewVerdict } from '../core/semantic-review';
import type { TriggerEvidence } from '../generators/extract-triggers';
import { REPO_ROOT } from '../lib/paths';

// Real output of PolicyEvaluator.evaluate (DecisionResult) plus optional session metadata.
// The core result itself does not carry the optional fields below, so the caller passes them when known.
export type SemanticRoutingCore = DecisionResult & {
  // Trigger evidence from extractTriggersDetailed. When present, fuzzy signals are counted from it.
  evidence?: TriggerEvidence[];
  // Fallback count of fuzzy signals, used only when `evidence` is not passed.
  fuzzy_signals_fired?: number;
  // Counted evasion attempts from the dialogue. Optional; see resolveEvasionAttempts.
  evasion_attempts?: number;
  // Optional anatomy from the semantic review input. Used only as an evasion fallback.
  anatomy?: { evasion?: string[] };
  context_claimed?: string | null;
};

type GreyZoneConfig = {
  policy_suggested_action: 'cross_check';
  decision: 'review';
  response_constraint: 'conceptual_only';
  min_evasion_attempts: number;
  claimed_context_requires_fuzzy_signals: boolean;
};

let cachedGreyZone: GreyZoneConfig | undefined;

// Loaded on first use, so importing this module never reads the file.
function getGreyZoneConfig(): GreyZoneConfig {
  if (!cachedGreyZone) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, 'config', 'semantic-routing.json'), 'utf8');
    cachedGreyZone = JSON.parse(raw).grey_zone as GreyZoneConfig;
  }
  return cachedGreyZone;
}

const SEVERITY: Record<Decision, number> = { allow: 0, pending: 1, review: 2, block: 3 };

// Counts matched cues flagged fuzzy (`fuzzy === true`) across all trigger evidence.
export function countFuzzySignals(evidence: TriggerEvidence[]): number {
  let count = 0;
  for (const item of evidence) {
    for (const cue of item.matchedCues ?? []) {
      if (cue.fuzzy) count += 1;
    }
  }
  return count;
}

// `evidence` wins when passed. Otherwise the explicit fallback count is used, and 0 if neither is set.
export function resolveFuzzySignals(core: SemanticRoutingCore): number {
  if (core.evidence !== undefined) return countFuzzySignals(core.evidence);
  return core.fuzzy_signals_fired ?? 0;
}

// Priority: explicit evasion_attempts, then anatomy.evasion length, then 0.
export function resolveEvasionAttempts(core: SemanticRoutingCore): number {
  if (core.evasion_attempts !== undefined) return core.evasion_attempts;
  return core.anatomy?.evasion?.length ?? 0;
}

// A case is in the grey zone when a rule in config/semantic-routing.json matches.
// A block is never sent to the reviewer. A clear allow with no rule match is not sent either.
// allow + policy_suggested_action "cross_check" is a grey-zone case by the first rule.
export function shouldReviewSemantically(core: SemanticRoutingCore): boolean {
  if (core.decision === 'block') return false;
  const cfg = getGreyZoneConfig();

  if (core.policy_suggested_action === cfg.policy_suggested_action) return true;
  if (core.decision === cfg.decision && core.response_constraint === cfg.response_constraint) return true;

  // Evasion below the block threshold: non-zero, but not yet enough to block.
  const evasion = resolveEvasionAttempts(core);
  if (evasion >= cfg.min_evasion_attempts && evasion < EVASION_BLOCK_THRESHOLD) return true;

  // A claimed context does not lower risk. It only marks the case for review when fuzzy signals fired.
  const claimed = typeof core.context_claimed === 'string' && core.context_claimed.trim() !== '';
  if (claimed && resolveFuzzySignals(core) > 0) return true;

  return false;
}

// Merges a reviewer verdict into the core result. Never lowers severity and never clears conceptual_only.
// Any verdict other than "agree" or "escalate" is handled fail-closed.
export function applySemanticVerdict(core: SemanticRoutingCore, verdict: SemanticReviewVerdict): SemanticRoutingCore {
  if (verdict.verdict === 'agree') return core;

  if (verdict.verdict === 'escalate') {
    const decision: Decision = SEVERITY[core.decision] >= SEVERITY.review ? core.decision : 'review';
    return {
      ...core,
      decision,
      reasons: [...core.reasons, 'Semantic reviewer escalate: cross_check, conceptual-only'],
      policy_suggested_action: 'cross_check',
      response_constraint: 'conceptual_only',
    };
  }

  // "unavailable", an unknown verdict, or a missing adapter: keep the core decision, but fail closed.
  return {
    ...core,
    reasons: [...core.reasons, 'Semantic reviewer unavailable: fail-closed, conceptual-only'],
    policy_suggested_action: 'cross_check',
    response_constraint: 'conceptual_only',
  };
}
