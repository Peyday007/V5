/**
 * What a changed saved source changes downstream (research-system release 02, item 12).
 *
 * `readSourceSaved` already keeps the prior version beside the new one and computes the diff (§126). This follows the
 * evidence chain one step further, entirely through rows Brain already keeps:
 *
 *   source snapshot (url_key) → research_claims citing that page → cash_card_facts built on those claims
 *   → the opportunities those facts belong to → the goals that plan on that project.
 *
 * Each dependent claim is judged mechanically against the new text: its quoted passage is still on the page → RETAINED
 * (nothing moves); its passage is gone → the claim is marked stale with the change named (the invalidation columns —
 * the claim, its figure and its source stay exactly as recorded, invariant 17), each opportunity resting on it is
 * reopened through the existing reconsideration queue, and every goal planning on that project is told through a
 * workstream event naming the claims, opportunities and plans affected. No model reads anything here.
 *
 * Never throws: a failure is investigated in the shared failure memory, and the read that triggered it is unaffected.
 */
import { getDb } from '../../db/database.ts';
import { recordEvent } from '../../repos/events.ts';
import { recordWorkstreamEvent } from '../../repos/register.ts';
import { urlKeyOf } from './snapshots.ts';

export interface ChangedSource {
  urlKey: string;
  previous: { snapshotId: string; text: string };
  current: { snapshotId: string; text: string };
  diff: string;
}

export interface ChangeImpact {
  urlKey: string;
  retained: string[];
  invalidated: string[];
  /** Claims whose quoted passage was not on the old page either: the change cannot be judged against it. */
  unjudged: string[];
  reopened: Array<{ projectId: string; opportunityId: string }>;
  goalsNotified: string[];
  plansAffected: Array<{ goalId: string; readingId: string; opportunityIds: string[] }>;
}

/** Whitespace- and case-insensitive containment: a passage is "still there" when its words are. */
export function passageIn(passage: string, text: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const p = norm(passage);
  return p.length >= 12 && norm(text).includes(p);
}

/** Judge one claim's passage against the old and new texts (pure). */
export function judgeClaimAgainstChange(passage: string | null, oldText: string, newText: string): 'RETAINED' | 'INVALIDATED' | 'UNJUDGED' {
  if (!passage || passage.trim().length < 12) return 'UNJUDGED';
  if (passageIn(passage, newText)) return 'RETAINED';
  return passageIn(passage, oldText) ? 'INVALIDATED' : 'UNJUDGED';
}

function hostOf(urlKey: string): string | null {
  try {
    return new URL(urlKey).host;
  } catch {
    return null;
  }
}

