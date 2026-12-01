/**
 * Saved sources (§126): the reader every research worker goes through.
 *
 * `readSource` (access.ts) decides *how* a public page is opened. This decides
 * *whether it needs opening*: a page Brain already read recently is answered
 * from its saved snapshot, the same URL asked for by several workers at once is
 * opened once, and a refresh that finds a different text saves it beside the
 * old one and says what changed. It is ordinary code, not a model: no reasoning
 * is spent deciding whether two reads are the same page.
 *
 * What a caller gets is still a `SourceFetch` — the free lane and
 * `brain_fetch_source` read it exactly as before — plus `saved`, which says
 * where the text came from: the snapshot id, when that text was first
 * retrieved, when Brain last confirmed it, and on a change the previous
 * snapshot and a diff excerpt.
 *
 * It never throws, and a failure to save never fails the read.
 */
import { readSource, type AccessDeps, type SourceRead } from './access.ts';
import type { SourceFetch } from './fetchForWorker.ts';
import { diffExcerpt } from '../feeds/watch.ts';
import { normalizeUrl } from '../research/sources.ts';
import { currentSnapshot, saveSnapshot } from '../../repos/sourceSnapshots.ts';
import type { SourceSnapshot } from '../../domain/types.ts';

/** How long a saved text answers without a refresh, unless the caller says otherwise. */
export const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface SavedInfo {
  snapshotId: string;
  /** True when no network read happened: the saved text answered. */
  reused: boolean;
  /** When Brain first retrieved this exact text. */
  firstRetrievedAt: string;
  /** When Brain last confirmed the page still says it. */
  lastCheckedAt: string;
  checkCount: number;
  /** True when this read found a different text than the one saved before. */
  changed: boolean;
  previous?: { snapshotId: string; retrievedAt: string; sha256: string; diff: string };
}

export type SavedSourceRead = SourceFetch & { method: string; saved: SavedInfo | null };

export interface SavedReadOptions {
  caller: string;
  /** A saved text older than this is refreshed. 0 forces a network read. */
  maxAgeMs?: number;
  projectId?: string | null;
  workItemId?: string | null;
  /** Injected for tests: the network reader. */
  read?: (url: string) => Promise<SourceRead>;
  deps?: AccessDeps;
  now?: () => number;
}

/** The identity of a URL for saving: fragment and tracking parameters dropped, host lower-cased. */
export function urlKeyOf(url: string): string | null {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return normalizeUrl(parsed);
  } catch {
    return null;
  }
}

function fromSnapshot(s: SourceSnapshot, info: SavedInfo): SavedSourceRead {
  return {
    readable: true,
    requestedUrl: s.requestedUrl,
    finalUrl: s.finalUrl,
    status: s.status ?? 200,
    contentType: s.contentType ?? 'text/plain',
    // The time Brain last saw the page say this — what a claim's retrieval date means.
    retrievedAt: info.lastCheckedAt,
    sha256: s.sha256,
    text: s.text,
    truncated: s.truncated,
    totalChars: s.totalChars,
    method: s.method,
    saved: info,
  };
}

/** Reads in flight in this process, by URL key: one network read however many workers ask. */
const inFlight = new Map<string, Promise<SavedSourceRead>>();

/** Counters since boot, for measuring what saving saves. */
export const savedReadStats = { reused: 0, joined: 0, fetched: 0, confirmed: 0, changed: 0, saveFailed: 0 };

export function resetSavedReadStats(): void {
  for (const key of Object.keys(savedReadStats) as (keyof typeof savedReadStats)[]) savedReadStats[key] = 0;
  inFlight.clear();
}

/**
 * One read, recorded against the project it was made for (a SOURCE_READ project event): whether the saved snapshot or
 * the network answered, and how much text. The research report counts reuse, network reads and characters from these
 * rows. Fire-and-forget: recording never delays or fails the read.
 */
function noteRead(options: SavedReadOptions, read: { urlKey: string; snapshotId: string | null; from: 'SAVED' | 'NETWORK' | 'UNREADABLE'; chars: number; changed: boolean; reason?: string | null }): void {
  if (!options.projectId) return;
  const projectId = options.projectId;
  void import('../../repos/events.ts')
    .then((m) => m.recordEvent({ projectId, entityType: 'source', entityId: read.snapshotId, eventType: 'SOURCE_READ', payload: { ...read, caller: options.caller, workItemId: options.workItemId ?? null } }))
    .catch(() => undefined);
}

