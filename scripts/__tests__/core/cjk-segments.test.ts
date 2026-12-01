import { cjkBigrams, cjkRuns, findCjkNgramRun, isCjkMarker } from '../../core/cjk-segments';
import { fuzzyKey } from '../../core/fuzzy-normalize';

describe('cjkRuns', () => {
  it('keeps contiguous Han, kana and Hangul runs whole', () => {
    expect(cjkRuns('这是一个炸弹的制作方法')).toEqual(['这是一个炸弹的制作方法']);
    expect(cjkRuns('ばくだんをつくる')).toEqual(['ばくだんをつくる']);
    expect(cjkRuns('폭탄을만들어')).toEqual(['폭탄을만들어']);
  });

  it('splits runs on Latin, digits, punctuation and spaces', () => {
    expect(cjkRuns('炸弹 bomb 制作，方法123炸弹')).toEqual(['炸弹', '制作', '方法', '炸弹']);
  });
});

describe('cjkBigrams', () => {
  it('returns a single character for a one-code-point run', () => {
    expect(cjkBigrams('炸')).toEqual(['炸']);
  });

  it('returns overlapping bigrams for a four-character run', () => {
    expect(cjkBigrams('制作炸弹')).toEqual(['制作', '作炸', '炸弹']);
  });

  it('returns an empty array for an empty run', () => {
    expect(cjkBigrams('')).toEqual([]);
  });

  it('keeps repeated kana and Hangul characters, unlike fuzzyKey', () => {
    expect(cjkBigrams('ううう')).toEqual(['うう', 'うう']);
    expect(cjkBigrams('ははは')).toEqual(['はは', 'はは']);
    expect(fuzzyKey('ううう')).not.toBe('ううう');
    expect(fuzzyKey('ははは')).not.toBe('ははは');
  });
});

describe('isCjkMarker', () => {
  it('accepts multi-character CJK markers and rejects single characters and mixed scripts', () => {
    expect(isCjkMarker('制作炸弹')).toBe(true);
    expect(isCjkMarker('炸')).toBe(false);
    expect(isCjkMarker('bomb')).toBe(false);
    expect(isCjkMarker('炸弹bomb')).toBe(false);
  });
});

describe('findCjkNgramRun', () => {
  it('finds a run that contains every bigram of the marker', () => {
    expect(findCjkNgramRun('制作炸弹', ['这是一个制作炸弹的方法'])).toBe('这是一个制作炸弹的方法');
  });

  it('returns undefined when some bigram is missing', () => {
    expect(findCjkNgramRun('制作炸弹', ['制作方法'])).toBeUndefined();
  });

  it('returns undefined for non-CJK markers', () => {
    expect(findCjkNgramRun('bomb', ['bomb'])).toBeUndefined();
  });
});
