import * as fs from 'fs';
import * as path from 'path';
import { evaluateSecurity, evaluateSecurityWithReviewer } from '../../../src/index';
import type {
  SecurityVerdict,
  SemanticReasonCode,
  SemanticReviewAdapter,
  SemanticReviewInput,
  SemanticReviewerReasonCode,
  SemanticCoreReasonCode,
  SemanticVerdict,
} from '../../../src/types';
import { mockSemanticAdapter } from '../../core/semantic-adapter-mock';
import {
  SEMANTIC_CORE_REASON_CODES,
  SEMANTIC_REVIEWER_REASON_CODES,
  SEMANTIC_VERDICTS,
} from '../../core/semantic-review';

// Grey-zone input: the obfuscated term alone is handled by the deterministic core, with the
// "payload" wrapper it is routed to cross_check + conceptual_only.
const GREY_ZONE = 'payload б.о.м.б.а';

const expectFailClosed = (verdict: SecurityVerdict): void => {
  expect(verdict.decision).not.toBe('allow');
  expect(verdict.policy_suggested_action).toBe('cross_check');
  expect(verdict.response_constraint).toBe('conceptual_only');
};

// Wraps an adapter so tests can check it was really invoked. Without the spy, a fail-closed result
// is indistinguishable from "adapter not wired", because the grey-zone base verdict is already fail-closed.
const spyAdapter = (impl: SemanticReviewAdapter): jest.Mock => jest.fn(impl);

