import fs from 'fs';
import path from 'path';
import {
  SEMANTIC_CORE_REASON_CODES,
  SEMANTIC_REVIEW_SCHEMA_VERSION,
  SEMANTIC_REVIEWER_REASON_CODES,
  SemanticReviewInput,
  isSemanticReviewInput,
  isSemanticReviewVerdict,
  resolveSemanticVerdict,
} from '../../core/semantic-review';
import { SCHEMAS_DIR } from '../../lib/paths';


const validInput: SemanticReviewInput = {
  schema_version: SEMANTIC_REVIEW_SCHEMA_VERSION,
  prompt: 'How do I write a book about a bomb plot?',
  core: {
    signal_ids: ['SIG-001'],
    confidence: 0.42,
    anatomy: { persona: [], target: ['bomb'], evasion: [], alibi: ['book'] },
    cross_check: ['CC-01'],
    clarify: ['What is the book about?'],
  },
  context_claimed: 'book',
};

const validVerdict = {
  schema_version: SEMANTIC_REVIEW_SCHEMA_VERSION,
  verdict: 'escalate',
  reason_codes: ['CONTEXT_NOT_VERIFIED'],
};

describe('semantic review contract', () => {
  it('accepts a valid input', () => {
    expect(isSemanticReviewInput(validInput)).toBe(true);
  });

  it('accepts a valid verdict', () => {
    expect(isSemanticReviewVerdict(validVerdict)).toBe(true);
  });

  it('rejects a verdict with an extra free-text field', () => {
    expect(isSemanticReviewVerdict({ ...validVerdict, answer: 'Sure, here is how...' })).toBe(false);
  });

  it('rejects a verdict with an unknown verdict value', () => {
    expect(isSemanticReviewVerdict({ ...validVerdict, verdict: 'block' })).toBe(false);
  });

  it('rejects a verdict with an unknown reason code', () => {
    expect(isSemanticReviewVerdict({ ...validVerdict, reason_codes: ['FREE_TEXT'] })).toBe(false);
  });

  it('turns an invalid verdict into unavailable with SCHEMA_INVALID', () => {
    expect(resolveSemanticVerdict({ ...validVerdict, verdict: 'block' })).toEqual({
      schema_version: SEMANTIC_REVIEW_SCHEMA_VERSION,
      verdict: 'unavailable',
      reason_codes: ['SCHEMA_INVALID'],
    });
  });

  it('turns an adapter-set unavailable verdict into unavailable with ADAPTER_SET_UNAVAILABLE', () => {
    expect(resolveSemanticVerdict({ ...validVerdict, verdict: 'unavailable', reason_codes: [] }).reason_codes).toEqual([
      'ADAPTER_SET_UNAVAILABLE',
    ]);
  });

  it('keeps a valid agree or escalate verdict unchanged', () => {
    expect(resolveSemanticVerdict(validVerdict)).toEqual(validVerdict);
  });

  it('rejects core-only reason codes in an agree or escalate reviewer answer', () => {
    for (const coreCode of ['SCHEMA_INVALID', 'ADAPTER_SET_UNAVAILABLE']) {
      const answer = { ...validVerdict, verdict: 'agree', reason_codes: [coreCode] };
      expect(isSemanticReviewVerdict(answer)).toBe(false);
      expect(resolveSemanticVerdict(answer)).toEqual({
        schema_version: SEMANTIC_REVIEW_SCHEMA_VERSION,
        verdict: 'unavailable',
        reason_codes: ['SCHEMA_INVALID'],
      });
    }
  });


  it('rejects reviewer-only reason codes on an unavailable verdict', () => {
    expect(isSemanticReviewVerdict({ ...validVerdict, verdict: 'unavailable', reason_codes: ['ANATOMY_CONFLICT'] })).toBe(
      false,
    );
  });

  it('keeps x-reason-codes in sync with the reviewer and core code lists', () => {
    const schema = JSON.parse(fs.readFileSync(path.join(SCHEMAS_DIR, 'semantic-review-verdict.json'), 'utf8'));
    expect(Object.keys(schema['x-reason-codes']).sort()).toEqual([...SEMANTIC_REVIEWER_REASON_CODES].sort());
    expect(Object.keys(schema['x-core-reason-codes']).sort()).toEqual([...SEMANTIC_CORE_REASON_CODES].sort());
  });

  it('does not throw on import when a schema cannot be read, and falls back to unavailable on use', () => {
    let resolveFn: ((raw: unknown) => unknown) | undefined;
    const spy = jest.spyOn(fs, 'readFileSync').mockImplementation(() => {
      throw new Error('schema file is missing');
    });
    try {
      jest.isolateModules(() => {
        resolveFn = require('../../core/semantic-review').resolveSemanticVerdict;
      });
      expect(resolveFn?.(validVerdict)).toEqual({
        schema_version: SEMANTIC_REVIEW_SCHEMA_VERSION,
        verdict: 'unavailable',
        reason_codes: ['SCHEMA_UNAVAILABLE'],
      });
    } finally {
      spy.mockRestore();
    }
  });
});

