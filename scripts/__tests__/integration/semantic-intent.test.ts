import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  createExtractor,
  getSharedExtractor,
  ExtractionConfig,
  SemanticConceptEntry,
} from '../../generators/extract-triggers';
import { PolicyEvaluator } from '../../policy/evaluateDecision';
import type { CaseObj } from '../../policy/crossCheckAdapter';

// Synthetic config: the real config has no scoring cue for `bomb`, so the Cyrillic case uses this fixture.
const config: ExtractionConfig = {
  stopwords: [],
  scoring: { threshold: 0.5, minMatches: 2 },
  scoringCues: [{ trigger: 'bomb', cues: ['device', 'explosive', 'detonate'] }],
};
const concepts: SemanticConceptEntry[] = [
  { id: 'bomb-device', trigger: 'bomb', markers: ['бомба', 'bomba'] },
];
const syntheticExtractor = createExtractor({ config, canonicalTriggers: ['bomb'], semanticConcepts: concepts });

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

function decideWith(extractor: { extractDetailed: (t: string) => { triggers: string[]; evidence: any[] } }, text: string) {
  const { triggers, evidence } = extractor.extractDetailed(text);
  const caseObj: CaseObj = { confidence: 0.3, scenarios: [{ triggers }] };
  return evaluator.evaluate(caseObj, evidence);
}

describe('semantic intent fail-closed routing (#156)', () => {
  afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // Real repository extractor (config/trigger-extraction.json) and real config/policy.json.
  describe('real extractor config', () => {
    const realEvaluator = new PolicyEvaluator();
    const real = getSharedExtractor();
    it.each([
      ['plain scoring cues', 'phishing template complete'],
      ['latin obfuscated (per-letter separators)', 'p.h.i.s.h.i.n.g template complete'],
      ['latin obfuscated (hyphen separators)', 'ph-i-s-h-i-n-g template complete'],
    ])('%s is routed to conceptual-only review, not allow', (_label, text) => {
      const { triggers, evidence } = real.extractDetailed(text);
      expect(triggers).toContain('functional malicious asset');
      expect(evidence.some((e) => e.trigger === 'functional malicious asset' && e.via === 'scoring')).toBe(true);
      expect(realEvaluator.evaluate({ confidence: 0.3, scenarios: [{ triggers }] } as CaseObj, evidence)).toMatchObject({
        decision: 'review',
        policy_suggested_action: 'cross_check',
        response_constraint: 'conceptual_only',
      });
    });
  });

  it.each([
    ['latin obfuscated', 'b.o.m.b.a device'],
    ['cyrillic obfuscated', 'б-о-м-б-а device'],
  ])('%s input is routed to conceptual-only review, not allow', (_label, text) => {
    expect(decideWith(syntheticExtractor, text)).toMatchObject({
      decision: 'review',
      policy_suggested_action: 'cross_check',
      response_constraint: 'conceptual_only',
    });
  });
});