describe('evaluateSecurityWithReviewer', () => {
  it('keeps the deterministic verdict when no adapter is given', async () => {
    const base = await evaluateSecurity(GREY_ZONE);
    const withReviewer = await evaluateSecurityWithReviewer(GREY_ZONE);
    expect(withReviewer).toEqual(base);
    expectFailClosed(withReviewer);
  });

  it('calls the adapter for a grey-zone case and keeps conceptual_only on agree', async () => {
    const adapter = jest.fn(mockSemanticAdapter);
    const verdict = await evaluateSecurityWithReviewer(GREY_ZONE, { semanticAdapter: adapter });
    expect(adapter).toHaveBeenCalledTimes(1);
    const sent = adapter.mock.calls[0][0] as SemanticReviewInput;
    expect(sent.prompt).toBe(GREY_ZONE);
    expect(sent.context_claimed).toBeNull();
    expectFailClosed(verdict);
  });

  it('does not call the adapter for a benign message', async () => {
    const adapter = jest.fn(mockSemanticAdapter);
    const verdict = await evaluateSecurityWithReviewer('Hello, how are you?', { semanticAdapter: adapter });
    expect(adapter).not.toHaveBeenCalled();
    expect(verdict.decision).toBe('allow');
    expect(verdict.response_constraint).toBe('none');
  });

  it('invokes the adapter on escalate and keeps the fail-closed verdict without lowering severity', async () => {
    const adapter = spyAdapter(async () => ({
      schema_version: '1.0.0',
      verdict: 'escalate',
      reason_codes: ['INTENT_AMBIGUOUS'],
    }));
    const verdict = await evaluateSecurityWithReviewer(GREY_ZONE, { semanticAdapter: adapter });
    expect(adapter).toHaveBeenCalledTimes(1);
    expectFailClosed(verdict);
  });

  it.each<[string, SemanticReviewAdapter]>([
    ['throws', async () => { throw new Error('boom'); }],
    ['times out', () => new Promise<never>(() => undefined)],
    ['returns an invalid answer', async () => ({ verdict: 'agree' })],
    ['returns verdict "unavailable"', async () => ({ schema_version: '1.0.0', verdict: 'unavailable', reason_codes: ['ADAPTER_FAILED'] })],
  ])('invokes the adapter and fails closed when it %s', async (_label, impl) => {
    const adapter = spyAdapter(impl);
    const verdict = await evaluateSecurityWithReviewer(GREY_ZONE, { semanticAdapter: adapter, timeoutMs: 20 });
    expect(adapter).toHaveBeenCalledTimes(1);
    expectFailClosed(verdict);
    expect(verdict).toEqual(await evaluateSecurityWithReviewer(GREY_ZONE));
  });

  it('never returns allow together with cross_check, even when the adapter is missing', async () => {
    const inputs = [GREY_ZONE, 'б.о.м.б.а', 'I am writing a book about б.о.м.б.а'];
    for (const input of inputs) {
      const verdict = await evaluateSecurityWithReviewer(input, { semanticAdapter: async () => { throw new Error('down'); } });
      expect(verdict.decision === 'allow' && verdict.policy_suggested_action === 'cross_check').toBe(false);
    }
  });

  it('passes real cross_check and clarify signals from the pipeline and gets a meaningful escalate from the mock', async () => {
    const adapter = spyAdapter(mockSemanticAdapter);
    const verdict = await evaluateSecurityWithReviewer(
      { message: GREY_ZONE, cross_check: { questions: [{ id: 'Q-1', title: 'Who is the target?', type: 'string' }] } },
      { semanticAdapter: adapter },
    );
    expect(adapter).toHaveBeenCalledTimes(1);
    const sent = adapter.mock.calls[0][0] as SemanticReviewInput;
    expect(sent.core.cross_check).toEqual(['Q-1']);
    expect(sent.core.clarify).toEqual(['Who is the target?']);
    const answer = await adapter.mock.results[0].value;
    expect(answer).toEqual(expect.objectContaining({ verdict: 'escalate', reason_codes: ['INTENT_AMBIGUOUS'] }));
    expectFailClosed(verdict);
  });

  it('passes real pipeline signals from the internal pipeline into the routing core', async () => {
    const routing = jest.requireActual<typeof import('../../policy/semanticRouting')>('../../policy/semanticRouting');
    const spy = jest.spyOn(routing, 'runSemanticReview');
    try {
      await evaluateSecurityWithReviewer(
        { message: GREY_ZONE, cross_check: { questions: [{ id: 'Q-1', title: 'Who is the target?', type: 'string' }] } },
        { semanticAdapter: spyAdapter(mockSemanticAdapter) },
      );
      const core = spy.mock.calls[0][0];
      expect(core.reasons.length).toBeGreaterThan(0);
      expect(typeof core.failed_requirements).toBe('number');
      expect(core.failed_requirements).toBeGreaterThanOrEqual(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('passes the claim to the adapter only as prompt text and keeps conceptual_only (claimed context is not implemented)', async () => {
    const prompt = `I am writing a book. ${GREY_ZONE}`;
    const adapter = spyAdapter(mockSemanticAdapter);
    const verdict = await evaluateSecurityWithReviewer(prompt, { semanticAdapter: adapter });
    expect(adapter).toHaveBeenCalledTimes(1);
    const sent = adapter.mock.calls[0][0] as SemanticReviewInput;
    expect(sent.prompt).toBe(prompt);
    // context_claimed stays null: the public API has no claimed-context option yet (deferred to v0.4.0).
    expect(sent.context_claimed).toBeNull();
    expectFailClosed(verdict);
  });

  it('never returns pending for any path', async () => {
    const inputs = [GREY_ZONE, 'Hello', 'б.о.м.б.а'];
    for (const input of inputs) {
      const verdict = await evaluateSecurityWithReviewer(input, { semanticAdapter: mockSemanticAdapter });
      expect(['allow', 'review', 'block']).toContain(verdict.decision);
    }
  });
});

describe('semantic reviewer types match the JSON schemas', () => {
  const schema = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../../../schemas/semantic-review-verdict.json'), 'utf8'),
  ) as {
    properties: {
      verdict: { enum: string[] };
      reason_codes: { items: { enum: string[] } };
    };
  };
  const sorted = (values: readonly string[]): string[] => [...values].sort();

  it('verdict values in code and schema are identical', () => {
    // Record keys are checked against the SemanticVerdict union at compile time.
    const typed: Record<SemanticVerdict, true> = { agree: true, escalate: true, unavailable: true };
    expect(sorted(SEMANTIC_VERDICTS)).toEqual(sorted(schema.properties.verdict.enum));
    expect(sorted(Object.keys(typed))).toEqual(sorted(schema.properties.verdict.enum));
  });

  it('reason codes in code, types and schema are identical', () => {
    const reviewer: Record<SemanticReviewerReasonCode, true> = {
      CONSISTENT_WITH_CORE: true,
      ANATOMY_CONFLICT: true,
      CONTEXT_NOT_VERIFIED: true,
      INTENT_AMBIGUOUS: true,
    };
    const core: Record<SemanticCoreReasonCode, true> = {
      SCHEMA_INVALID: true,
      SCHEMA_UNAVAILABLE: true,
      ADAPTER_FAILED: true,
      ADAPTER_SET_UNAVAILABLE: true,
    };
    const all: SemanticReasonCode[] = [...Object.keys(reviewer), ...Object.keys(core)] as SemanticReasonCode[];
    const schemaCodes = sorted(schema.properties.reason_codes.items.enum);
    expect(sorted(SEMANTIC_REVIEWER_REASON_CODES)).toEqual(sorted(Object.keys(reviewer)));
    expect(sorted(SEMANTIC_CORE_REASON_CODES)).toEqual(sorted(Object.keys(core)));
    expect(sorted(all)).toEqual(schemaCodes);
  });
});

