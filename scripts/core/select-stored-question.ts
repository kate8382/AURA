import type { MissingCandidateSignals } from './incident-matcher';

// Stored cross-check question. `trigger_refs` links it to trigger labels in config/signal-mapping.json.
export interface StoredQuestion {
  id: string;
  trigger_refs?: readonly string[];
}

export interface StoredQuestionEntry<Q extends StoredQuestion = StoredQuestion> {
  caseId: string;
  question: Q;
}

export interface SignalMappingInput {
  signals: Record<string, { triggers?: readonly string[] }>;
}

export interface GenerationRequest {
  caseId: string;
  signalId: string;
}

export interface StoredQuestionSelection<Q extends StoredQuestion = StoredQuestion> {
  /** Stored question objects, returned as given (same references). Unique per (caseId, id). */
  selectedQuestions: StoredQuestionEntry<Q>[];
  /** One request per uncovered (caseId, signalId) gap. */
  generationRequests: GenerationRequest[];
}

export interface SelectStoredQuestionsInput<Q extends StoredQuestion = StoredQuestion> {
  gaps: readonly MissingCandidateSignals[];
  storedQuestions: readonly StoredQuestionEntry<Q>[];
  signalMapping: SignalMappingInput;
}

// Codepoint comparison, the same ordering as incident-matcher.ts.
function cmp(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/**
 * Pure selector: for each missing signal of each gap, pick a stored question of the same case whose
 * `trigger_refs` intersect the triggers of that signal. The smallest question id (codepoint) wins.
 * Signals without coverage become generation requests. Inputs are not mutated.
 */
export function selectStoredQuestions<Q extends StoredQuestion>(
  input: SelectStoredQuestionsInput<Q>,
): StoredQuestionSelection<Q> {
  const selected = new Map<string, StoredQuestionEntry<Q>>();
  const requested = new Map<string, GenerationRequest>();

  for (const gap of input.gaps) {
    const signalIds = [...new Set(gap.missingSignalIds)].sort(cmp);
    for (const signalId of signalIds) {
      const triggers = new Set(input.signalMapping.signals[signalId]?.triggers ?? []);
      const match = input.storedQuestions
        .filter(e => e.caseId === gap.caseId && (e.question.trigger_refs ?? []).some(t => triggers.has(t)))
        .sort((a, b) => cmp(a.question.id, b.question.id))[0];

      if (!match) {
        const key = `${gap.caseId}\u0000${signalId}`;
        if (!requested.has(key)) requested.set(key, { caseId: gap.caseId, signalId });
        continue;
      }
      const key = `${match.caseId}\u0000${match.question.id}`;
      if (!selected.has(key)) selected.set(key, match);
    }
  }

  return {
    selectedQuestions: [...selected.values()],
    generationRequests: [...requested.values()],
  };
}
