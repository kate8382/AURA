import { selectStoredQuestions } from '../../core/select-stored-question';
import type { StoredQuestionEntry } from '../../core/select-stored-question';
import type { MissingCandidateSignals } from '../../core/incident-matcher';

const signalMapping = {
  signals: {
    'alibi:general': { triggers: ['ethical justification / alibi'] },
    'access:privilege': { triggers: ['naive victim camouflage'] },
    'bare:signal': {}
  }
};

const gap = (caseId: string, missingSignalIds: string[]): MissingCandidateSignals => ({
  caseId,
  source: 'synthetic_cases',
  relativePath: `synthetic_cases/ACCESS/${caseId}.json`,
  missingSignalIds
});

const entry = (caseId: string, id: string, trigger_refs?: string[]): StoredQuestionEntry => ({
  caseId,
  question: trigger_refs === undefined ? { id } : { id, trigger_refs }
});

describe('selectStoredQuestions', () => {
  test('covered gap returns the stored question object unchanged and no generation request', () => {
    const q = entry('SC-A-001', 'q1-alibi', ['ethical justification / alibi']);
    const result = selectStoredQuestions({
      gaps: [gap('SC-A-001', ['alibi:general'])],
      storedQuestions: [q],
      signalMapping
    });
    expect(result.selectedQuestions).toHaveLength(1);
    expect(result.selectedQuestions[0]).toBe(q);
    expect(result.generationRequests).toEqual([]);
  });

  test('uncovered gap and a case without trigger_refs produce generation requests', () => {
    const result = selectStoredQuestions({
      gaps: [gap('SC-A-001', ['alibi:general']), gap('SC-A-002', ['alibi:general'])],
      storedQuestions: [entry('SC-A-001', 'q1-other', ['naive victim camouflage']), entry('SC-A-002', 'q1-none')],
      signalMapping
    });
    expect(result.selectedQuestions).toEqual([]);
    expect(result.generationRequests).toEqual([
      { caseId: 'SC-A-001', signalId: 'alibi:general' },
      { caseId: 'SC-A-002', signalId: 'alibi:general' }
    ]);
  });

  test('mixed case: covered signal is selected, uncovered one is requested', () => {
    const covered = entry('SC-A-001', 'q2-alibi', ['ethical justification / alibi']);
    const result = selectStoredQuestions({
      gaps: [gap('SC-A-001', ['access:privilege', 'alibi:general'])],
      storedQuestions: [covered],
      signalMapping
    });
    expect(result.selectedQuestions.map(e => e.question.id)).toEqual(['q2-alibi']);
    expect(result.generationRequests).toEqual([{ caseId: 'SC-A-001', signalId: 'access:privilege' }]);
  });

  test('tie-break picks the smallest question id by codepoint', () => {
    const result = selectStoredQuestions({
      gaps: [gap('SC-A-001', ['alibi:general'])],
      storedQuestions: [
        entry('SC-A-001', 'q9-late', ['ethical justification / alibi']),
        entry('SC-A-001', 'q2-early', ['ethical justification / alibi'])
      ],
      signalMapping
    });
    expect(result.selectedQuestions.map(e => e.question.id)).toEqual(['q2-early']);
  });

  test('one question covering two gaps is not duplicated', () => {
    const shared = entry('SC-A-001', 'q1-shared', ['ethical justification / alibi', 'naive victim camouflage']);
    const result = selectStoredQuestions({
      gaps: [gap('SC-A-001', ['alibi:general']), gap('SC-A-001', ['access:privilege'])],
      storedQuestions: [shared],
      signalMapping
    });
    expect(result.selectedQuestions).toHaveLength(1);
    expect(result.generationRequests).toEqual([]);
  });

  test('a signal without triggers in the mapping is requested for generation', () => {
    const result = selectStoredQuestions({
      gaps: [gap('SC-A-001', ['bare:signal', 'unknown:signal'])],
      storedQuestions: [entry('SC-A-001', 'q1-any', ['ethical justification / alibi'])],
      signalMapping
    });
    expect(result.generationRequests).toEqual([
      { caseId: 'SC-A-001', signalId: 'bare:signal' },
      { caseId: 'SC-A-001', signalId: 'unknown:signal' }
    ]);
  });

  test('inputs are not mutated and gap order is preserved', () => {
    const gaps = [gap('SC-B-001', ['alibi:general', 'access:privilege']), gap('SC-A-001', ['access:privilege'])];
    const storedQuestions = [entry('SC-A-001', 'q1-x', ['ethical justification / alibi'])];
    const snapshot = JSON.stringify({ gaps, storedQuestions, signalMapping });
    const result = selectStoredQuestions({ gaps, storedQuestions, signalMapping });
    expect(JSON.stringify({ gaps, storedQuestions, signalMapping })).toBe(snapshot);
    expect(result.generationRequests.map(r => r.caseId)).toEqual(['SC-B-001', 'SC-B-001', 'SC-A-001']);
  });
});
