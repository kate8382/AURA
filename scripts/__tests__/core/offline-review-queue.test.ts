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
import { logWarn } from '../../core/logger';

jest.mock('../../core/logger', () => ({ logWarn: jest.fn() }));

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

  test('truncates the evidence snippet by code points and rejects an empty key or a missing source', async () => {
    const record = await appendCandidateSignal({ candidateSignalId: 'k', runId: 'r', evidenceSnippet: 'x'.repeat(500) }, queue);
    expect(record.evidence_snippet).toHaveLength(200);
    const emoji = await appendCandidateSignal({ candidateSignalId: 'emoji', runId: 'r', evidenceSnippet: '😀'.repeat(250) }, queue);
    expect(Array.from(emoji.evidence_snippet!)).toHaveLength(200);
    expect(emoji.evidence_snippet).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    await expect(appendCandidateSignal({ candidateSignalId: '   ', runId: 'r' }, queue)).rejects.toThrow('must not be empty');
    expect(normalizeCandidateSignalId('\u0041\u030A')).toBe('\u00e5');
    await expect(appendCandidateSignal({ candidateSignalId: 'k' }, queue)).rejects.toThrow('source_case_id or run_id');
  });

  test('rejects raw (unnormalized) traversal into forbidden directories', () => {
    expect(() => resolveQueuePath(path.join(CONFIG_DIR, 'queue.jsonl'))).toThrow('must not be inside config');
    expect(() => resolveQueuePath('review-queue/../real_cases/q.jsonl')).toThrow('must not be inside real_cases');
    expect(() => resolveQueuePath('review-queue/../../' + path.basename(REPO_ROOT) + '/synthetic_cases/q.jsonl')).toThrow(
      'must not be inside synthetic_cases',
    );
    expect(() => resolveQueuePath('benign_cases/../benign_cases/q.jsonl')).toThrow('must not be inside benign_cases');
    expect(resolveQueuePath()).toBe(DEFAULT_QUEUE_PATH);
  });

  test('rejects a symlink inside a writable directory that points into a forbidden directory', () => {
    const link = path.join(tmp, 'link');
    fs.symlinkSync(CONFIG_DIR, link, 'junction');
    expect(() => resolveQueuePath(path.join(link, 'queue.jsonl'))).toThrow('must not be inside config');
  });

  test('a corrupt line does not block appends and the last valid record wins', async () => {
    fs.writeFileSync(queue, '{"candidate_signal_id": "a", broken\n');
    await appendCandidateSignal({ candidateSignalId: 'a', runId: 'run-1' }, queue);
    const latest = await readOfflineQueue(queue);
    expect(latest.get('a')).toMatchObject({ count: 1, run_id: 'run-1' });
    expect(fs.readFileSync(queue, 'utf8').trim().split('\n')).toHaveLength(2);
  });

  test('concurrent appends for the same key keep count and lines consistent', async () => {
    await Promise.all(Array.from({ length: 8 }, (_, i) => appendCandidateSignal({ candidateSignalId: 'race', runId: `run-${i}` }, queue)));
    const latest = await readOfflineQueue(queue);
    expect(latest.get('race')?.count).toBe(8);
    expect(fs.readFileSync(queue, 'utf8').trim().split('\n')).toHaveLength(8);
    expect(fs.existsSync(`${queue}.lock`)).toBe(false);
  });

  test('a lock left by a dead process is removed instead of blocking appends', async () => {
    fs.writeFileSync(`${queue}.lock`, JSON.stringify({ pid: 2147483646, createdAt: Date.now() }));
    const record = await appendCandidateSignal({ candidateSignalId: 'after-crash', runId: 'run-x' }, queue);
    expect(record.count).toBe(1);
    expect(fs.existsSync(`${queue}.lock`)).toBe(false);
  });

  test('a corrupt line is logged with its line number and the file name', async () => {
    fs.writeFileSync(queue, 'not json\n');
    await readOfflineQueue(queue);
    expect(logWarn).toHaveBeenCalledWith(expect.stringContaining('skipped a malformed line'), { file: queue, line: 1 });
  });

  test('does not change config, real_cases or synthetic_cases on append', async () => {
    const dirs = [CONFIG_DIR, REAL_CASES_DIR, SYNTHETIC_CASES_DIR];
    const before = digest(dirs);
    await appendCandidateSignal({ candidateSignalId: 'zz:new', sourceCaseId: 'CASE-9' }, queue);
    await appendCandidateSignal({ candidateSignalId: 'zz:new', sourceCaseId: 'CASE-9' }, queue);
    expect(digest(dirs)).toBe(before);
  });
});
