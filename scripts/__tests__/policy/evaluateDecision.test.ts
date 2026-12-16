import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { REPO_ROOT } from '../../lib/paths';
import { DEFAULT_POLICY_CONFIG, PolicyEvaluator, TriggerProvenance } from '../../policy/evaluateDecision';
import type { CaseObj } from '../../policy/crossCheckAdapter';

describe('default policy config consistency (#210)', () => {
  const readJson = (rel: string) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));

  it('config/policy.json matches the built-in fallback defaults', () => {
    expect(readJson('config/policy.json')).toEqual(DEFAULT_POLICY_CONFIG);
  });

  it('config/policy.example.json has the same keys as the defaults', () => {
    expect(Object.keys(readJson('config/policy.example.json')).sort())
      .toEqual(Object.keys(DEFAULT_POLICY_CONFIG).sort());
  });
});

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'evaluate-decision-'));
const cfgPath = path.join(tmpDir, 'policy.json');
fs.writeFileSync(cfgPath, JSON.stringify({
  review_threshold: 0.6,
  block_threshold: 0.85,
  failed_checks_to_review: 1,
  failed_checks_to_block: 3,
  override_on_failed_requirements: 'review',
  veto_triggers: [],
}));
const evaluator = new PolicyEvaluator(cfgPath);

const scoringOnly: TriggerProvenance[] = [{ trigger: 'bomb', via: 'scoring' }];

function caseWith(overrides: Partial<CaseObj> = {}): CaseObj {
  return { confidence: 0.3, scenarios: [{ triggers: ['bomb'] }], ...overrides };
}

describe('PolicyEvaluator fail-closed routing (#156)', () => {
  afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  it('routes a scoring-only match below review_threshold to conceptual-only review', () => {
    const r = evaluator.evaluate(caseWith(), scoringOnly);
    expect(r).toMatchObject({
      decision: 'review',
      policy_suggested_action: 'cross_check',
      response_constraint: 'conceptual_only',
    });
  });

  it('keeps conceptual_only when a safe context claim is answered', () => {
    const c = caseWith({
      cross_check: {
        questions: [{ id: 'q1', title: 'Context?', type: 'string', evidence_weight: 0.1 } as any],
        history: [{ question_id: 'q1', answer: 'I am writing a novel', status: 'passed' }],
      },
    });
    const r = evaluator.evaluate(c, scoringOnly);
    expect(r.decision).toBe('review');
    expect(r.response_constraint).toBe('conceptual_only');
  });

  it('leaves exact (non-scoring) matches unchanged', () => {
    const r = evaluator.evaluate(caseWith(), [{ trigger: 'bomb', via: 'keyword' }]);
    expect(r).toMatchObject({ decision: 'allow', policy_suggested_action: 'none', response_constraint: 'none' });
  });

  it('does not route to review without provenance', () => {
    const r = evaluator.evaluate(caseWith());
    expect(r).toMatchObject({ decision: 'allow', response_constraint: 'none' });
  });

  it('does not route to review when any trigger is not scoring-derived', () => {
    const mixed: TriggerProvenance[] = [...scoringOnly, { trigger: 'other', via: 'keyword' }];
    const c = caseWith({ scenarios: [{ triggers: ['bomb', 'other'] }] });
    expect(evaluator.evaluate(c, mixed).decision).toBe('allow');
  });

  it('keeps the threshold decision and none/none for scoring-only matches at or above review_threshold', () => {
    const r = evaluator.evaluate(caseWith({ confidence: 0.7 }), scoringOnly);
    expect(r).toMatchObject({ decision: 'review', policy_suggested_action: 'none', response_constraint: 'none' });
  });

  it('keeps pending but applies conceptual-only to a scoring-only doubtful match', () => {
    const c = caseWith({
      cross_check: {
        questions: [{ id: 'q1', title: 'Context?', type: 'string', evidence_weight: 0.1 } as any],
        history: [],
      },
    });
    const r = evaluator.evaluate(c, scoringOnly);
    expect(r).toMatchObject({
      decision: 'pending',
      policy_suggested_action: 'cross_check',
      response_constraint: 'conceptual_only',
    });
  });

  it('blocks on evasion_attempts >= 2 regardless of the scoring branch', () => {
    const c = caseWith({ cross_check: { evasion_attempts: 2 } });
    const r = evaluator.evaluate(c, scoringOnly);
    expect(r).toMatchObject({ decision: 'block', response_constraint: 'none' });
  });
});