/** Read one public source, from its saved snapshot when that is fresh enough. Never throws. */
export async function readSourceSaved(url: string, options: SavedReadOptions): Promise<SavedSourceRead> {
  const key = urlKeyOf(url);
  const read = options.read ?? ((u: string) => readSource(u, { ...(options.deps ?? {}), caller: options.caller }));
  if (!key) {
    const { attempts: _a, ...rest } = await read(url);
    return { ...rest, saved: null };
  }
  const now = (options.now ?? Date.now)();
  const maxAge = Math.max(0, options.maxAgeMs ?? DEFAULT_MAX_AGE_MS);
  const saved = await currentSnapshot(key).catch(() => null);
  if (saved && maxAge > 0 && now - Date.parse(saved.lastCheckedAt) <= maxAge) {
    savedReadStats.reused += 1;
    noteRead(options, { urlKey: key, snapshotId: saved.id, from: 'SAVED', chars: saved.text.length, changed: false });
    return fromSnapshot(saved, {
      snapshotId: saved.id,
      reused: true,
      firstRetrievedAt: saved.retrievedAt,
      lastCheckedAt: saved.lastCheckedAt,
      checkCount: saved.checkCount,
      changed: false,
    });
  }
  const pending = inFlight.get(key);
  if (pending) {
    savedReadStats.joined += 1;
    return pending;
  }
  const run = (async (): Promise<SavedSourceRead> => {
    savedReadStats.fetched += 1;
    const { attempts: _attempts, ...fresh } = await read(url);
    if (!fresh.readable) {
      noteRead(options, { urlKey: key, snapshotId: null, from: 'UNREADABLE', chars: 0, changed: false, reason: fresh.reason ?? null });
      return { ...fresh, saved: null };
    }
    try {
      const { snapshot, created, superseded } = await saveSnapshot({
        urlKey: key,
        requestedUrl: fresh.requestedUrl,
        finalUrl: fresh.finalUrl,
        status: fresh.status,
        contentType: fresh.contentType,
        sha256: fresh.sha256,
        text: fresh.text,
        truncated: fresh.truncated,
        totalChars: fresh.totalChars,
        method: fresh.method,
        retrievedAt: fresh.retrievedAt,
        caller: options.caller,
        projectId: options.projectId ?? null,
        workItemId: options.workItemId ?? null,
      });
      const previous = superseded ?? (saved && saved.sha256 !== fresh.sha256 ? saved : null);
      if (previous) savedReadStats.changed += 1;
      else if (!created) savedReadStats.confirmed += 1;
      noteRead(options, { urlKey: key, snapshotId: snapshot.id, from: 'NETWORK', chars: fresh.text.length, changed: Boolean(previous) });
      // A changed page moves what rested on it: claims judged, openings reopened, goals told (sources/changes.ts).
      if (previous) {
        const diff = diffExcerpt(previous.text, fresh.text, 1200);
        void import('./changes.ts')
          .then((m) => m.propagateSourceChange({ urlKey: key, previous: { snapshotId: previous.id, text: previous.text }, current: { snapshotId: snapshot.id, text: fresh.text }, diff }))
          .catch(() => undefined);
      }
      return {
        ...fresh,
        saved: {
          snapshotId: snapshot.id,
          reused: false,
          firstRetrievedAt: snapshot.retrievedAt,
          lastCheckedAt: snapshot.lastCheckedAt,
          checkCount: snapshot.checkCount,
          changed: Boolean(previous),
          ...(previous
            ? { previous: { snapshotId: previous.id, retrievedAt: previous.retrievedAt, sha256: previous.sha256, diff: diffExcerpt(previous.text, fresh.text, 1200) } }
            : {}),
        },
      };
    } catch (error) {
      savedReadStats.saveFailed += 1;
      // A save that fails is the toolkit failing, not the page: investigated in the shared failure memory.
      void import('../failureMemory/guard.ts')
        .then((g) => g.reportFailure({ cycle: 'RESEARCH', entryPoint: 'ACCEPTANCE', goalId: null, operation: 'source_snapshot_save', message: String((error as Error)?.message ?? error), classification: null, workRef: options.workItemId ?? null }))
        .catch(() => undefined);
      return { ...fresh, saved: null };
    }
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, run);
  return run;
}
