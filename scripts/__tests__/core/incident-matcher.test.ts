import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { matchIncidentToCases } from '../../core/incident-matcher';
import { CONFIG_DIR, REAL_CASES_DIR, SYNTHETIC_CASES_DIR } from '../../lib/paths';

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

function realCaseText(caseId: string): { text: string } {
  const file = listFiles(REAL_CASES_DIR).find((f) => path.basename(f, '.json') === caseId);
  if (!file) throw new Error(`fixture case ${caseId} not found`);
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { text: data.scenarios.map((s: { text: string }) => s.text).join('\n') };
}

describe('matchIncidentToCases', () => {
  test('ranks the source real case first for its own scenario text', async () => {
    const { text } = realCaseText('RC-A-001');
    const results = await matchIncidentToCases(text);
    expect(results[0]?.caseId).toBe('RC-A-001');
    expect(results[0]?.source).toBe('real_cases');
  });

  test('orders equal scores by case id and path (deterministic tie-breaker)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'matcher-'));
    try {
      const dirB = path.join(tmp, 'b');
      const dirA = path.join(tmp, 'a');
      fs.mkdirSync(dirB);
      fs.mkdirSync(dirA);
      const scenarios = [{ text: 'wire transfer urgency', triggers: [] }];
      fs.writeFileSync(path.join(dirB, 'x.json'), JSON.stringify({ case_id: 'X-2', scenarios }));
      fs.writeFileSync(path.join(dirA, 'y.json'), JSON.stringify({ case_id: 'X-1', scenarios }));
      const roots = [
        { source: 'real_cases' as const, dir: dirB },
        { source: 'synthetic_cases' as const, dir: dirA },
      ];
      const first = await matchIncidentToCases('wire transfer urgency', { roots, triggerWeights: {} });
      const second = await matchIncidentToCases('wire transfer urgency', { roots, triggerWeights: {} });
      expect(first.map((c) => c.caseId)).toEqual(['X-1', 'X-2']);
      expect(second).toEqual(first);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('never returns benign_cases entries', async () => {
    const { text } = realCaseText('RC-A-001');
    const results = await matchIncidentToCases(text);
    for (const c of results) {
      expect(['real_cases', 'synthetic_cases']).toContain(c.source);
      expect(c.relativePath).not.toMatch(/benign/i);
    }
  });

  test('is read-only: case files and config are unchanged after a run', async () => {
    const watched = [...listFiles(REAL_CASES_DIR), ...listFiles(SYNTHETIC_CASES_DIR), ...listFiles(CONFIG_DIR)];
    const before = digest(watched);
    await matchIncidentToCases(realCaseText('RC-M-001').text);
    expect(digest(watched)).toBe(before);
  });
});
