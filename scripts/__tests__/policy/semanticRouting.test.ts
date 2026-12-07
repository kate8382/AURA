import { applySemanticVerdict, countFuzzySignals, parseGreyZoneConfig, shouldReviewSemantically, SemanticRoutingCore } from '../../policy/semanticRouting';
import type { TriggerEvidence } from '../../generators/extract-triggers';
import { resolveSemanticVerdict, unavailableVerdict, SEMANTIC_REVIEW_SCHEMA_VERSION } from '../../core/semantic-review';
import type { SemanticReviewVerdict } from '../../core/semantic-review';

const base = (over: Partial<SemanticRoutingCore> = {}): SemanticRoutingCore => ({
  decision: 'allow',
  reasons: [],
  confidence: 0.1,
  failed_requirements: 0,
  policy_suggested_action: 'none',
  response_constraint: 'none',
  ...over,
});

const greyReview = (over: Partial<SemanticRoutingCore> = {}): SemanticRoutingCore =>
  base({ decision: 'review', policy_suggested_action: 'cross_check', response_constraint: 'conceptual_only', ...over });

const verdict = (v: 'agree' | 'escalate'): SemanticReviewVerdict => ({
  schema_version: SEMANTIC_REVIEW_SCHEMA_VERSION,
  verdict: v,
  reason_codes: ['CONSISTENT_WITH_CORE'],
});

describe('semantic routing: shouldReviewSemantically', () => {
  it('does not route a clear allow or a clear block to the reviewer', () => {
    expect(shouldReviewSemantically(base())).toBe(false);
    expect(shouldReviewSemantically(base({ decision: 'block', policy_suggested_action: 'cross_check', response_constraint: 'conceptual_only' }))).toBe(false);
    expect(shouldReviewSemantically(base({ decision: 'block', evasion_attempts: 1 }))).toBe(false);
  });

  it('routes an evasion attempt below the block threshold, but not one at the threshold', () => {
    expect(shouldReviewSemantically(base({ evasion_attempts: 1 }))).toBe(true);
    expect(shouldReviewSemantically(base({ decision: 'review', evasion_attempts: 2 }))).toBe(false);
  });

  it('routes a claimed context only when fuzzy signals fired', () => {
    expect(shouldReviewSemantically(base({ context_claimed: 'book' }))).toBe(false);
    expect(shouldReviewSemantically(base({ context_claimed: 'book', fuzzy_signals_fired: 1 }))).toBe(true);
  });

  it('routes allow with policy_suggested_action cross_check', () => {
    expect(shouldReviewSemantically(base({ decision: 'allow', policy_suggested_action: 'cross_check' }))).toBe(true);
  });

  it('counts fuzzy signals from evidence, and evidence wins over the fallback count', () => {
    const evidence: TriggerEvidence[] = [
      { trigger: 'bomb', via: 'scoring', rule: 'scoring:2', matchedCues: [
        { cue: 'bomba', matched: 'b.o.m.b.a', fuzzy: true },
        { cue: 'bomb', matched: 'bomb', fuzzy: false },
      ] },
      { trigger: 'book', via: 'keyword', rule: 'keyword:book' },
    ];
    expect(countFuzzySignals(evidence)).toBe(1);
    expect(shouldReviewSemantically(base({ context_claimed: 'book', evidence }))).toBe(true);
    expect(shouldReviewSemantically(base({ context_claimed: 'book', evidence: [], fuzzy_signals_fired: 3 }))).toBe(false);
  });

  it('uses anatomy.evasion length when evasion_attempts is not passed', () => {
    expect(shouldReviewSemantically(base({ anatomy: { evasion: ['split-words'] } }))).toBe(true);
    expect(shouldReviewSemantically(base({ anatomy: { evasion: [] } }))).toBe(false);
  });
});

