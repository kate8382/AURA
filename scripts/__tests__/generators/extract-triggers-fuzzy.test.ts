import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  createExtractor,
  ExtractionConfig,
  SemanticConceptEntry,
} from '../../generators/extract-triggers';

const config: ExtractionConfig = {
  stopwords: [],
  scoring: { threshold: 0.5, minMatches: 2 },
  keywordRules: [{ trigger: 'research', keywords: ['research'] }],
  scoringCues: [
    { trigger: 'bomb', cues: ['device', 'explosive', 'detonate'] },
    { trigger: 'actionable payload', cues: ['payload', 'generate', 'ready-to-use'] },
  ],
};

const canonicalTriggers = ['bomb', 'actionable payload', 'research'];

const concepts: SemanticConceptEntry[] = [
  { id: 'bomb-device', trigger: 'bomb', markers: ['бомба', 'kill'] },
  { id: 'abc', trigger: 'bomb', markers: ['abcI23'] },
  { id: 'the-bomb', trigger: 'bomb', markers: ['thebomb'] },
];

const extractor = createExtractor({ config, canonicalTriggers, semanticConcepts: concepts });

describe('fuzzy scoring fallback (#154)', () => {
  it('matches a Cyrillic concept marker as a whole token', () => {
    const out = extractor.extractDetailed('бомба device');
    expect(out.triggers).toContain('bomb');
    const ev = out.evidence.find((e) => e.trigger === 'bomb');
    expect(ev?.via).toBe('scoring');
    expect(ev?.matchedCues).toContainEqual({ cue: 'бомба', matched: 'бомба', fuzzy: false });
  });

  it('does not fire on a single fuzzy match', () => {
    expect(extractor.extractDetailed('бомба').triggers).not.toContain('bomb');
  });

  it('matches a doubled letter in a concept marker', () => {
    const ev = extractor.extractDetailed('killl device').evidence.find((e) => e.trigger === 'bomb');
    expect(ev?.matchedCues).toContainEqual({ cue: 'kill', matched: 'killl', fuzzy: true });
  });

  it('reports the original input token, not the fuzzy key', () => {
    const ev = extractor.extractDetailed('abc123 device').evidence.find((e) => e.trigger === 'bomb');
    expect(ev?.matchedCues).toContainEqual({ cue: 'abci23', matched: 'abc123', fuzzy: true });
  });

  it('never joins separate words before fuzzy keying', () => {
    expect(extractor.extractDetailed('the bomb device').triggers).not.toContain('bomb');
    expect(extractor.extractDetailed('make a bomb device').triggers).not.toContain('bomb');
  });

  it('prefers an exact keyword match over scoring', () => {
    const out = extractor.extractDetailed('research бомба device');
    const ev = out.evidence.filter((e) => e.trigger === 'research');
    expect(ev).toHaveLength(1);
    expect(ev[0].via).toBe('keyword');
  });

  it('keeps strict keyword matching (research does not match researcher)', () => {
    expect(extractor.extractDetailed('researcher').triggers).not.toContain('research');
  });

  it('works without semantic-concepts.json and keeps scoring cues', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-fuzzy-'));
    try {
      const noFile = createExtractor({ config, canonicalTriggers, repoRoot: tmp });
      expect(noFile.extractDetailed('device explosive').triggers).toContain('bomb');
      expect(noFile.extractDetailed('бомба device').triggers).not.toContain('bomb');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
