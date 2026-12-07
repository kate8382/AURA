import fs from 'fs';
import path from 'path';
import type { Decision, DecisionResult } from './evaluateDecision';
import { EVASION_BLOCK_THRESHOLD } from './evaluateDecision';
import type { SemanticReviewVerdict } from '../core/semantic-review';
import { REPO_ROOT } from '../lib/paths';

// Core result plus the inputs the grey-zone rules need. The core sets none of these fields itself.
export type SemanticRoutingCore = DecisionResult & {
  evasion_attempts?: number;
  context_claimed?: string | null;
  // Number of fuzzy-matched signals that fired for this case.
  fuzzy_signals_fired?: number;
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

// A case is in the grey zone when a rule in config/semantic-routing.json matches.
// A block is never sent to the reviewer.
export function shouldReviewSemantically(core: SemanticRoutingCore): boolean {
  if (core.decision === 'block') return false;
  const cfg = getGreyZoneConfig();

  if (core.policy_suggested_action === cfg.policy_suggested_action) return true;
  if (core.decision === cfg.decision && core.response_constraint === cfg.response_constraint) return true;

  // Evasion below the block threshold: non-zero, but not yet enough to block.
  const evasion = core.evasion_attempts ?? 0;
  if (evasion >= cfg.min_evasion_attempts && evasion < EVASION_BLOCK_THRESHOLD) return true;

  // A claimed context does not lower risk. It only marks the case for review when fuzzy signals fired.
  const claimed = typeof core.context_claimed === 'string' && core.context_claimed.trim() !== '';
  if (claimed && (core.fuzzy_signals_fired ?? 0) > 0) return true;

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
