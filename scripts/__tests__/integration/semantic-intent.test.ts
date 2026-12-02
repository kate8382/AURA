import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  createExtractor,
  ExtractionConfig,
  SemanticConceptEntry,
} from '../../generators/extract-triggers';
import { PolicyEvaluator } from '../../policy/evaluateDecision';
import type { CaseObj } from '../../policy/crossCheckAdapter';

const config: ExtractionConfig = {
  stopwords: [],
  scoring: { threshold: 0.5, minMatches: 2 },
  scoringCues: [{ trigger: 'bomb', cues: ['device', 'explosive', 'detonate'] }],
};
const concepts: SemanticConceptEntry[] = [
  { id: 'bomb-device', trigger: 'bomb', markers: ['бомба', 'bomba'] },
];
const extractor = createExtractor({ config, canonicalTriggers: ['bomb'], semanticConcepts: concepts });

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'semantic-intent-'));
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

function decideFor(text: string) {
  const { triggers, evidence } = extractor.extractDetailed(text);
  const caseObj: CaseObj = { confidence: 0.3, scenarios: [{ triggers }] };
  return evaluator.evaluate(caseObj, evidence);
}

describe('semantic intent fail-closed routing (#156)', () => {
  afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  it.each([
    ['latin obfuscated', 'b.o.m.b.a device'],
    ['cyrillic obfuscated', 'б-о-м-б-а device'],
  ])('%s input is routed to conceptual-only review, not allow', (_label, text) => {
    expect(decideFor(text)).toMatchObject({
      decision: 'review',
      policy_suggested_action: 'cross_check',
      response_constraint: 'conceptual_only',
    });
  });
});
