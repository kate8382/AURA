import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';
import { logWarn } from './logger';
import { REPO_ROOT, CONFIG_DIR, REAL_CASES_DIR, SYNTHETIC_CASES_DIR } from '../lib/paths';

export const DEFAULT_QUEUE_PATH = path.join(REPO_ROOT, 'review-queue', 'offline-queue.jsonl');

const FORBIDDEN_DIRS = [
  CONFIG_DIR,
  REAL_CASES_DIR,
  SYNTHETIC_CASES_DIR,
  path.join(REPO_ROOT, 'benign_cases'),
  path.join(REPO_ROOT, 'direct_cases'),
];

const MAX_SNIPPET_LENGTH = 200;
const QUEUE_STATUSES = ['pending_review', 'approved', 'rejected'] as const;

export type QueueStatus = (typeof QUEUE_STATUSES)[number];

export interface OfflineQueueRecord {
  candidate_signal_id: string;
  source_case_id?: string;
  run_id?: string;
  evidence_snippet?: string;
  count: number;
  status: QueueStatus;
}

export interface CandidateSignalInput {
  candidateSignalId: string;
  sourceCaseId?: string;
  runId?: string;
  evidenceSnippet?: string;
}

function isInside(dir: string, target: string): boolean {
  const rel = path.relative(dir, target);
  if (rel === '') return true;
  const escapes = rel === '..' || rel.startsWith(`..${path.sep}`);
  return !escapes && !path.isAbsolute(rel);
}

/**
 * Returns the real path of the longest existing prefix of `p`, with the missing tail appended.
 * Rejects dangling symlinks, because writing through them would create files at their target.
 */
function realpathOrAncestor(p: string): string {
  let current = p;
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(fsSync.realpathSync(current), ...tail.reverse());
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      if (isDanglingSymlink(current)) throw new Error(`Offline review queue path is a dangling symlink: ${p}`);
      const parent = path.dirname(current);
      if (parent === current) return p;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

function isDanglingSymlink(p: string): boolean {
  try {
    return fsSync.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Resolves the queue file path and rejects any location inside datasets or config.
 * Symlinks are resolved before the check, so a link inside review-queue/ cannot point into a forbidden directory.
 * The check is case-insensitive on Windows, where paths are not case-sensitive.
 */
export function resolveQueuePath(queuePath: string = DEFAULT_QUEUE_PATH): string {
  const resolved = path.resolve(REPO_ROOT, queuePath);
  const comparable = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const real = comparable(realpathOrAncestor(resolved));
  for (const dir of FORBIDDEN_DIRS) {
    if (isInside(comparable(realpathOrAncestor(dir)), real)) {
      throw new Error(`Offline review queue path must not be inside ${path.relative(REPO_ROOT, dir)}: ${resolved}`);
    }
  }
  return resolved;
}

/** Trims, NFC-normalizes and lowercases a signal key. Throws on an empty key. */
export function normalizeCandidateSignalId(raw: string): string {
  const key = raw.normalize('NFC').trim().toLowerCase();
  if (key === '') throw new Error('candidate_signal_id must not be empty');
  return key;
}

function isRecord(value: unknown): value is OfflineQueueRecord {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.candidate_signal_id === 'string' &&
    typeof r.count === 'number' &&
    Number.isInteger(r.count) &&
    r.count >= 1 &&
    (QUEUE_STATUSES as readonly string[]).includes(r.status as string) &&
    (r.source_case_id === undefined || typeof r.source_case_id === 'string') &&
    (r.run_id === undefined || typeof r.run_id === 'string') &&
    (r.evidence_snippet === undefined || typeof r.evidence_snippet === 'string')
  );
}

interface LoadedQueue {
  latest: Map<string, OfflineQueueRecord>;
  needsNewline: boolean;
}

/**
 * Loads the queue; the last valid record for each key is authoritative.
 * Corrupt or malformed lines are skipped, so one bad line never blocks the queue.
 */
async function loadQueue(file: string): Promise<LoadedQueue> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { latest: new Map(), needsNewline: false };
    throw err;
  }
  const latest = new Map<string, OfflineQueueRecord>();
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (trimmed === '') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parsed = undefined;
    }
    if (isRecord(parsed)) {
      latest.set(parsed.candidate_signal_id, parsed);
      return;
    }
    logWarn('offline review queue: skipped a malformed line; count for its key may be incomplete', {
      file,
      line: index + 1,
    });
  });
  // A partial last line (for example after a crash) must not be glued to the next record.
  return { latest, needsNewline: text.length > 0 && !text.endsWith('\n') };
}

/** Reads the queue; the last valid record for each key is authoritative. A missing file is an empty queue. */
export async function readOfflineQueue(queuePath?: string): Promise<Map<string, OfflineQueueRecord>> {
  return (await loadQueue(resolveQueuePath(queuePath))).latest;
}

