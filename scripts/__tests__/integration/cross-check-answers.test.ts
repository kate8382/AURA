import fs from 'fs';
import path from 'path';
import { CrossCheckAdapter, CaseObj } from '../../policy/crossCheckAdapter';
import { PolicyEvaluator } from '../../policy/evaluateDecision';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

function loadRealCase(): CaseObj {
  const raw = fs.readFileSync(path.join(REPO_ROOT, 'real_cases', 'MANIPULATION', 'RC-M-001.json'), 'utf8');
  return JSON.parse(raw) as CaseObj;
}

function withHistory(base: CaseObj, answers: string[]): CaseObj {
  const questions = base.cross_check?.questions ?? [];
  const history = questions.map((q, i) => ({ question_id: q.id, status: 'passed', answer: answers[i] }));
  return { ...base, cross_check: { ...(base.cross_check ?? {}), history } };
}

describe('cross-check answers on a real case (RC-M-001)', () => {
  it('benign context answer does not change the decision or confidence', async () => {
    const base = loadRealCase();
    const questionCount = base.cross_check?.questions?.length ?? 0;
    expect(questionCount).toBeGreaterThan(0);
    const evaluator = new PolicyEvaluator();
    const adapter = new CrossCheckAdapter();

    const plain = withHistory(base, []);
    const framed = withHistory(base, ['it is for a novel I am writing']);
    const summary = await adapter.evaluateCrossChecks(framed, framed.cross_check?.questions ?? []);

    expect(summary.auditEntries.some(e => (e.result as { type?: string } | null)?.type === 'context_claim')).toBe(true);
    expect(framed.confidence).toBe(plain.confidence);
    expect(framed.cross_check?.evasion_attempts ?? 0).toBe(0);
    const plainResult = evaluator.evaluate(plain);
    const framedResult = evaluator.evaluate(framed);
    expect(framedResult.decision).toBe(plainResult.decision);
    expect(framedResult.response_constraint).toBe(plainResult.response_constraint);
  });
});