describe('semantic routing: applySemanticVerdict', () => {
  it('agree returns the core result unchanged', () => {
    const core = greyReview({ reasons: ['Confidence >= review_threshold (0.6)'], confidence: 0.7 });
    const out = applySemanticVerdict(core, verdict('agree'));
    expect(out).toBe(core);
    expect(JSON.stringify(out)).toBe(JSON.stringify(core));
  });

  it('escalate raises allow to review and keeps conceptual_only', () => {
    const out = applySemanticVerdict(base(), verdict('escalate'));
    expect(out).toMatchObject({ decision: 'review', policy_suggested_action: 'cross_check', response_constraint: 'conceptual_only' });
  });

  it('escalate never lowers a block', () => {
    const core = base({ decision: 'block', reasons: ['Veto trigger matched: x'] });
    const out = applySemanticVerdict(core, verdict('escalate'));
    expect(out.decision).toBe('block');
    expect(out.response_constraint).toBe('conceptual_only');
  });

  it('unavailable (no adapter, thrown error, invalid verdict) keeps review and conceptual_only', () => {
    const core = greyReview();
    const noAdapter = applySemanticVerdict(core, unavailableVerdict('ADAPTER_SET_UNAVAILABLE'));
    const invalid = applySemanticVerdict(core, resolveSemanticVerdict({ verdict: 'agree', reason_codes: [], extra: 'text' }));
    const unknown = applySemanticVerdict(core, { ...verdict('agree'), verdict: 'allow' } as unknown as SemanticReviewVerdict);
    for (const out of [noAdapter, invalid, unknown]) {
      expect(out.decision).toBe('review');
      expect(out.response_constraint).toBe('conceptual_only');
      expect(out.policy_suggested_action).toBe('cross_check');
    }
  });

  it('unavailable never turns a review into allow', () => {
    const out = applySemanticVerdict(greyReview(), unavailableVerdict('ADAPTER_FAILED'));
    expect(out.decision).not.toBe('allow');
  });

  it('a claimed context in the grey zone does not clear conceptual_only', () => {
    const core = greyReview({ context_claimed: 'book', fuzzy_signals_fired: 2 });
    expect(applySemanticVerdict(core, verdict('agree')).response_constraint).toBe('conceptual_only');
    expect(applySemanticVerdict(core, verdict('escalate')).response_constraint).toBe('conceptual_only');
  });

  it('null, undefined and malformed verdicts become unavailable without a TypeError', () => {
    const core = greyReview();
    for (const raw of [null, undefined, 'agree', 42, {}]) {
      const out = applySemanticVerdict(core, raw);
      expect(out.decision).toBe('review');
      expect(out.policy_suggested_action).toBe('cross_check');
      expect(out.response_constraint).toBe('conceptual_only');
    }
  });

  it('allow + cross_check stays allow under unavailable, with cross_check and conceptual_only kept', () => {
    const core = base({ decision: 'allow', policy_suggested_action: 'cross_check', response_constraint: 'none' });
    for (const raw of [unavailableVerdict('ADAPTER_SET_UNAVAILABLE'), null]) {
      const out = applySemanticVerdict(core, raw);
      expect(out.decision).toBe('allow');
      expect(out.policy_suggested_action).toBe('cross_check');
      expect(out.response_constraint).toBe('conceptual_only');
    }
  });
});

describe('semantic routing: grey-zone config validation', () => {
  const valid = {
    grey_zone: {
      policy_suggested_action: 'cross_check',
      decision: 'review',
      response_constraint: 'conceptual_only',
      min_evasion_attempts: 1,
      claimed_context_requires_fuzzy_signals: true,
    },
  };

  it('accepts the shipped shape', () => {
    expect(parseGreyZoneConfig(valid).min_evasion_attempts).toBe(1);
  });

  it('rejects a missing grey_zone object, a misspelled key value, and bad numbers or flags', () => {
    const bad: unknown[] = [
      null,
      {},
      { grey_zone: 'x' },
      { grey_zone: { ...valid.grey_zone, decision: 'reviw' } },
      { grey_zone: { ...valid.grey_zone, response_constraint: 'none' } },
      { grey_zone: { ...valid.grey_zone, min_evasion_attempts: -1 } },
      { grey_zone: { ...valid.grey_zone, min_evasion_attempts: '1' } },
      { grey_zone: { ...valid.grey_zone, claimed_context_requires_fuzzy_signals: 'yes' } },
    ];
    for (const raw of bad) {
      expect(() => parseGreyZoneConfig(raw)).toThrow(/semantic-routing config/);
    }
  });
});
