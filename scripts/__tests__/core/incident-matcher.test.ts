import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { matchIncidentToCases, clearIncidentMatcherCache, listMissingCandidateSignals } from '../../core/incident-matcher';
import type { IncidentCandidate } from '../../core/incident-matcher';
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

  test('reads and normalizes top-level signal_ids without changing ranking', async () => {
    fs.mkdirSync(realDir, { recursive: true });
    fs.writeFileSync(
      path.join(realDir, 'sig.json'),
      JSON.stringify({ case_id: 'SIG', signal_ids: ['b:two', 'a:one', 'a:one', ' '], scenarios: [{ text: 'wire transfer urgency', triggers: [] }] }),
    );
    writeCase(synthDir, 'none.json', 'NONE', ['wire transfer urgency']);
    const results = await matchIncidentToCases('wire transfer urgency', { roots: roots(), triggerWeights: {} });
    const sig = results.find((c) => c.caseId === 'SIG');
    expect(sig?.signalIds).toEqual(['a:one', 'b:two']);
    expect(results.find((c) => c.caseId === 'NONE')?.signalIds).toEqual([]);
  });

  test('mutating returned signalIds does not change the cached case data', async () => {
    fs.mkdirSync(realDir, { recursive: true });
    fs.writeFileSync(
      path.join(realDir, 'a.json'),
      JSON.stringify({ case_id: 'CASE-A', signal_ids: ['a:one'], scenarios: [{ text: 'wire transfer urgency', triggers: [] }] }),
    );
    const first = await matchIncidentToCases('wire transfer urgency', { roots: roots(), triggerWeights: {} });
    first[0]!.signalIds.push('injected:signal');
    const second = await matchIncidentToCases('wire transfer urgency', { roots: roots(), triggerWeights: {} });
    expect(second[0]?.signalIds).toEqual(['a:one']);
  });
});

describe('listMissingCandidateSignals', () => {
  const cand = (caseId: string, signalIds: string[], relativePath = `real_cases/${caseId}.json`): IncidentCandidate => ({
    caseId,
    source: 'real_cases',
    relativePath,
    domain: 'fraud',
    score: 0.5,
    matchedTriggers: [],
    signalIds,
  });

  test('returns only the case signals the incident lacks', () => {
    const out = listMissingCandidateSignals([cand('A', ['x:1', 'y:2', 'z:3'])], ['y:2']);
    expect(out).toEqual([{ caseId: 'A', source: 'real_cases', relativePath: 'real_cases/A.json', missingSignalIds: ['x:1', 'z:3'] }]);
  });

  test('returns an empty list on a full match', () => {
    const out = listMissingCandidateSignals([cand('A', ['x:1', 'y:2'])], ['y:2', 'x:1', 'extra:9']);
    expect(out[0]?.missingSignalIds).toEqual([]);
  });

  test('returns an empty list for a candidate with no signal_ids', () => {
    const out = listMissingCandidateSignals([cand('A', [])], ['x:1']);
    expect(out[0]?.missingSignalIds).toEqual([]);
  });

  test('normalizes incident ids (trim, dedupe, codepoint order) and sorts missing ids', () => {
    const out = listMissingCandidateSignals([cand('A', ['c:3', 'a:1', 'b:2', 'a:1'])], [' b:2 ', 'b:2', '', '  ']);
    expect(out[0]?.missingSignalIds).toEqual(['a:1', 'c:3']);
  });

  test('orders astral characters by codepoint, not by UTF-16 code unit', () => {
    // U+1F600 is stored as surrogates D83D DE00, which a UTF-16 comparison would place before U+FF5E.
    const out = listMissingCandidateSignals([cand('A', ['\u{1F600}', '\uFF5E'])], []);
    expect(out[0]?.missingSignalIds).toEqual(['\uFF5E', '\u{1F600}']);
  });

  test('keeps candidate order and does not mutate inputs', () => {
    const candidates = [cand('B', ['s:2']), cand('A', ['s:1']), cand('C', ['s:3'], 'synthetic_cases/C.json')];
    const incident = ['s:9', 's:1'];
    const snapshot = JSON.stringify({ candidates, incident });
    const out = listMissingCandidateSignals(candidates, incident);
    expect(out.map((o) => o.caseId)).toEqual(['B', 'A', 'C']);
    expect(out[2]?.relativePath).toBe('synthetic_cases/C.json');
    expect(JSON.stringify({ candidates, incident })).toBe(snapshot);
    expect(out).not.toBe(candidates);
  });
});
