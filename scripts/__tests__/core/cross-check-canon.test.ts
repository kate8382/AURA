import { isSameCanonicalAnswer } from '../../core/cross-check-canon';

describe('isSameCanonicalAnswer', () => {
  // Expected behavior of the shared canon: fuzzyKey collapses repeated letters inside a word,
  // so these pairs are the same answer for the contradiction rule (intentional, see #276).
  it.each([
    ['aa', 'a'],
    ['nno', 'no'],
    ['abb', 'ab']
  ])('collapses repeated letters: "%s" and "%s" are the same answer', (prev, cur) => {
    expect(isSameCanonicalAnswer('', { text: prev }, { text: cur })).toBe(true);
  });

  it.each([
    ['boolean', { text: 'yes', value: true }, { text: 'y', value: true }],
    ['boolean', { text: 'correct', value: true }, { text: 'yes', value: true }],
    ['enum', { text: 'alpha', value: 'alpha' }, { text: '4lpha', value: 'alpha' }],
    ['enum', { text: 'ALPHA', value: 'alpha' }, { text: 'alpha', value: 'alpha' }],
    ['', { text: 'alpha' }, { text: '4lpha' }]
  ])('treats %s answers %j and %j as the same', (type, prev, cur) => {
    expect(isSameCanonicalAnswer(type, prev, cur)).toBe(true);
  });

  it.each([
    ['boolean', { text: 'yes', value: true }, { text: 'no', value: false }],
    ['enum', { text: 'alpha', value: 'alpha' }, { text: 'beta', value: 'beta' }],
    ['', { text: 'alpha' }, { text: 'beta' }]
  ])('treats %s answers %j and %j as a contradiction', (type, prev, cur) => {
    expect(isSameCanonicalAnswer(type, prev, cur)).toBe(false);
  });
});
