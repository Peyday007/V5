/**
 * Saved source snapshots (§126; migration 165 / pg 156).
 *
 * One row is one distinct text Brain read at one URL. The rules live in the
 * statements:
 *
 *  - **The same text is one row.** `(url_key, sha256)` is unique, so a second
 *    read that saw the same text only confirms the row (`last_checked_at`,
 *    `check_count`), and moves `last_checked_at` only forward (invariant 32).
 *  - **A changed text never overwrites.** It is a new row naming the one it
 *    supersedes; the older row is marked `superseded_at` and keeps its text, so
 *    a claim filed against it still resolves (invariant 17).
 *
 * Nothing here judges what a page says. The claim gate does that, as before.
 */
import { getDb } from '../db/database.ts';
import { newId, nowIso } from './util.ts';
import type { SourceSnapshot, SourceSnapshotRow } from '../domain/types.ts';

function map(row: SourceSnapshotRow): SourceSnapshot {
  return {
    id: row.id,
    urlKey: row.url_key,
    requestedUrl: row.requested_url,
    finalUrl: row.final_url,
    status: row.status === null ? null : Number(row.status),
    contentType: row.content_type,
    sha256: row.sha256,
    text: row.text,
    truncated: Number(row.truncated) === 1,
    totalChars: Number(row.total_chars),
    method: row.method,
    retrievedAt: row.retrieved_at,
    lastCheckedAt: row.last_checked_at,
    checkCount: Number(row.check_count),
    servedCount: Number(row.served_count ?? 0),
    supersedesId: row.supersedes_id,
    supersededAt: row.superseded_at,
    caller: row.caller,
    projectId: row.project_id,
    workItemId: row.work_item_id,
    createdAt: row.created_at,
  };
}

/** The current (not superseded) snapshot of a URL, or null when Brain never saved one. */
export async function currentSnapshot(urlKey: string): Promise<SourceSnapshot | null> {
  const rows = await getDb().all<SourceSnapshotRow>(
    'SELECT * FROM source_snapshots WHERE url_key = ? AND superseded_at IS NULL ORDER BY retrieved_at DESC, id DESC LIMIT 1',
    [urlKey],
  );
  return rows[0] ? map(rows[0]) : null;
}

/** Every snapshot of a URL, newest first: the page's own history. */
export async function snapshotHistory(urlKey: string, limit = 20): Promise<SourceSnapshot[]> {
  const rows = await getDb().all<SourceSnapshotRow>(
    'SELECT * FROM source_snapshots WHERE url_key = ? ORDER BY retrieved_at DESC, id DESC LIMIT ?',
    [urlKey, limit],
  );
  return rows.map(map);
}

export interface SnapshotInput {
  urlKey: string;
  requestedUrl: string;
  finalUrl: string;
  status: number | null;
  contentType: string | null;
  sha256: string;
  text: string;
  truncated: boolean;
  totalChars: number;
  method: string;
  retrievedAt: string;
  caller: string;
  projectId?: string | null;
  workItemId?: string | null;
}

/**
 * Save what one read saw. Returns the snapshot that now holds this text, and
 * whether this read created it (a new or changed page) or confirmed it.
 */
export async function saveSnapshot(input: SnapshotInput): Promise<{ snapshot: SourceSnapshot; created: boolean; superseded: SourceSnapshot | null }> {
  const db = getDb();
  const before = await currentSnapshot(input.urlKey);
  const id = newId('ssnap');
  const inserted = await db.run(
    `INSERT INTO source_snapshots
       (id, url_key, requested_url, final_url, status, content_type, sha256, text, truncated, total_chars,
        method, retrieved_at, last_checked_at, check_count, supersedes_id, superseded_at, caller,
        project_id, work_item_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
    [
      id,
      input.urlKey,
      input.requestedUrl.slice(0, 2048),
      input.finalUrl.slice(0, 2048),
      input.status,
      input.contentType,
      input.sha256,
      input.text,
      input.truncated ? 1 : 0,
      input.totalChars,
      input.method,
      input.retrievedAt,
      input.retrievedAt,
      before && before.sha256 !== input.sha256 ? before.id : null,
      input.caller.slice(0, 80),
      input.projectId ?? null,
      input.workItemId ?? null,
      nowIso(),
    ],
  );
  const created = inserted.changes === 1;
  if (!created) {
    // The same text again: confirm it, forward only. A text that came back after a
    // change becomes current again, because it is what the page now says.
    await db.run(
      `UPDATE source_snapshots
          SET last_checked_at = ?, check_count = check_count + 1, superseded_at = NULL
        WHERE url_key = ? AND sha256 = ? AND last_checked_at < ?`,
      [input.retrievedAt, input.urlKey, input.sha256, input.retrievedAt],
    );
  }
  const rows = await db.all<SourceSnapshotRow>('SELECT * FROM source_snapshots WHERE url_key = ? AND sha256 = ?', [input.urlKey, input.sha256]);
  const snapshot = rows[0] ? map(rows[0]) : null;
  if (!snapshot) throw new Error('The source snapshot disappeared immediately after being written.');
  // Every other current text of this URL is now history — only those read before this one.
  let superseded: SourceSnapshot | null = null;
  if (before && before.sha256 !== input.sha256) {
    const moved = await db.run(
      `UPDATE source_snapshots SET superseded_at = ?
        WHERE url_key = ? AND superseded_at IS NULL AND sha256 <> ? AND last_checked_at <= ?`,
      [input.retrievedAt, input.urlKey, input.sha256, input.retrievedAt],
    );
    if (moved.changes > 0) superseded = before;
  }
  return { snapshot, created, superseded };
}

/** One read answered from this snapshot without the network: counted, never fatal to the read. */
export async function noteServed(id: string): Promise<void> {
  await getDb().run('UPDATE source_snapshots SET served_count = served_count + 1 WHERE id = ?', [id]);
}
