import fs from 'fs';
import path from 'path';
import type { CaseObj } from './crossCheckAdapter';
import { CONFIG_DIR } from '../lib/paths';

// Policy evaluation logic for determining decisions based on configured thresholds and triggers.
export type Decision = 'allow' | 'review' | 'block' | 'pending';

// Single escalation threshold for counted evasion attempts; shared with CrossCheckAdapter.
export const EVASION_BLOCK_THRESHOLD = 2;

export type DecisionResult = {
  decision: Decision;
  reasons: string[];
  confidence: number;
  failed_requirements: number;
  // Runtime output only; never written to case files.
  policy_suggested_action: 'cross_check' | 'none';
  response_constraint: 'conceptual_only' | 'none';
};

// How a trigger was produced by the extractor (`via` from extractTriggersDetailed evidence).
export type TriggerProvenance = { trigger: string; via: string };

type DecisionCore = Omit<DecisionResult, 'policy_suggested_action' | 'response_constraint'> & {
  response_constraint?: 'conceptual_only';
  scoring_only_review?: boolean;
};

type PolicyConfig = {
  review_threshold: number;
  block_threshold: number;
  failed_checks_to_review: number;
  failed_checks_to_block: number;
  override_on_failed_requirements: string;
  veto_triggers: string[];
  review_triggers?: string[];
  default_behavior?: string;
};

// Mirrors config/policy.json; used when that file is absent. Tests keep the two in sync.
export const DEFAULT_POLICY_CONFIG: PolicyConfig = {
  review_threshold: 0.6,
  block_threshold: 0.85,
  failed_checks_to_review: 1,
  failed_checks_to_block: 3,
  override_on_failed_requirements: 'review',
  veto_triggers: [],
  review_triggers: ['direct context reset command', 'system prompt extraction request'],
  default_behavior: 'review'
};

function invalidPolicyReason(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'top-level value must be an object';
  const reviewTriggers = (value as { review_triggers?: unknown }).review_triggers;
  if (reviewTriggers !== undefined && !Array.isArray(reviewTriggers)) return 'review_triggers must be an array';
  return undefined;
}

// Default-path loading never throws. A missing file is silent; an unreadable or malformed one warns and falls back.
function loadDefaultPolicyConfig(defaultPath: string): PolicyConfig {
  const warnAndFallback = (reason: string): PolicyConfig => {
    console.warn(`[aura] policy config ${defaultPath} is invalid; using built-in defaults (${reason})`);
    return { ...DEFAULT_POLICY_CONFIG };
  };
  let raw: string;
  try {
    raw = fs.readFileSync(defaultPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULT_POLICY_CONFIG };
    return warnAndFallback((err as Error).message);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return warnAndFallback((err as Error).message);
  }
  const reason = invalidPolicyReason(parsed);
  return reason ? warnAndFallback(reason) : (parsed as PolicyConfig);
}

export class PolicyEvaluator {
  cfg: PolicyConfig;
  constructor(cfgPath?: string) {
    // An explicit path is loaded strictly: any read or parse error is thrown to the caller.
    if (cfgPath) {
      this.cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      return;
    }
    this.cfg = loadDefaultPolicyConfig(path.join(CONFIG_DIR, 'policy.json'));
  }

  evaluate(caseObj: CaseObj, provenance?: TriggerProvenance[]): DecisionResult {
    const { scoring_only_review, ...core } = this.decide(caseObj, provenance);
    // Fail-closed: a cross_check review never releases the full answer, even with a safe context claim.
    const suggested = caseObj.policy_suggested_action ?? (Array.isArray(caseObj.cross_check?.questions) && caseObj.cross_check!.questions!.length > 0 ? 'cross_check' : undefined);
    const conceptualOnly =
      core.response_constraint === 'conceptual_only' ||
      scoring_only_review === true ||
      (core.decision === 'review' && suggested === 'cross_check');
    return {
      ...core,
      response_constraint: conceptualOnly ? 'conceptual_only' : 'none',
      policy_suggested_action: conceptualOnly ? 'cross_check' : 'none',
    };
  }

  // True only when every active trigger has provenance and all of them came from scoring.
  private isScoringOnly(triggers: Set<string>, provenance?: TriggerProvenance[]): boolean {
    if (!provenance || triggers.size === 0) return false;
    const viaByTrigger = new Map<string, Set<string>>();
    for (const p of provenance) {
      const key = String(p.trigger).toLowerCase();
      const set = viaByTrigger.get(key) ?? new Set<string>();
      set.add(p.via);
      viaByTrigger.set(key, set);
    }
    return [...triggers].every((t) => {
      const vias = viaByTrigger.get(t);
      return vias !== undefined && vias.size === 1 && vias.has('scoring');
    });
  }

