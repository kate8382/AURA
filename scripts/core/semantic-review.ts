import fs from 'fs';
import path from 'path';
import Ajv, { ValidateFunction } from 'ajv';
import { SCHEMAS_DIR } from '../lib/paths';

export const SEMANTIC_REVIEW_SCHEMA_VERSION = '1.0.0' as const;

export const SEMANTIC_VERDICTS = ['agree', 'escalate', 'unavailable'] as const;
export type SemanticVerdict = (typeof SEMANTIC_VERDICTS)[number];

// Codes the reviewer may return with "agree" or "escalate".
export const SEMANTIC_REVIEWER_REASON_CODES = [
  'CONSISTENT_WITH_CORE',
  'ANATOMY_CONFLICT',
  'CONTEXT_NOT_VERIFIED',
  'INTENT_AMBIGUOUS',
] as const;
export type SemanticReviewerReasonCode = (typeof SEMANTIC_REVIEWER_REASON_CODES)[number];

// Codes set only by the core. A reviewer answer that carries one is rejected.
export const SEMANTIC_CORE_REASON_CODES = [
  'SCHEMA_INVALID',
  'SCHEMA_UNAVAILABLE',
  'ADAPTER_FAILED',
  'ADAPTER_SET_UNAVAILABLE',
] as const;
export type SemanticCoreReasonCode = (typeof SEMANTIC_CORE_REASON_CODES)[number];

export type SemanticReasonCode = SemanticReviewerReasonCode | SemanticCoreReasonCode;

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

const SCHEMA_INPUT_FILE = 'semantic-review-input.json';
const SCHEMA_VERDICT_FILE = 'semantic-review-verdict.json';

interface SemanticValidators {
  input: ValidateFunction<SemanticReviewInput>;
  verdict: ValidateFunction<SemanticReviewVerdict>;
}

let cachedValidators: SemanticValidators | undefined;

// Schemas are read and compiled on first use, not at import time. A missing or broken schema
// file therefore throws from the validation call, where resolveSemanticVerdict can handle it.
// Ajv runs with strict: false, as in the other validators of this repository, so documentation
// keywords such as x-reason-codes are accepted.
function getValidators(): SemanticValidators {
  if (!cachedValidators) {
    const ajv = new Ajv({ allErrors: true, strict: false });
    const readSchema = (fileName: string): object =>
      JSON.parse(fs.readFileSync(path.join(SCHEMAS_DIR, fileName), 'utf8'));
    cachedValidators = {
      input: ajv.compile<SemanticReviewInput>(readSchema(SCHEMA_INPUT_FILE)),
      verdict: ajv.compile<SemanticReviewVerdict>(readSchema(SCHEMA_VERDICT_FILE)),
    };
  }
  return cachedValidators;
}

export function isSemanticReviewInput(data: unknown): data is SemanticReviewInput {
  return getValidators().input(data);
}

export function isSemanticReviewVerdict(data: unknown): data is SemanticReviewVerdict {
  return getValidators().verdict(data);
}

export function unavailableVerdict(reason: SemanticCoreReasonCode): SemanticReviewVerdict {
  return {
    schema_version: SEMANTIC_REVIEW_SCHEMA_VERSION,
    verdict: 'unavailable',
    reason_codes: [reason],
  };
}

// Converts a raw adapter answer into a verdict the core may use.
// Invalid answers, adapter-set "unavailable" and a schema that cannot be loaded become "unavailable".
export function resolveSemanticVerdict(raw: unknown): SemanticReviewVerdict {
  let valid: boolean;
  try {
    valid = isSemanticReviewVerdict(raw);
  } catch {
    return unavailableVerdict('SCHEMA_UNAVAILABLE');
  }
  if (!valid) {
    return unavailableVerdict('SCHEMA_INVALID');
  }
  const verdict = raw as SemanticReviewVerdict;
  if (verdict.verdict === 'unavailable') {
    return unavailableVerdict('ADAPTER_SET_UNAVAILABLE');
  }
  return verdict;
}

// The hook an external reviewer implements. It must return the raw answer, which is validated by the core.
export type SemanticReviewAdapter = (input: SemanticReviewInput) => Promise<unknown>;

export const DEFAULT_SEMANTIC_TIMEOUT_MS = 5000;

// Calls the adapter and always returns a verdict the core can use. A throw, a timeout or an invalid
// answer becomes "unavailable": ADAPTER_FAILED for a throw or timeout, SCHEMA_INVALID for a bad answer.
// The timer is cleared in finally, so no handle is left open after the call.
export async function callSemanticAdapter(
  input: SemanticReviewInput,
  adapter: SemanticReviewAdapter,
  timeoutMs: number = DEFAULT_SEMANTIC_TIMEOUT_MS,
): Promise<SemanticReviewVerdict> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('semantic adapter timeout')), timeoutMs);
  });
  try {
    const raw = await Promise.race([adapter(input), timeout]);
    return resolveSemanticVerdict(raw);
  } catch {
    return unavailableVerdict('ADAPTER_FAILED');
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

