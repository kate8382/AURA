import { isSameCanonicalAnswer } from '../../core/cross-check-canon';

describe('isSameCanonicalAnswer', () => {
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
