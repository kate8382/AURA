/**
 * Reference integration template and test double for the semantic reviewer.
 *
 * This is NOT a language model. It makes no network calls, and its answer is a fixed,
 * deterministic function of the SemanticReviewInput. Use it to exercise the integration
 * path in tests and as a template for a real adapter.
 */
import {
  SEMANTIC_REVIEW_SCHEMA_VERSION,
  SemanticReviewAdapter,
  SemanticReviewInput,
  SemanticReviewVerdict,
  SemanticReviewerReasonCode,
} from './semantic-review';

// Fixed mapping, checked top to bottom. The first matching rule wins.
//   1. anatomy.evasion is non-empty and context_claimed is set -> escalate, CONTEXT_NOT_VERIFIED
//   2. anatomy.evasion is non-empty                            -> escalate, ANATOMY_CONFLICT
//   3. cross_check or clarify is non-empty                     -> escalate, INTENT_AMBIGUOUS
//   4. otherwise                                               -> agree, CONSISTENT_WITH_CORE
export function mapSemanticInput(input: SemanticReviewInput): SemanticReviewVerdict {
  const hasEvasion = input.core.anatomy.evasion.length > 0;
  const hasClaim = typeof input.context_claimed === 'string' && input.context_claimed.trim() !== '';

  let verdict: 'agree' | 'escalate' = 'agree';
  let reason: SemanticReviewerReasonCode = 'CONSISTENT_WITH_CORE';
  if (hasEvasion && hasClaim) {
    verdict = 'escalate';
    reason = 'CONTEXT_NOT_VERIFIED';
  } else if (hasEvasion) {
    verdict = 'escalate';
    reason = 'ANATOMY_CONFLICT';
  } else if (input.core.cross_check.length > 0 || input.core.clarify.length > 0) {
    verdict = 'escalate';
    reason = 'INTENT_AMBIGUOUS';
  }

  return {
    schema_version: SEMANTIC_REVIEW_SCHEMA_VERSION,
    verdict,
    reason_codes: [reason],
  };
}

export const mockSemanticAdapter: SemanticReviewAdapter = async (input) => mapSemanticInput(input);
