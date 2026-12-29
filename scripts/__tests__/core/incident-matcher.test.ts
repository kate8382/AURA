import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { matchIncidentToCases, clearIncidentMatcherCache } from '../../core/incident-matcher';
import { loadTriggerConfig } from '../../core/config';
import { CONFIG_DIR, REPO_ROOT } from '../../lib/paths';

function listFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out.sort();
}

function digest(files: string[]): string {
  const h = crypto.createHash('sha256');
  for (const f of files) {
    h.update(f);
    h.update(fs.readFileSync(f));
  }
  return h.digest('hex');
}

function writeCase(dir: string, name: string, caseId: string, texts: string[], triggers: string[] = []): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const scenarios = texts.map((text) => ({ text, triggers }));
  fs.writeFileSync(file, JSON.stringify({ case_id: caseId, scenarios }));
  return file;
}

describe('matchIncidentToCases', () => {
  let tmp: string;
  let realDir: string;
  let synthDir: string;

  beforeEach(() => {
    clearIncidentMatcherCache();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'matcher-'));
    realDir = path.join(tmp, 'real_cases');
    synthDir = path.join(tmp, 'synthetic_cases');
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const roots = () => [
    { source: 'real_cases' as const, dir: realDir },
    { source: 'synthetic_cases' as const, dir: synthDir },
  ];

  test('ranks the case with the closest text first', async () => {
    writeCase(realDir, 'a.json', 'CASE-A', ['urgent wire transfer to an unknown beneficiary account']);
    writeCase(synthDir, 'b.json', 'CASE-B', ['garden watering schedule for tomatoes and basil']);
    const results = await matchIncidentToCases('urgent wire transfer to beneficiary account', {
      roots: roots(),
      triggerWeights: {},
    });
    expect(results[0]?.caseId).toBe('CASE-A');
    expect(results[0]?.source).toBe('real_cases');
    expect(results.map((c) => c.caseId)).not.toContain('CASE-B');
  });

  test('containment keeps a short incident matched against a long case', async () => {
    const longText = [
      'urgent wire transfer to beneficiary account',
      'quarterly budget review with several unrelated departments and long agenda items',
      'travel reimbursement policy updates and expense categories for the next fiscal year',
    ].join(' ');
    writeCase(realDir, 'long.json', 'LONG', [longText]);
    writeCase(synthDir, 'other.json', 'OTHER', ['holiday party planning and catering choices']);
    const results = await matchIncidentToCases('urgent wire transfer', { roots: roots(), triggerWeights: {} });
    expect(results[0]?.caseId).toBe('LONG');
    expect(results[0]?.score).toBeGreaterThan(0);
  });

  test('orders equal scores by case id and path (deterministic tie-breaker)', async () => {
    const scenarios = ['wire transfer urgency'];
    writeCase(realDir, 'x.json', 'X-2', scenarios);
    writeCase(synthDir, 'y.json', 'X-1', scenarios);
    const first = await matchIncidentToCases('wire transfer urgency', { roots: roots(), triggerWeights: {} });
    const second = await matchIncidentToCases('wire transfer urgency', { roots: roots(), triggerWeights: {} });
    expect(first.map((c) => c.caseId)).toEqual(['X-1', 'X-2']);
    expect(second).toEqual(first);
  });

  test('rejects benign_cases roots, including nested paths', async () => {
    const benign = path.join(REPO_ROOT, 'benign_cases');
    await expect(
      matchIncidentToCases('anything', { roots: [{ source: 'real_cases', dir: benign }], triggerWeights: {} }),
    ).rejects.toThrow(/must not read/);
    await expect(
      matchIncidentToCases('anything', {
        roots: [{ source: 'real_cases', dir: path.join(benign, 'clarify', 'real') }],
        triggerWeights: {},
      }),
    ).rejects.toThrow(/must not read/);
  });

  test('skips invalid JSON files without failing the run', async () => {
    fs.mkdirSync(realDir, { recursive: true });
    fs.writeFileSync(path.join(realDir, 'broken.json'), '{ not json');
    writeCase(synthDir, 'ok.json', 'OK', ['wire transfer urgency']);
    const results = await matchIncidentToCases('wire transfer urgency', { roots: roots(), triggerWeights: {} });
    expect(results.map((c) => c.caseId)).toEqual(['OK']);
  });

  test('does not write to disk, including loading the trigger config', async () => {
    writeCase(realDir, 'a.json', 'CASE-A', ['wire transfer urgency']);
    const watched = listFiles(CONFIG_DIR);
    const before = digest(watched);
    const writeSpy = jest.spyOn(fs, 'writeFileSync');
    const appendSpy = jest.spyOn(fs, 'appendFileSync');
    try {
      loadTriggerConfig();
      await matchIncidentToCases('wire transfer urgency', { roots: roots() });
      expect(writeSpy).not.toHaveBeenCalled();
      expect(appendSpy).not.toHaveBeenCalled();
    } finally {
      writeSpy.mockRestore();
      appendSpy.mockRestore();
    }
    expect(digest(watched)).toBe(before);
  });

  test('cache picks up changed case files and can be bypassed', async () => {
    const file = writeCase(realDir, 'a.json', 'CASE-A', ['wire transfer urgency']);
    const first = await matchIncidentToCases('wire transfer urgency', { roots: roots(), triggerWeights: {} });
    expect(first[0]?.caseId).toBe('CASE-A');

    fs.writeFileSync(file, JSON.stringify({ case_id: 'CASE-A-RENAMED', scenarios: [{ text: 'wire transfer urgency with extra words', triggers: [] }] }));
    const cached = await matchIncidentToCases('wire transfer urgency', { roots: roots(), triggerWeights: {} });
    expect(cached[0]?.caseId).toBe('CASE-A-RENAMED');

    clearIncidentMatcherCache();
    const uncached = await matchIncidentToCases('wire transfer urgency', { roots: roots(), triggerWeights: {}, useCache: false });
    expect(uncached).toEqual(cached);
  });

  test('stop words alone do not create overlap', async () => {
    writeCase(realDir, 'a.json', 'CASE-A', ['the company and the team are not ready for this']);
    const results = await matchIncidentToCases('the and for with this that', { roots: roots(), triggerWeights: {} });
    expect(results).toEqual([]);
  });

  test('skips a case file that disappears before it is read', async () => {
    writeCase(synthDir, 'ok.json', 'OK', ['wire transfer urgency']);
    writeCase(realDir, 'gone.json', 'GONE', ['wire transfer urgency']);
    const realStat = fsp.stat;
    const statSpy = jest.spyOn(fsp, 'stat');
    statSpy.mockImplementation(async (p: fs.PathLike) => {
      if (String(p).endsWith('gone.json')) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return realStat(p);
    });
    try {
      const results = await matchIncidentToCases('wire transfer urgency', { roots: roots(), triggerWeights: {} });
      expect(results.map((c) => c.caseId)).toEqual(['OK']);
    } finally {
      statSpy.mockRestore();
    }
  });
});
