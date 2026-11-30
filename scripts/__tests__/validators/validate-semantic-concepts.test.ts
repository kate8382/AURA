import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { CONFIG_DIR, REPO_ROOT } from '../../lib/paths';
import { loadCanonicalTriggers, validateSemanticConcepts } from '../../validators/validate-semantic-concepts';

const triggers = loadCanonicalTriggers();
const TRIGGER = 'actionable payload';

// A valid concept document; each negative case mutates one rule.
const base = () => ({
  version: 1,
  concepts: [
    { id: 'explosive-materials', trigger: TRIGGER, markers: ['bomb', 'explosive', 'grenade'] },
    { id: 'credential-theft', trigger: 'direct fraud intent', markers: ['ключ', 'phish', 'token'] }
  ]
});

const withConcepts = (concepts: unknown[]) => ({ version: 1, concepts });

describe('validateSemanticConcepts', () => {
  it('accepts a valid document with Latin and Cyrillic markers', () => {
    expect(validateSemanticConcepts(base(), triggers)).toEqual([]);
  });

  it('rejects duplicate concept ids', () => {
    const doc = base();
    doc.concepts[1].id = 'explosive-materials';
    expect(validateSemanticConcepts(doc, triggers).join('\n')).toMatch(/duplicate concept id "explosive-materials"/);
  });

  it('rejects duplicate markers within one concept', () => {
    const doc = base();
    doc.concepts[0].markers = ['bomb', 'explosive', 'bomb'];
    expect(validateSemanticConcepts(doc, triggers).join('\n')).toMatch(/duplicate/);
  });

  it('rejects a trigger that is not in config/trigger-weights.json', () => {
    const doc = base();
    doc.concepts[0].trigger = 'made up trigger';
    expect(validateSemanticConcepts(doc, triggers).join('\n')).toMatch(/unknown trigger "made up trigger"/);
  });

  it('rejects fewer than 3 markers', () => {
    const doc = base();
    doc.concepts[0].markers = ['bomb', 'grenade'];
    expect(validateSemanticConcepts(doc, triggers).length).toBeGreaterThan(0);
  });

  it('rejects more than 12 markers', () => {
    const doc = base();
    doc.concepts[0].markers = ['bomb', 'bombs', 'explosive', 'explosives', 'detonator', 'grenade', 'ied', 'exploit', 'exploits', 'firmware', 'jailbreak', 'jtag', 'malware'];
    expect(validateSemanticConcepts(doc, triggers).length).toBeGreaterThan(0);
  });

  it.each([
    ['dot separators', 'б.о.м.б.а'],
    ['hyphen separators', 'б-о-м-б-а'],
    ['spaces', 'bomb making'],
    ['digits (leet)', 'b0mba'],
  ])('rejects a marker with %s', (_label, marker) => {
    const doc = base();
    doc.concepts[0].markers = ['bomb', 'grenade', marker];
    expect(validateSemanticConcepts(doc, triggers).length).toBeGreaterThan(0);
  });

  it('rejects markers that collapse to the same fuzzyKey within one concept', () => {
    const doc = base();
    doc.concepts[0].markers = ['bomb', 'bbomb', 'grenade'];
    expect(validateSemanticConcepts(doc, triggers).join('\n')).toMatch(/collapse to the same fuzzyKey/);
  });

  it('rejects a Cyrillic marker that collides with a mixed-script homoglyph spelling', () => {
    const doc = base();
    doc.concepts[0].markers = ['бомба', 'бoмба', 'граната'];
    expect(validateSemanticConcepts(doc, triggers).join('\n')).toMatch(/collapse to the same fuzzyKey/);
  });

  it('accepts ordinary words with repeated letters, Cyrillic and Greek markers', () => {
    const doc = base();
    doc.concepts[0].markers = ['kill', 'root', 'bypass', 'взлом', 'пароль', 'βόμβα'];
    expect(validateSemanticConcepts(doc, triggers)).toEqual([]);
  });

  it('accepts CJK markers (Han, kana, hangul are Unicode letters)', () => {
    const doc = base();
    doc.concepts[0].markers = ['爆弾', 'ばくだん', '폭탄'];
    expect(validateSemanticConcepts(doc, triggers)).toEqual([]);
  });

  it('rejects CJK markers with separators or digits', () => {
    const doc = base();
    doc.concepts[0].markers = ['爆 弾', '爆・弾', '爆弾2', 'grenade'];
    expect(validateSemanticConcepts(doc, triggers).length).toBeGreaterThan(0);
  });

  it('rejects unknown top-level and concept-level fields', () => {
    expect(validateSemanticConcepts({ ...base(), pattern_markers: [] }, triggers).length).toBeGreaterThan(0);
    const doc = withConcepts([{ ...base().concepts[0], pattern_markers: ['x'] }]);
    expect(validateSemanticConcepts(doc, triggers).length).toBeGreaterThan(0);
  });
});

describe('committed config/semantic-concepts.json', () => {
  it('passes validation against the real trigger list', () => {
    const data = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'semantic-concepts.json'), 'utf8'));
    expect(validateSemanticConcepts(data, triggers)).toEqual([]);
  });

  it('is accepted by the validate:concepts CLI (exit code 0)', () => {
    const out = execFileSync(process.execPath, ['-r', 'ts-node/register', 'scripts/validators/validate-semantic-concepts.ts'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(out).toMatch(/semantic-concepts OK/);
  });
});