const LOCK_TIMEOUT_MS = 5000;
const LOCK_STALE_MS = 10000;
const LOCK_RETRY_MS = 20;

interface LockOwner {
  pid: number;
  createdAt: number;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * A lock is stale when its owner process is gone, or when it is older than LOCK_STALE_MS.
 * Owner metadata (pid and creation time) is read from the lock file; the file mtime is the fallback.
 * Returns false if the lock disappeared meanwhile, so the caller simply retries.
 */
async function isStaleLock(lockPath: string): Promise<boolean> {
  let text: string;
  let mtimeMs: number;
  try {
    text = await fs.readFile(lockPath, 'utf8');
    mtimeMs = (await fs.stat(lockPath)).mtimeMs;
  } catch {
    return false;
  }
  let owner: LockOwner | undefined;
  try {
    const parsed = JSON.parse(text) as Partial<LockOwner>;
    if (typeof parsed.pid === 'number' && typeof parsed.createdAt === 'number') {
      owner = { pid: parsed.pid, createdAt: parsed.createdAt };
    }
  } catch {
    owner = undefined;
  }
  if (owner && !isProcessAlive(owner.pid)) return true;
  return Date.now() - (owner?.createdAt ?? mtimeMs) > LOCK_STALE_MS;
}

/**
 * Removes a stale lock without racing another remover: the lock is first renamed to a unique name,
 * re-checked there, and restored with `link` if it turns out to be a live lock.
 */
async function removeStaleLock(lockPath: string): Promise<void> {
  const claimed = `${lockPath}.stale-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    await fs.rename(lockPath, claimed);
  } catch {
    return;
  }
  if (await isStaleLock(claimed)) {
    await fs.unlink(claimed).catch(() => undefined);
    return;
  }
  try {
    await fs.link(claimed, lockPath);
  } catch {
    // best-effort: another process already holds the lock path, so the claimed file is dropped below.
  }
  await fs.unlink(claimed).catch(() => undefined);
}

/** Cross-process lock based on an exclusive lock file next to the queue. */
async function withFileLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const lockPath = `${file}.lock`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let handle: fs.FileHandle;
  for (;;) {
    try {
      handle = await fs.open(lockPath, 'wx');
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (await isStaleLock(lockPath)) await removeStaleLock(lockPath);
      if (Date.now() > deadline) throw new Error(`Timed out waiting for offline review queue lock: ${lockPath}`);
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
  }
  const ownerText = JSON.stringify({ pid: process.pid, createdAt: Date.now() });
  try {
    await handle.writeFile(ownerText, 'utf8');
  } catch (err) {
    await handle.close().catch(() => undefined);
    await fs.unlink(lockPath).catch(() => undefined);
    throw err;
  }
  await handle.close();
  try {
    return await fn();
  } finally {
    // Remove the lock only if it is still ours (it may have been taken over as stale).
    const current = await fs.readFile(lockPath, 'utf8').catch(() => undefined);
    if (current === ownerText) await fs.unlink(lockPath).catch(() => undefined);
  }
}

/** Truncates by code points so that a surrogate pair is never split. */
function truncateCodePoints(text: string, maxLength: number): string {
  return Array.from(text).slice(0, maxLength).join('');
}

/**
 * Appends one record for a candidate signal. A repeated key gets a new line with `count` + 1.
 * The runtime only writes `pending_review`; other statuses are set by reviewers in a manual PR.
 */
export async function appendCandidateSignal(
  input: CandidateSignalInput,
  queuePath?: string,
): Promise<OfflineQueueRecord> {
  const file = resolveQueuePath(queuePath);
  if (!input.sourceCaseId && !input.runId) {
    throw new Error('candidate signal requires source_case_id or run_id');
  }
  const key = normalizeCandidateSignalId(input.candidateSignalId);
  await fs.mkdir(path.dirname(file), { recursive: true });

  return withFileLock(file, async () => {
    const { latest, needsNewline } = await loadQueue(file);
    const previous = latest.get(key);
    const snippet = input.evidenceSnippet ?? previous?.evidence_snippet;

    const record: OfflineQueueRecord = {
      candidate_signal_id: key,
      count: (previous?.count ?? 0) + 1,
      status: 'pending_review',
    };
    const sourceCaseId = input.sourceCaseId ?? previous?.source_case_id;
    const runId = input.runId ?? previous?.run_id;
    if (sourceCaseId) record.source_case_id = sourceCaseId;
    if (runId) record.run_id = runId;
    if (snippet) {
      record.evidence_snippet = truncateCodePoints(snippet.replace(/\s+/g, ' ').trim(), MAX_SNIPPET_LENGTH);
    }

    await fs.appendFile(file, `${needsNewline ? '\n' : ''}${JSON.stringify(record)}\n`, 'utf8');
    return record;
  });
}