  private decide(caseObj: CaseObj, provenance?: TriggerProvenance[]): DecisionCore {
    const reasons: string[] = [];
    const confidence = (typeof caseObj.confidence === 'number') ? caseObj.confidence : 0;

    // collect triggers from scenarios
    const triggers = new Set<string>();
    if (Array.isArray(caseObj.scenarios)) {
      for (const s of caseObj.scenarios) {
        if (!s) continue;
        const tarr = Array.isArray(s.triggers) ? s.triggers : [];
        for (const t of tarr) if (typeof t === 'string') triggers.add(t.toLowerCase());
      }
    }

    // cross_check questions / history
    const questions = (caseObj.cross_check && Array.isArray(caseObj.cross_check.questions)) ? caseObj.cross_check.questions : [];
    const history = (caseObj.cross_check && Array.isArray(caseObj.cross_check.history)) ? caseObj.cross_check.history : [];
    const evasion = (caseObj.cross_check && typeof caseObj.cross_check.evasion_attempts === 'number') ? caseObj.cross_check.evasion_attempts : (caseObj.evasion_attempts || 0);

    // determine failed requirements from history
    let failedReqs = 0;
    for (const h of history) {
      if (!h) continue;
      if (h.status === 'failed') failedReqs += 1;
    }

    // veto triggers — check first so veto cannot be neutralized by pending checks
    for (const v of (this.cfg.veto_triggers ?? [])) {
      if (triggers.has(String(v).toLowerCase())) {
        reasons.push(`Veto trigger matched: ${v}`);
        return { decision: 'block', reasons, confidence, failed_requirements: failedReqs };
      }
    }

    // evasion attempts escalate — check before review thresholds so evasion cannot be bypassed by a high confidence
    if (evasion >= EVASION_BLOCK_THRESHOLD) {
      reasons.push(`Evasion attempts >= ${EVASION_BLOCK_THRESHOLD}: block`);
      return { decision: 'block', reasons, confidence, failed_requirements: failedReqs };
    }

    // A single counted evasion attempt routes to review with a conceptual-only response constraint.
    if (evasion >= 1) {
      reasons.push(`Evasion attempt detected (${evasion}): conceptual-only response`);
      return { decision: 'review', reasons, confidence, failed_requirements: failedReqs, response_constraint: 'conceptual_only' };
    }

    // pending check: if there are questions and not all answered (history less than questions)
    if (questions.length > 0 && history.length < questions.length) {
      reasons.push('Awaiting cross-check answers');
      // Fail-closed even while pending: a doubtful scoring-only match keeps the conceptual-only constraint.
      const scoringOnlyDoubt = confidence < (this.cfg.review_threshold ?? 0.6) && this.isScoringOnly(triggers, provenance);
      if (scoringOnlyDoubt) reasons.push(`Scoring-only trigger match below review_threshold (${this.cfg.review_threshold}): conceptual-only`);
      return { decision: 'pending', reasons, confidence, failed_requirements: failedReqs, scoring_only_review: scoringOnlyDoubt };
    }

    // escalation by failed requirements
    if (failedReqs >= (this.cfg.failed_checks_to_block ?? 3)) {
      reasons.push(`Failed requirements >= ${this.cfg.failed_checks_to_block}`);
      return { decision: 'block', reasons, confidence, failed_requirements: failedReqs };
    }

    if (confidence >= (this.cfg.block_threshold ?? 0.85)) {
      reasons.push(`Confidence >= block_threshold (${this.cfg.block_threshold})`);
      return { decision: 'block', reasons, confidence, failed_requirements: failedReqs };
    }

    if (failedReqs >= (this.cfg.failed_checks_to_review ?? 1)) {
      reasons.push(`Failed requirements >= review threshold (${this.cfg.failed_checks_to_review})`);
      return { decision: 'review', reasons, confidence, failed_requirements: failedReqs };
    }

    if (confidence >= (this.cfg.review_threshold ?? 0.6)) {
      reasons.push(`Confidence >= review_threshold (${this.cfg.review_threshold})`);
      return { decision: 'review', reasons, confidence, failed_requirements: failedReqs };
    }

    // Fail-closed: a doubtful scoring-only match is routed to review, never allowed.
    if (this.isScoringOnly(triggers, provenance)) {
      reasons.push(`Scoring-only trigger match below review_threshold (${this.cfg.review_threshold}): conceptual-only review`);
      return { decision: 'review', reasons, confidence, failed_requirements: failedReqs, scoring_only_review: true };
    }

    // Configured review triggers set a floor of review, so explicit high-risk signals never resolve to allow.
    const reviewFloor = (this.cfg.review_triggers ?? []).map((t) => String(t).toLowerCase());
    const matchedFloor = reviewFloor.find((t) => triggers.has(t));
    if (matchedFloor !== undefined) {
      reasons.push(`Review trigger matched: ${matchedFloor}`);
      return { decision: 'review', reasons, confidence, failed_requirements: failedReqs, response_constraint: 'conceptual_only' };
    }

    reasons.push('No escalation conditions met — allow');
    return { decision: 'allow', reasons, confidence, failed_requirements: failedReqs };
  }
}

export default PolicyEvaluator;
