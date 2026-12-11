// Public SDK types. Self-contained on purpose: no imports from scripts/*, so internal modules stay private.

/** Final risk severity returned to consumers. `pending` is a workflow state and is never returned. */
export type SecurityDecision = 'allow' | 'review' | 'block';

export type CrossCheckQuestionInput = {
  id: string;
  title: string;
  type: 'boolean' | 'enum' | 'number' | 'string' | 'datetime';
  description?: string;
  required?: boolean;
  severity?: 'hard' | 'soft' | 'info';
  options?: string[];
  evidence_weight?: number;
};

export type CrossCheckHistoryInput = {
  question_id: string;
  answer?: string;
  status?: string;
};

/** Full case-like input. Only `message` is mandatory. */
export type SecurityCaseInput = {
  message: string;
  category?: string;
  /** Top-level cross-check answers. When provided, takes priority over `cross_check.history`. */
  crossCheckHistory?: CrossCheckHistoryInput[];
  cross_check?: {
    questions?: CrossCheckQuestionInput[];
    history?: CrossCheckHistoryInput[];
  };
};

/** Accepted input: a plain text message or a case-like object with the same message. */
export type SecurityInput = string | SecurityCaseInput;

export type SecurityVerdict = {
  decision: SecurityDecision;
  /**
   * `cross_check` means the case must go through cross-check before any full answer.
   * Consumers must rely on this field together with `response_constraint` (fail-closed).
   */
  policy_suggested_action: 'cross_check' | 'none';
  /**
   * Consumers must rely on this field together with `policy_suggested_action` (fail-closed).
   * `conceptual_only` restricts the answer to conceptual discussion; `none` means no restriction.
   * Always `conceptual_only` when `decision` is `block`, so a consumer that checks only this field stays fail-closed.
   */
  response_constraint: 'conceptual_only' | 'none';
  /** Canonical trigger IDs that contributed to the verdict. No scoring internals. */
  triggers: string[];
  /** Normalized confidence in [0, 1]. */
  confidence: number;
  /** Counted evasion attempts from cross-check history. */
  evasion_attempts: number;
};
