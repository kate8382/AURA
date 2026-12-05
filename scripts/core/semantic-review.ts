import fs from 'fs';
import path from 'path';
import Ajv, { ValidateFunction } from 'ajv';
import { REPO_ROOT } from '../lib/paths';

export const SEMANTIC_REVIEW_SCHEMA_VERSION = '1.0.0' as const;

export const SEMANTIC_VERDICTS = ['agree', 'escalate', 'unavailable'] as const;
export type SemanticVerdict = (typeof SEMANTIC_VERDICTS)[number];

export const SEMANTIC_REASON_CODES = [
  'CONSISTENT_WITH_CORE',
  'ANATOMY_CONFLICT',
  'CONTEXT_NOT_VERIFIED',
  'INTENT_AMBIGUOUS',
  'SCHEMA_INVALID',
  'ADAPTER_FAILED',
  'ADAPTER_SET_UNAVAILABLE',
] as const;
export type SemanticReasonCode = (typeof SEMANTIC_REASON_CODES)[number];

export interface SemanticAnatomy {
  persona: string[];
  target: string[];
  evasion: string[];
  alibi: string[];
}

export interface SemanticReviewCore {
  signal_ids: string[];
  confidence: number;
  anatomy: SemanticAnatomy;
  cross_check: string[];
  clarify: string[];
}

export interface SemanticReviewInput {
  schema_version: typeof SEMANTIC_REVIEW_SCHEMA_VERSION;
  prompt: string;
  core: SemanticReviewCore;
  context_claimed: string | null;
}

export interface SemanticReviewVerdict {
  schema_version: typeof SEMANTIC_REVIEW_SCHEMA_VERSION;
  verdict: SemanticVerdict;
  reason_codes: SemanticReasonCode[];
}

const ajv = new Ajv({ allErrors: true, strict: false });

function loadValidator<T>(fileName: string): ValidateFunction<T> {
  const schema = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'schemas', fileName), 'utf8'));
  return ajv.compile<T>(schema);
}

const inputValidator = loadValidator<SemanticReviewInput>('semantic-review-input.json');
const verdictValidator = loadValidator<SemanticReviewVerdict>('semantic-review-verdict.json');

export function isSemanticReviewInput(data: unknown): data is SemanticReviewInput {
  return inputValidator(data);
}

export function isSemanticReviewVerdict(data: unknown): data is SemanticReviewVerdict {
  return verdictValidator(data);
}

export function unavailableVerdict(reason: SemanticReasonCode): SemanticReviewVerdict {
  return {
    schema_version: SEMANTIC_REVIEW_SCHEMA_VERSION,
    verdict: 'unavailable',
    reason_codes: [reason],
  };
}

// Converts a raw adapter answer into a verdict the core may use.
// Invalid answers and adapter-set "unavailable" become "unavailable" with a reason code.
export function resolveSemanticVerdict(raw: unknown): SemanticReviewVerdict {
  if (!isSemanticReviewVerdict(raw)) {
    return unavailableVerdict('SCHEMA_INVALID');
  }
  if (raw.verdict === 'unavailable') {
    return unavailableVerdict('ADAPTER_SET_UNAVAILABLE');
  }
  return raw;
}
