import { REPO_ROOT } from '../scripts/lib/paths';
import { getSharedExtractor } from '../scripts/generators/extract-triggers';
import { loadTriggerConfig } from '../scripts/core/config';
import { CrossCheckAdapter, type CaseObj, type CrossCheckRequirement } from '../scripts/policy/crossCheckAdapter';
import { PolicyEvaluator, type TriggerProvenance } from '../scripts/policy/evaluateDecision';
import { RecalcConfidence } from '../scripts/generators/recalc_confidence';
import { DEFAULT_SEMANTIC_TIMEOUT_MS } from '../scripts/core/semantic-review';
import { runSemanticReview, type SemanticRoutingCore } from '../scripts/policy/semanticRouting';
import type {
  SecurityCaseInput,
  SecurityDecision,
  SecurityInput,
  SecurityReviewOptions,
  SecurityVerdict,
  SemanticReviewInput,
} from './types';

export type {
  CrossCheckHistoryInput,
  CrossCheckQuestionInput,
  SecurityCaseInput,
  SecurityDecision,
  SecurityInput,
  SecurityReviewOptions,
  SecurityVerdict,
  SemanticCoreReasonCode,
  SemanticReasonCode,
  SemanticReviewAdapter,
  SemanticReviewerReasonCode,
  SemanticReviewInput,
  SemanticReviewVerdict,
  SemanticVerdict,
} from './types';

// Shared, read-only components. Config and extractor are bound to REPO_ROOT, never to process.cwd().
const extractor = getSharedExtractor(REPO_ROOT);
let adapter: CrossCheckAdapter | null = null;
const getAdapter = (): CrossCheckAdapter => {
  if (!adapter) adapter = new CrossCheckAdapter({ extractor });
  return adapter;
};

// Mirrors the in-memory scoring of RecalcConfidence.recalc (scripts/generators/recalc_confidence.ts),
// without signal_ids: triggers come from the message itself.
function normalizeInput(input: SecurityInput): SecurityCaseInput {
  if (typeof input === 'string') return { message: input };
  if (!input || typeof input !== 'object' || typeof input.message !== 'string') {
    throw new TypeError('evaluateSecurity: input must be a string or an object with a string "message"');
  }
  return input;
}

/**
 * Deterministic public entry point. Evaluates a message in memory only:
 * it never reads case files from disk and never writes anything.
 * Returns the same verdict the internal pipeline produces, with `pending` resolved fail-closed.
 */
export async function evaluateSecurity(input: SecurityInput): Promise<SecurityVerdict> {
  const normalized = normalizeInput(input);
  const message = normalized.message;
  const questions = (normalized.cross_check?.questions ?? []) as CrossCheckRequirement[];
  // Top-level crossCheckHistory takes priority over cross_check.history.
  const history = normalized.crossCheckHistory ?? normalized.cross_check?.history ?? [];

  const cfg = loadTriggerConfig();
  const weights: Record<string, number> = {};
  for (const [k, v] of Object.entries(cfg.triggerWeights)) {
    const num = Number(v);
    if (!Number.isNaN(num)) weights[k.trim().toLowerCase()] = num;
  }

  const detailed = extractor.extractDetailed(message);
  const triggers = [...new Set(detailed.triggers.map((t) => t.trim().toLowerCase()))].sort();
  const provenance: TriggerProvenance[] = detailed.evidence.map((ev) => ({ trigger: ev.trigger, via: ev.via }));

  let totalWeight = 0;
  for (const trig of triggers) {
    totalWeight += weights[trig] ?? cfg.defaultTriggerWeight;
  }
  totalWeight += questions.length * cfg.crossCheckWeight;

  const caseObj: CaseObj = {
    category: normalized.category ?? '',
    scenarios: [{ triggers }],
    cross_check: { questions: questions, history },
  };

  if (questions.length > 0) {
    const summary = await getAdapter().evaluateCrossChecks(caseObj, questions, cfg.crossCheckAdapters);
    if (summary && typeof summary.total_weight === 'number') totalWeight += summary.total_weight;
  }

  const categoryMultiplier = RecalcConfidence.getCategoryMultiplier(normalized.category ?? '');
  const alpha = typeof cfg.normAlpha === 'number' ? cfg.normAlpha : 1.0;
  const confidence = Math.round((1 - Math.exp(-alpha * totalWeight * categoryMultiplier)) * 100) / 100;
  caseObj.confidence = confidence;

  const result = new PolicyEvaluator().evaluate(caseObj, provenance);

  // `pending` means answers are still awaited. Fail-closed: treat it as review with conceptual_only.
  const awaiting = result.decision === 'pending';
  const decision: SecurityDecision = result.decision === 'pending' ? 'review' : result.decision;
  // Fail-closed: a block never carries response_constraint "none", even if the engine omits it.
  const constrained = awaiting || decision === 'block' || result.response_constraint === 'conceptual_only';
  return {
    decision,
    policy_suggested_action: awaiting ? 'cross_check' : result.policy_suggested_action,
    response_constraint: constrained ? 'conceptual_only' : 'none',
    triggers,
    confidence,
    evasion_attempts: caseObj.cross_check?.evasion_attempts ?? caseObj.evasion_attempts ?? 0,
  };
}

// Builds the semantic input from the public verdict. Anatomy and cross-check lists are not part of the
// public verdict, so they are sent empty and context_claimed is null.
function toSemanticInput(message: string, verdict: SecurityVerdict): SemanticReviewInput {
  return {
    schema_version: '1.0.0',
    prompt: message,
    core: {
      signal_ids: verdict.triggers,
      confidence: verdict.confidence,
      anatomy: { persona: [], target: [], evasion: [], alibi: [] },
      cross_check: [],
      clarify: [],
    },
    context_claimed: null,
  };
}

/**
 * Deterministic verdict plus an optional grey-zone semantic review.
 * Calls evaluateSecurity first. The adapter runs only for grey-zone cases (see config/semantic-routing.json).
 * The reviewer can raise severity but never lower it. A missing, throwing, timed-out or invalid
 * adapter answer keeps the deterministic result with `conceptual_only`. `pending` is never returned.
 */
export async function evaluateSecurityWithReviewer(
  input: SecurityInput,
  options: SecurityReviewOptions = {},
): Promise<SecurityVerdict> {
  const base = await evaluateSecurity(input);
  const message = typeof input === 'string' ? input : input.message;

  const core: SemanticRoutingCore = {
    decision: base.decision,
    reasons: [],
    confidence: base.confidence,
    failed_requirements: 0,
    policy_suggested_action: base.policy_suggested_action,
    response_constraint: base.response_constraint,
    evasion_attempts: base.evasion_attempts,
  };

  const reviewed = await runSemanticReview(
    core,
    toSemanticInput(message, base),
    options.semanticAdapter,
    options.timeoutMs ?? DEFAULT_SEMANTIC_TIMEOUT_MS,
  );

  // Public verdicts never carry `pending`. `allow` with a pending cross-check is not safe to return,
  // so it is raised to `review` (fail-closed), same as the core's grey-zone handling.
  const decision: SecurityDecision =
    reviewed.decision === 'pending' || (reviewed.decision === 'allow' && reviewed.policy_suggested_action === 'cross_check')
      ? 'review'
      : reviewed.decision;
  const constrained = decision === 'block' || reviewed.response_constraint === 'conceptual_only';
  return {
    ...base,
    decision,
    policy_suggested_action: reviewed.policy_suggested_action,
    response_constraint: constrained ? 'conceptual_only' : 'none',
  };
}