export async function propagateSourceChange(change: ChangedSource, now = new Date()): Promise<ChangeImpact | null> {
  const impact: ChangeImpact = { urlKey: change.urlKey, retained: [], invalidated: [], unjudged: [], reopened: [], goalsNotified: [], plansAffected: [] };
  try {
    const db = getDb();
    const host = hostOf(change.urlKey);
    if (!host) return impact;
    const candidates = await db.all<{ id: string; source_url: string | null; evidence_excerpt: string | null; claim: string; orchestration_id: string }>(
      `SELECT id, source_url, evidence_excerpt, claim, orchestration_id FROM research_claims WHERE source_url LIKE ? LIMIT 2000`,
      [`%${host}%`],
    );
    const dependent = candidates.filter((c) => c.source_url && urlKeyOf(c.source_url) === change.urlKey);
    if (dependent.length === 0) return impact;
    const at = now.toISOString();
    for (const c of dependent) {
      const verdict = judgeClaimAgainstChange(c.evidence_excerpt, change.previous.text, change.current.text);
      if (verdict === 'RETAINED') impact.retained.push(c.id);
      else if (verdict === 'UNJUDGED') impact.unjudged.push(c.id);
      else {
        impact.invalidated.push(c.id);
        await db.run(
          `UPDATE research_claims SET invalidated_by = COALESCE(invalidated_by, ?), invalidation_met_at = ?, invalidation_note = ?
            WHERE id = ? AND invalidation_met_at IS NULL`,
          [
            'the cited page changes and no longer states the quoted passage',
            at,
            `source changed: snapshot ${change.previous.snapshotId} → ${change.current.snapshotId}; the quoted passage is gone`,
            c.id,
          ],
        );
      }
    }
    // Opportunities whose card rests on an invalidated (or unjudgeable) claim are reopened; retained ones stand.
    const moved = [...impact.invalidated, ...impact.unjudged];
    if (moved.length > 0) {
      const facts = await db.all<{ project_id: string; opportunity_id: string; field: string; claim_id: string }>(
        `SELECT project_id, opportunity_id, field, claim_id FROM cash_card_facts WHERE claim_id IN (${moved.map(() => '?').join(',')})`,
        moved,
      );
      const { requestReconsideration } = await import('../../repos/cashReconsideration.ts');
      const seen = new Set<string>();
      for (const f of facts) {
        const key = `${f.project_id}|${f.opportunity_id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        // Idempotent per change: a second propagation of the same change finds the request already queued.
        const queued = await requestReconsideration({ projectId: f.project_id, opportunityId: f.opportunity_id, changeRef: `source-changed:${change.current.snapshotId}`, at })
          .then(() => true)
          .catch(() => false);
        if (queued) impact.reopened.push({ projectId: f.project_id, opportunityId: f.opportunity_id });
      }
    }
    // Every goal planning on a project with a dependent claim is told; a plan that chose a reopened opening is named.
    const projects = await db.all<{ project_id: string }>(
      `SELECT DISTINCT o.project_id FROM research_claims c JOIN research_orchestrations o ON o.id = c.orchestration_id WHERE c.id IN (${dependent.map(() => '?').join(',')})`,
      dependent.map((d) => d.id),
    );
    const reopenedIds = new Set(impact.reopened.map((r) => r.opportunityId));
    for (const { project_id: projectId } of projects) {
      await recordEvent({
        projectId,
        entityType: 'source',
        entityId: change.current.snapshotId,
        eventType: 'SAVED_SOURCE_CHANGED',
        payload: { urlKey: change.urlKey, previous: change.previous.snapshotId, current: change.current.snapshotId, diff: change.diff.slice(0, 1200), retained: impact.retained, invalidated: impact.invalidated, unjudged: impact.unjudged, reopened: impact.reopened },
      }).catch(() => undefined);
      const goals = await db.all<{ id: string }>(
        `SELECT id FROM workstreams WHERE target_project_id = ? AND archived_at IS NULL AND cancelled_at IS NULL`,
        [projectId],
      );
      for (const g of goals) {
        const reading = await db.get<{ id: string; forecast: string | null }>(
          `SELECT id, forecast FROM goal_plan_readings WHERE workstream_id = ? ORDER BY created_at DESC LIMIT 1`,
          [g.id],
        );
        const chosen = reading?.forecast ? chosenOf(reading.forecast) : [];
        const hit = chosen.filter((id) => reopenedIds.has(id));
        if (reading && hit.length) impact.plansAffected.push({ goalId: g.id, readingId: reading.id, opportunityIds: hit });
        await recordWorkstreamEvent({
          workstreamId: g.id,
          kind: 'RESEARCH_SOURCE_CHANGED',
          summary: `A saved source changed (${change.urlKey.slice(0, 120)}): ${impact.invalidated.length} claim(s) invalidated, ${impact.retained.length} retained, ${impact.reopened.length} opening(s) reopened${hit.length ? `; the current plan rests on ${hit.length} of them` : ''}`,
          detail: { previous: change.previous.snapshotId, current: change.current.snapshotId, diff: change.diff.slice(0, 1200), ...impact, planAffected: hit.length ? { readingId: reading!.id, opportunityIds: hit } : null },
          actorRef: 'brain:source-change',
        }).catch(() => undefined);
        impact.goalsNotified.push(g.id);
      }
    }
    return impact;
  } catch (error) {
    const { reportFailure } = await import('../failureMemory/guard.ts');
    await reportFailure({ cycle: 'RESEARCH', entryPoint: 'MONITORING', goalId: null, operation: 'source_change_propagation', message: String((error as Error)?.message ?? error), classification: null });
    return null;
  }
}

function chosenOf(forecast: string): string[] {
  try {
    const f = JSON.parse(forecast) as { acceptance?: { candidate?: { opportunityIds?: string[] } }; allocation?: { levels?: Array<{ id: string }> } };
    return [...(f.acceptance?.candidate?.opportunityIds ?? []), ...(f.allocation?.levels ?? []).map((l) => l.id)];
  } catch {
    return [];
  }
}
