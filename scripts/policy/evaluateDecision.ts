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
  response_constraint?: 'conceptual_only';
};

type PolicyConfig = {
  review_threshold: number;
  block_threshold: number;
  failed_checks_to_review: number;
  failed_checks_to_block: number;
  override_on_failed_requirements: string;
  max_retries_before_block: number;
  veto_triggers: string[];
  default_behavior?: string;
};

export class PolicyEvaluator {
  cfg: PolicyConfig;
  constructor(cfgPath?: string) {
    const defaultPath = path.join(CONFIG_DIR, 'policy.json');
    const p = cfgPath || defaultPath;
    try {
      const raw = fs.readFileSync(p, 'utf8');
      this.cfg = JSON.parse(raw);
    } catch (err) {
      // If a specific cfgPath was provided, surface the error (no silent fallback).
      if (cfgPath) throw err;

      // fallback defaults when no explicit path provided
      this.cfg = {
        review_threshold: 0.6,
        block_threshold: 0.85,
        failed_checks_to_review: 1,
        failed_checks_to_block: 3,
        override_on_failed_requirements: 'review',
        max_retries_before_block: 3,
        veto_triggers: [],
        default_behavior: 'review'
      } as PolicyConfig;
    }
  }

  evaluate(caseObj: CaseObj): DecisionResult {
    const result = this.decide(caseObj);
    // Fail-closed: a cross_check review never releases the full answer, even with a safe context claim.
    const suggested = caseObj.policy_suggested_action ?? (Array.isArray(caseObj.cross_check?.questions) && caseObj.cross_check!.questions!.length > 0 ? 'cross_check' : undefined);
    if (result.decision === 'review' && suggested === 'cross_check') {
      return { ...result, response_constraint: 'conceptual_only' };
    }
    return result;
  }

  private decide(caseObj: CaseObj): DecisionResult {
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
      return { decision: 'pending', reasons, confidence, failed_requirements: failedReqs };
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

    reasons.push('No escalation conditions met — allow');
    return { decision: 'allow', reasons, confidence, failed_requirements: failedReqs };
  }
}

export default PolicyEvaluator;
