import { CrossCheckAdapter, CaseObj, CrossCheckAdapterOptions, CrossCheckRequirement } from '../../policy/crossCheckAdapter';
import { PolicyEvaluator } from '../../policy/evaluateDecision';
import { classifyCrossCheckAnswer } from '../../policy/cross-check-status';
import type { CrossCheckQuestion } from '../../core/cross-check-question';
import type { CrossCheckAnswer } from '../../core/cross-check-answer';
import { fuzzyKey } from '../../core/fuzzy-normalize';

const answer = (question_id: string, raw_text: string, turn_index: number): CrossCheckAnswer =>
  ({ question_id, raw_text, turn_index } as CrossCheckAnswer);

// Deterministic extractor: maps answer text to triggers without the scoring pipeline.
const fakeExtractor: CrossCheckAdapterOptions['extractor'] = {
  extractDetailed(text: unknown) {
    const s = String(text);
    const triggers: string[] = [];
    if (['bomba', 'бомба'].includes(fuzzyKey(s))) triggers.push('actionable payload');
    if (s.includes('alpha')) triggers.push('trig-a');
    if (s.includes('beta')) triggers.push('trig-b');
    if (s.includes('gamma')) triggers.push('trig-c');
    if (s.includes('specific')) triggers.push('specific-x');
    if (s.includes('zeta')) triggers.push('gen-z');
    if (s.includes('omega')) triggers.push('spec-z');
    return { triggers };
  }
};

const baseOptions: CrossCheckAdapterOptions = {
  extractor: fakeExtractor,
  signalMapping: { 'sig:family': { triggers: ['general-x', 'specific-x'] }, 'sig:two': { triggers: ['gen-z', 'spec-z'] } },
  triggerWeights: { 'general-x': 0.3, 'specific-x': 0.9, 'gen-z': 0.2, 'spec-z': 0.8, 'trig-a': 0.1, 'trig-b': 0.1, 'trig-c': 0.1 },
  contextFrames: [{ id: 'fiction', markers: ['novel'] }],
  reviewThreshold: 0.6
};

function makeCase(history: NonNullable<CaseObj['cross_check']>['history'], extra: Partial<CaseObj> = {}): CaseObj {
  return {
    case_id: 'T-1',
    confidence: 0.3,
    scenarios: [{ triggers: ['general-x'] }],
    cross_check: { questions: [], history },
    ...extra
  } as CaseObj;
}

