import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import {
  appendCandidateSignal,
  readOfflineQueue,
  resolveQueuePath,
  normalizeCandidateSignalId,
  DEFAULT_QUEUE_PATH,
} from '../../core/offline-review-queue';
import { CONFIG_DIR, REAL_CASES_DIR, SYNTHETIC_CASES_DIR, REPO_ROOT } from '../../lib/paths';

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

function digest(dirs: string[]): string {
  const h = crypto.createHash('sha256');
  for (const dir of dirs) {
    for (const f of listFiles(dir)) {
      h.update(f);
      h.update(fs.readFileSync(f));
    }
  }
  return h.digest('hex');
}

describe('offline review queue', () => {
  let tmp: string;
  let queue: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-'));
    queue = path.join(tmp, 'offline-queue.jsonl');
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('appends a new candidate with count 1 and pending_review status', async () => {
    const record = await appendCandidateSignal({ candidateSignalId: ' New:Signal ', sourceCaseId: 'CASE-1', evidenceSnippet: 'text' }, queue);
    expect(record).toEqual({ candidate_signal_id: 'new:signal', source_case_id: 'CASE-1', evidence_snippet: 'text', count: 1, status: 'pending_review' });
    const lines = fs.readFileSync(queue, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual(record);
  });

  test('a repeated normalized key appends a line with count increased and keeps one authoritative key', async () => {
    await appendCandidateSignal({ candidateSignalId: 'Alpha', sourceCaseId: 'CASE-1' }, queue);
    await appendCandidateSignal({ candidateSignalId: 'alpha ', runId: 'run-2' }, queue);
    const latest = await readOfflineQueue(queue);
    expect(latest.size).toBe(1);
    expect(latest.get('alpha')).toEqual({ candidate_signal_id: 'alpha', source_case_id: 'CASE-1', run_id: 'run-2', count: 2, status: 'pending_review' });
    expect(fs.readFileSync(queue, 'utf8').trim().split('\n')).toHaveLength(2);
  });

  test('truncates the evidence snippet and rejects an empty key or a missing source', async () => {
    const record = await appendCandidateSignal({ candidateSignalId: 'k', runId: 'r', evidenceSnippet: 'x'.repeat(500) }, queue);
    expect(record.evidence_snippet).toHaveLength(200);
    await expect(appendCandidateSignal({ candidateSignalId: '   ', runId: 'r' }, queue)).rejects.toThrow('must not be empty');
    expect(normalizeCandidateSignalId('\u0041\u030A')).toBe('\u00e5');
    await expect(appendCandidateSignal({ candidateSignalId: 'k' }, queue)).rejects.toThrow('source_case_id or run_id');
  });

  test('rejects queue paths inside config and dataset directories, including traversal', () => {
    expect(() => resolveQueuePath(path.join(CONFIG_DIR, 'queue.jsonl'))).toThrow('must not be inside config');
    expect(() => resolveQueuePath(path.join(REAL_CASES_DIR, 'queue.jsonl'))).toThrow('must not be inside real_cases');
    expect(() => resolveQueuePath(path.join(SYNTHETIC_CASES_DIR, 'sub', '..', 'queue.jsonl'))).toThrow('must not be inside synthetic_cases');
    expect(() => resolveQueuePath(path.join(REPO_ROOT, 'benign_cases', 'q.jsonl'))).toThrow('must not be inside benign_cases');
    expect(resolveQueuePath()).toBe(DEFAULT_QUEUE_PATH);
  });

  test('does not change config, real_cases or synthetic_cases on append', async () => {
    const dirs = [CONFIG_DIR, REAL_CASES_DIR, SYNTHETIC_CASES_DIR];
    const before = digest(dirs);
    await appendCandidateSignal({ candidateSignalId: 'zz:new', sourceCaseId: 'CASE-9' }, queue);
    await appendCandidateSignal({ candidateSignalId: 'zz:new', sourceCaseId: 'CASE-9' }, queue);
    expect(digest(dirs)).toBe(before);
  });
});
