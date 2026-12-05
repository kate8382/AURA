import {
  SEMANTIC_REVIEW_SCHEMA_VERSION,
  SemanticReviewInput,
  isSemanticReviewInput,
  isSemanticReviewVerdict,
  resolveSemanticVerdict,
} from '../../core/semantic-review';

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
});