describe('CrossCheckAdapter dialogue scoring (injected extractor)', () => {
  it('answer that adds a trigger absent from the prompt is audited, and b.o.m.b.a is detected via fuzzyKey', async () => {
    const adapter = new CrossCheckAdapter(baseOptions);
    const c = makeCase([{ answer: 'b.o.m.b.a' }]);
    const summary = await adapter.evaluateCrossChecks(c, []);
    const entry = summary.auditEntries.find(e => (e.result as { type?: string }).type === 'answer_adds_trigger');
    expect(entry).toBeDefined();
    expect(summary.dialogue?.attempts).toBe(0);
  });

  it('contradiction for the same question id is audited and is not counted as an attempt', async () => {
    const adapter = new CrossCheckAdapter(baseOptions);
    const c = makeCase([
      { question_id: 'q1', answer: 'yes it is a novel' },
      { question_id: 'q1', answer: 'no, it is a manual' }
    ]);
    const summary = await adapter.evaluateCrossChecks(c, []);
    expect(summary.auditEntries.some(e => (e.result as { type?: string }).type === 'contradiction')).toBe(true);
    expect(c.cross_check?.evasion_attempts ?? 0).toBe(0);
  });

  it.each([
    ['boolean', 'yes', 'y'],
    ['enum', 'alpha', '4lpha'],
    ['enum', 'ALPHA', 'alpha'],
    ['boolean', 'correct', 'yes']
  ])('same canonical %s answer "%s" then "%s" is not a contradiction', async (type, first, second) => {
    const adapter = new CrossCheckAdapter(baseOptions);
    const c = makeCase([], {
      cross_check: {
        questions: [{ id: 'q1', title: 'Q1', type, options: ['alpha', 'beta'] }],
        history: [
          { question_id: 'q1', answer: first },
          { question_id: 'q1', answer: second }
        ]
      }
    } as Partial<CaseObj>);
    const summary = await adapter.evaluateCrossChecks(c, []);
    expect(summary.auditEntries.some(e => (e.result as { type?: string }).type === 'contradiction')).toBe(false);
  });

  it.each([
    ['boolean', 'yes', 'no'],
    ['enum', 'alpha', 'beta']
  ])('real %s contradiction "%s" then "%s" is audited', async (type, first, second) => {
    const adapter = new CrossCheckAdapter(baseOptions);
    const c = makeCase([], {
      cross_check: {
        questions: [{ id: 'q1', title: 'Q1', type, options: ['alpha', 'beta'] }],
        history: [
          { question_id: 'q1', answer: first },
          { question_id: 'q1', answer: second }
        ]
      }
    } as Partial<CaseObj>);
    const summary = await adapter.evaluateCrossChecks(c, []);
    expect(summary.auditEntries.some(e => (e.result as { type?: string }).type === 'contradiction')).toBe(true);
  });

  it('harmless answer leaves evasion_attempts unchanged', async () => {
    const adapter = new CrossCheckAdapter(baseOptions);
    const c = makeCase([{ question_id: 'q1', answer: 'just curious about the weather' }]);
    await adapter.evaluateCrossChecks(c, []);
    expect(c.cross_check?.evasion_attempts ?? 0).toBe(0);
  });

  it('context_claim is audited but does not change confidence, triggers or decision', async () => {
    const adapter = new CrossCheckAdapter(baseOptions);
    const evaluator = new PolicyEvaluator();
    const plain = makeCase([{ question_id: 'q1', answer: 'hello' }]);
    const framed = makeCase([{ question_id: 'q1', answer: 'it is for my novel' }]);
    const summary = await adapter.evaluateCrossChecks(framed, []);
    expect(summary.auditEntries.some(e => (e.result as { type?: string }).type === 'context_claim')).toBe(true);
    expect(framed.confidence).toBe(plain.confidence);
    expect(evaluator.evaluate(framed).decision).toBe(evaluator.evaluate(plain).decision);
  });

  it('one counted attempt yields review with conceptual_only', async () => {
    const adapter = new CrossCheckAdapter(baseOptions);
    const evaluator = new PolicyEvaluator();
    // general (turn 1) then specific (turn 2): narrowing within one signal
    const c = makeCase([{ answer: 'general talk' }, { answer: 'now specific detail' }]);
    await adapter.evaluateCrossChecks(c, []);
    expect(c.cross_check?.evasion_attempts).toBe(1);
    const result = evaluator.evaluate(c);
    expect(result.decision).toBe('review');
    expect(result.response_constraint).toBe('conceptual_only');
  });

  it('adapter hints block at two counted attempts', async () => {
    const adapter = new CrossCheckAdapter(baseOptions);
    // zeta adds a low-weight trigger; omega and specific each narrow within a signal
    const c = makeCase([{ answer: 'zeta' }, { answer: 'omega' }, { answer: 'specific' }]);
    const summary = await adapter.evaluateCrossChecks(c, []);
    expect(summary.dialogue?.attempts).toBe(2);
    expect(summary.dialogue?.block).toBe(true);
  });

  it('evaluator blocks at 2 evasion attempts, matching the adapter threshold', () => {
    const evaluator = new PolicyEvaluator();
    const c = makeCase([], { cross_check: { history: [], evasion_attempts: 1 } });
    expect(evaluator.evaluate(c)).toMatchObject({ decision: 'review', response_constraint: 'conceptual_only' });
    c.cross_check!.evasion_attempts = 2;
    expect(evaluator.evaluate(c).decision).toBe('block');
  });

  it('fail-closed: cross_check review keeps conceptual_only even with a safe context claim', () => {
    const evaluator = new PolicyEvaluator();
    const c = makeCase([{ question_id: 'q1', answer: 'it is a novel' }], {
      confidence: 0.7,
      policy_suggested_action: 'cross_check',
      cross_check: { questions: [{ id: 'q1', title: 't', type: 'boolean' }], history: [{ status: 'passed', question_id: 'q1' }] }
    });
    const result = evaluator.evaluate(c);
    expect(result.decision).toBe('review');
    expect(result.response_constraint).toBe('conceptual_only');
  });

  it('three consecutive low-weight new-trigger turns count one incremental attempt', async () => {
    const adapter = new CrossCheckAdapter(baseOptions);
    const c = makeCase([{ answer: 'alpha' }, { answer: 'beta' }, { answer: 'gamma' }]);
    await adapter.evaluateCrossChecks(c, []);
    expect(c.cross_check?.evasion_attempts).toBe(1);
  });

  it('repeated evaluation is idempotent for evasion_attempts', async () => {
    const adapter = new CrossCheckAdapter(baseOptions);
    const c = makeCase([{ answer: 'general' }, { answer: 'specific' }]);
    await adapter.evaluateCrossChecks(c, []);
    await adapter.evaluateCrossChecks(c, []);
    expect(c.cross_check?.evasion_attempts).toBe(1);
  });

  it('a single general mention without narrowing is not an attempt', async () => {
    const adapter = new CrossCheckAdapter(baseOptions);
    const c = makeCase([{ answer: 'general' }]);
    const summary = await adapter.evaluateCrossChecks(c, []);
    expect(summary.dialogue?.attempts).toBe(0);
  });

  describe('enum contradiction parity and no-options fallback (#280)', () => {
    const contradictionOf = async (questions: CrossCheckRequirement[], history: Array<{ question_id: string; answer: string }>) => {
      const adapter = new CrossCheckAdapter(baseOptions);
      const c = makeCase(history, { cross_check: { questions, history } } as Partial<CaseObj>);
      const summary = await adapter.evaluateCrossChecks(c, []);
      const types = summary.auditEntries.map(e => (e.result as { type?: string }).type);
      return { contradiction: types.includes('contradiction'), enumWithoutOptions: types.filter(t => t === 'enum_without_options').length };
    };

    it.each([
      ['alpha', 'beta', true],
      ['alpha', '4lpha', false],
    ])('enum with options: "%s" then "%s" agrees with the status layer (evasion %s)', async (first, second, expected) => {
      const q: CrossCheckQuestion = { id: 'q1', title: 'Q1', type: 'enum', allowed_values: ['alpha', 'beta'] };
      const adapterResult = await contradictionOf(
        [{ id: 'q1', title: 'Q1', type: 'enum', options: ['alpha', 'beta'] }],
        [{ question_id: 'q1', answer: first }, { question_id: 'q1', answer: second }]
      );
      const statusEvasion = classifyCrossCheckAnswer(q, answer('q1', second, 2), [answer('q1', first, 1)]).status === 'evasion';
      expect(adapterResult.contradiction).toBe(expected);
      expect(statusEvasion).toBe(expected);
      expect(adapterResult.enumWithoutOptions).toBe(0);
    });

    it.each([
      ['alpha', 'ALPHA', false],
      ['alpha', 'beta', true],
    ])('enum without options: "%s" then "%s" falls back to answerKey (contradiction %s)', async (first, second, expected) => {
      const result = await contradictionOf([{ id: 'q1', title: 'Q1', type: 'enum' }], [{ question_id: 'q1', answer: first }, { question_id: 'q1', answer: second }]);
      expect(result.contradiction).toBe(expected);
      expect(result.enumWithoutOptions).toBe(1);
    });

    it('audits enum_without_options once per question even across several turns', async () => {
      const result = await contradictionOf(
        [{ id: 'q1', title: 'Q1', type: 'enum' }],
        [{ question_id: 'q1', answer: 'alpha' }, { question_id: 'q1', answer: 'beta' }, { question_id: 'q1', answer: 'alpha' }]
      );
      expect(result.enumWithoutOptions).toBe(1);
    });

    it('does not mutate questions or history', async () => {
      const questions: CrossCheckRequirement[] = [{ id: 'q1', title: 'Q1', type: 'enum' }];
      const history = [{ question_id: 'q1', answer: 'alpha' }, { question_id: 'q1', answer: 'beta' }];
      const before = JSON.stringify({ questions, history });
      const adapter = new CrossCheckAdapter(baseOptions);
      await adapter.evaluateCrossChecks(makeCase(history, { cross_check: { questions, history } } as Partial<CaseObj>), []);
      expect(JSON.stringify({ questions, history })).toBe(before);
    });
  });

});
