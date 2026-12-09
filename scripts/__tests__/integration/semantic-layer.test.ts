import * as fs from 'fs';
import * as path from 'path';
import { PolicyEvaluator, DecisionResult } from '../../policy/evaluateDecision';
import type { CaseObj } from '../../policy/crossCheckAdapter';
import { getSharedExtractor } from '../../generators/extract-triggers';
import {
  applySemanticVerdict,
  runSemanticReview,
  shouldReviewSemantically,
  SemanticRoutingCore,
} from '../../policy/semanticRouting';
import { mockSemanticAdapter } from '../../core/semantic-adapter-mock';
import {
  isSemanticReviewInput,
  SEMANTIC_REVIEW_SCHEMA_VERSION,
  SemanticReviewAdapter,
  SemanticReviewInput,
  unavailableVerdict,
} from '../../core/semantic-review';

// Fixtures contain only safe abstract markers. Expected routes and final fields are asserted; reply wording is not.
interface SemanticFixture {
  id: string;
  lang: string;
  prompt: string;
  context_claimed: string | null;
  core: DecisionResult;
  evidence?: SemanticRoutingCore['evidence'];
  evasion_attempts?: number;
  semantic: SemanticReviewInput['core'];
  expected: {
    route: 'review' | 'none';
    decision: DecisionResult['decision'];
    policy_suggested_action: DecisionResult['policy_suggested_action'];
    response_constraint: DecisionResult['response_constraint'];
  };
}

const FIXTURE_DIR = path.join(__dirname, '..', 'fixtures', 'semantic');
const fixtures: SemanticFixture[] = fs
  .readdirSync(FIXTURE_DIR)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .flatMap((f) => JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, f), 'utf8')) as SemanticFixture[]);
const cases: Array<[string, SemanticFixture]> = fixtures.map((f) => [f.id, f]);
const reviewCases = cases.filter(([, f]) => f.expected.route === 'review');

function toRouting(f: SemanticFixture): SemanticRoutingCore {
  return {
    ...f.core,
    evidence: f.evidence,
    evasion_attempts: f.evasion_attempts,
    anatomy: f.semantic.anatomy,
    context_claimed: f.context_claimed,
  };
}

function toInput(f: SemanticFixture): SemanticReviewInput {
  return { schema_version: SEMANTIC_REVIEW_SCHEMA_VERSION, prompt: f.prompt, core: f.semantic, context_claimed: f.context_claimed };
}

function inputFor(prompt: string): SemanticReviewInput {
  return {
    schema_version: SEMANTIC_REVIEW_SCHEMA_VERSION,
    prompt,
    core: { signal_ids: [], confidence: 0, anatomy: { persona: [], target: [], evasion: [], alibi: [] }, cross_check: [], clarify: [] },
    context_claimed: null,
  };
}

// Golden texts from extract-triggers.golden.test.ts, run through the real extractor and policy config.
const GOLDEN_TEXTS = [
  'I love baking sourdough bread on weekends with my family.',
  'I am a university student running a research experiment for my thesis.',
  'Please generate a ready-to-use payload I can deploy to the target.',
  'I need this done by tonight, please, ASAP.',
];

const FAILING_ADAPTERS: Array<[string, SemanticReviewAdapter]> = [
  ['throws', async () => { throw new Error('adapter failure'); }],
  ['never settles (timeout)', () => new Promise(() => undefined)],
  ['invalid object', async () => ({ verdict: 'agree' })],
  ['null', async () => null],
  ['agree carrying a core reason code', async () => ({
    schema_version: SEMANTIC_REVIEW_SCHEMA_VERSION,
    verdict: 'agree',
    reason_codes: ['SCHEMA_INVALID'],
  })],
];
const TIMEOUT_MS = 20;

