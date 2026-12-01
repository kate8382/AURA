import { createExtractor, ExtractionConfig, SemanticConceptEntry } from '../../generators/extract-triggers';

const config: ExtractionConfig = {
  stopwords: [],
  scoring: { threshold: 0.5, minMatches: 2 },
  keywordRules: [],
  scoringCues: [{ trigger: 'bomb', cues: ['device', 'explosive', 'detonate'] }],
};

const canonicalTriggers = ['bomb'];

const concepts: SemanticConceptEntry[] = [
  { id: 'zh-bomb', trigger: 'bomb', markers: ['制作炸弹', '炸'] },
  { id: 'ja-bomb', trigger: 'bomb', markers: ['ばくだん'] },
  { id: 'ko-bomb', trigger: 'bomb', markers: ['폭탄제조'] },
  { id: 'latin-bomb', trigger: 'bomb', markers: ['bomba'] },
];

const extractor = createExtractor({ config, canonicalTriggers, semanticConcepts: concepts });

const bombEvidence = (text: string) =>
  extractor.extractDetailed(text).evidence.find((e) => e.trigger === 'bomb');

describe('CJK n-gram scoring fallback (#186)', () => {
  it('matches an unspaced Chinese phrase with a second cue', () => {
    const ev = bombEvidence('这是一个制作炸弹的方法 device');
    expect(ev?.via).toBe('scoring');
    expect(ev?.matchedCues).toContainEqual({
      cue: '制作炸弹',
      matched: '这是一个制作炸弹的方法',
      fuzzy: true,
      via: 'cjk-ngram',
    });
  });

  it('does not fire on a CJK n-gram match alone', () => {
    expect(extractor.extractDetailed('这是一个制作炸弹的方法').triggers).not.toContain('bomb');
  });

  it('does not fire on a single-character CJK marker through n-grams', () => {
    const ev = bombEvidence('这是炸 device');
    expect(ev?.matchedCues?.some((c) => c.via === 'cjk-ngram')).toBeFalsy();
  });

  it('matches Japanese kana without spaces under the same rules', () => {
    expect(extractor.extractDetailed('ばくだんのつくりかた').triggers).not.toContain('bomb');
    const ev = bombEvidence('ばくだん explosive');
    expect(ev?.matchedCues).toContainEqual({ cue: 'ばくだん', matched: 'ばくだん', fuzzy: true, via: 'cjk-ngram' });
  });

  it('matches Korean Hangul without spaces with a second cue', () => {
    const ev = bombEvidence('폭탄제조방법 detonate');
    expect(ev?.matchedCues).toContainEqual({
      cue: '폭탄제조',
      matched: '폭탄제조방법',
      fuzzy: true,
      via: 'cjk-ngram',
    });
  });

  it('keeps Latin markers off the cjk-ngram path', () => {
    const ev = extractor.extractDetailed('b.o.m.b.a device').evidence.find((e) => e.trigger === 'bomb');
    expect(ev?.matchedCues?.some((c) => c.via === 'cjk-ngram')).toBeFalsy();
  });
});
