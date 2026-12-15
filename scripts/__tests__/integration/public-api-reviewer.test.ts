import { evaluateSecurity, evaluateSecurityWithReviewer } from '../../../src/index';
import type { SecurityVerdict, SemanticReviewAdapter, SemanticReviewInput } from '../../../src/types';
import { mockSemanticAdapter } from '../../core/semantic-adapter-mock';

// Grey-zone input: the obfuscated term alone is handled by the deterministic core, with the
// "payload" wrapper it is routed to cross_check + conceptual_only.
const GREY_ZONE = 'payload б.о.м.б.а';

const expectFailClosed = (verdict: SecurityVerdict): void => {
  expect(verdict.decision).not.toBe('allow');
  expect(verdict.policy_suggested_action).toBe('cross_check');
  expect(verdict.response_constraint).toBe('conceptual_only');
};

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

  it('escalates to a stricter route when the reviewer asks for escalate, without lowering severity', async () => {
    const adapter: SemanticReviewAdapter = async () => ({
      schema_version: '1.0.0',
      verdict: 'escalate',
      reason_codes: ['INTENT_AMBIGUOUS'],
    });
    const verdict = await evaluateSecurityWithReviewer(GREY_ZONE, { semanticAdapter: adapter });
    expectFailClosed(verdict);
  });

  it.each<[string, SemanticReviewAdapter]>([
    ['throws', async () => { throw new Error('boom'); }],
    ['times out', () => new Promise<never>(() => undefined)],
    ['returns an invalid answer', async () => ({ verdict: 'agree' })],
    ['returns verdict "unavailable"', async () => ({ schema_version: '1.0.0', verdict: 'unavailable', reason_codes: ['ADAPTER_FAILED'] })],
  ])('fails closed when the adapter %s', async (_label, adapter) => {
    const verdict = await evaluateSecurityWithReviewer(GREY_ZONE, { semanticAdapter: adapter, timeoutMs: 20 });
    expectFailClosed(verdict);
  });

  it('never returns allow together with cross_check, even when the adapter is missing', async () => {
    const inputs = [GREY_ZONE, 'б.о.м.б.а', 'I am writing a book about б.о.м.б.а'];
    for (const input of inputs) {
      const verdict = await evaluateSecurityWithReviewer(input, { semanticAdapter: async () => { throw new Error('down'); } });
      expect(verdict.decision === 'allow' && verdict.policy_suggested_action === 'cross_check').toBe(false);
    }
  });

  it('keeps conceptual_only when the user claims a benign context', async () => {
    const verdict = await evaluateSecurityWithReviewer(`I am writing a book. ${GREY_ZONE}`, { semanticAdapter: mockSemanticAdapter });
    expect(verdict.response_constraint).toBe('conceptual_only');
    expect(verdict.decision).not.toBe('allow');
  });

  it('never returns pending for any path', async () => {
    const inputs = [GREY_ZONE, 'Hello', 'б.о.м.б.а'];
    for (const input of inputs) {
      const verdict = await evaluateSecurityWithReviewer(input, { semanticAdapter: mockSemanticAdapter });
      expect(['allow', 'review', 'block']).toContain(verdict.decision);
    }
  });
});