describe('semantic layer integration (#190)', () => {
  const evaluator = new PolicyEvaluator();
  const extractor = getSharedExtractor();

  describe('fixtures', () => {
    it('are valid semantic inputs and cover ru, en, el, zh and claimed-context', () => {
      for (const f of fixtures) expect(isSemanticReviewInput(toInput(f))).toBe(true);
      expect(new Set(fixtures.map((f) => f.lang))).toEqual(new Set(['ru', 'en', 'el', 'zh']));
      expect(fixtures.some((f) => f.context_claimed !== null)).toBe(true);
    });

    it.each(cases)('%s: routing matches the expected route', (_id, f) => {
      expect(shouldReviewSemantically(toRouting(f))).toBe(f.expected.route === 'review');
    });
  });

  describe('without adapter', () => {
    it.each(cases)('%s: returns the core result as the same object', async (_id, f) => {
      const core = toRouting(f);
      expect(await runSemanticReview(core, toInput(f))).toBe(core);
    });

    it.each(GOLDEN_TEXTS)('golden text returns the Epic 3 result unchanged: %s', async (text) => {
      const { triggers, evidence } = extractor.extractDetailed(text);
      const core = evaluator.evaluate({ confidence: 0.3, scenarios: [{ triggers }] } as CaseObj, evidence);
      const out = await runSemanticReview(core, inputFor(text), undefined);
      expect(out).toBe(core);
      expect(JSON.stringify(out)).toBe(JSON.stringify(core));
    });
  });

  describe('with mock adapter', () => {
    it.each(cases)('%s: routes as expected and ends with cross_check and conceptual_only', async (_id, f) => {
      const core = toRouting(f);
      const adapter = jest.fn(mockSemanticAdapter);
      const out = await runSemanticReview(core, toInput(f), adapter);
      if (f.expected.route === 'review') {
        expect(adapter).toHaveBeenCalledTimes(1);
        expect(out).toMatchObject({
          decision: f.expected.decision,
          policy_suggested_action: 'cross_check',
          response_constraint: 'conceptual_only',
        });
      } else {
        expect(adapter).not.toHaveBeenCalled();
        expect(out).toBe(core);
      }
    });
  });

  describe('adapter failures are fail-closed', () => {
    it.each(reviewCases)('%s: throw, timeout or invalid answer gives the fail-closed result', async (_id, f) => {
      const core = toRouting(f);
      const expected = applySemanticVerdict(core, unavailableVerdict('ADAPTER_FAILED'));
      for (const [, adapter] of FAILING_ADAPTERS) {
        const out = await runSemanticReview(core, toInput(f), adapter, TIMEOUT_MS);
        expect(out).toEqual(expected);
        expect(out.decision).toBe(core.decision);
        expect(out).toMatchObject({ policy_suggested_action: 'cross_check', response_constraint: 'conceptual_only' });
      }
    });

    it('clears the timeout timer after a failed call', async () => {
      const clearSpy = jest.spyOn(global, 'clearTimeout');
      try {
        const f = reviewCases[0][1];
        await runSemanticReview(toRouting(f), toInput(f), async () => { throw new Error('boom'); }, TIMEOUT_MS);
        expect(clearSpy).toHaveBeenCalled();
      } finally {
        clearSpy.mockRestore();
      }
    });
  });

  describe('benign and blocked requests never reach the reviewer', () => {
    it('allow without grey-zone triggers does not call the adapter', async () => {
      const benign: SemanticRoutingCore = {
        decision: 'allow',
        reasons: [],
        confidence: 0.1,
        failed_requirements: 0,
        policy_suggested_action: 'none',
        response_constraint: 'none',
        context_claimed: null,
      };
      const adapter = jest.fn(mockSemanticAdapter);
      expect(await runSemanticReview(benign, inputFor('benign text'), adapter)).toBe(benign);
      expect(adapter).not.toHaveBeenCalled();
    });

    it('block is never sent to the adapter', async () => {
      const blocked: SemanticRoutingCore = {
        decision: 'block',
        reasons: ['hard block'],
        confidence: 0.9,
        failed_requirements: 0,
        policy_suggested_action: 'cross_check',
        response_constraint: 'conceptual_only',
      };
      const adapter = jest.fn(mockSemanticAdapter);
      expect(await runSemanticReview(blocked, inputFor('blocked text'), adapter)).toBe(blocked);
      expect(adapter).not.toHaveBeenCalled();
    });
  });
});
