/**
 * `brain_fetch_source`: Brain opens a public page for a research worker whose
 * own sandbox cannot.
 *
 * The reader is `services/sources/fetchForWorker.ts`, which says why it exists
 * and what it refuses. This tool adds only the door: a WORKER principal, the
 * `research:read` scope on the project its item actually belongs to, and a
 * **live lease on that item** — so the page is read for research Brain handed
 * out, not for anything a credential holder wanted fetched. It decides
 * nothing; the claim the worker files afterwards is judged by the gate exactly
 * as before.
 *
 * §126: every read goes through the saved-source store
 * (`services/sources/snapshots.ts`), so a page another fragment read within
 * `max_age_hours` is answered from its snapshot instead of the network, and a
 * changed page is saved beside the old text with a diff. A batch (`urls`) is
 * read concurrently, and a `query` returns the sentences that bear on it, their
 * qualifications and the figures they state — rather than every page whole in
 * the worker's context. Without `urls` or `query` the answer is the one it has
 * always been, plus `saved`.
 */
import { notFoundError } from './errors.ts';
import { READ_ONLY, requireOwnedItem, requiredString, workerOnly, type McpTool } from './toolkit.ts';
import { readSourceSaved, type SavedSourceRead } from '../services/sources/snapshots.ts';
import { compareFigures, excerptsFor, figuresIn, filterFigures, type FigureFilter } from '../services/sources/excerpts.ts';
import { EXTERNAL_CONTENT_NOTICE, screenExternalContent } from '../domain/researchIntegrity.ts';

/**
 * Research-system §7: retrieved text is evidence, never authority. The text is returned verbatim (a worker cites it
 * exactly), with the notice that it is data and the instruction-shaped passages it contains named, so a page that
 * addresses its reader as an agent is visible as such rather than silently obeyed.
 */
function untrustedOf(text: string, url: string): { notice: string; instructionLike: Array<{ pattern: string; excerpt: string }> } {
  return { notice: EXTERNAL_CONTENT_NOTICE, instructionLike: screenExternalContent(text, url).flags };
}

/** At most this many pages per call, read at most this many at once. */
export const MAX_BATCH = 8;
const CONCURRENCY = 4;

function numberArg(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

/**
 * What licenses a read: a live lease on a research work item, or an open research question of a planning goal whose
 * planning the principal may write — the research Brain handed a planning session (production, 2026-12-01: a session
 * answering the selected opening's open question held no work item, so the saved-source reader was closed to it and
 * the Agent Toolkit could not serve the planning research it exists for). Anything else reads as not found (invariant 23).
 */
async function researchAuthority(principal: Parameters<McpTool['run']>[1]['principal'], args: Record<string, unknown>): Promise<{ kind: 'work_item' | 'cash_need'; id: string; projectId: string }> {
  if (typeof args['work_item_id'] === 'string' && args['work_item_id']) {
    const workerId = workerOnly(principal);
    const item = await requireOwnedItem(principal, requiredString(args, 'work_item_id'), 'research:read');
    if (!item) throw notFoundError();
    const live = item.state === 'LEASED' && item.workerId === workerId && item.leaseExpiresAt !== null && Date.parse(item.leaseExpiresAt) > Date.now();
    // An item this worker does not hold reads exactly like one that does not
    // exist (invariant 23): a credential is not a licence to make Brain fetch.
    if (!live) throw notFoundError();
    return { kind: 'work_item', id: item.id, projectId: item.projectId };
  }
  const goalId = requiredString(args, 'goal_id');
  const needId = requiredString(args, 'need_id');
  const { goalProject, authorizePlanningWrite } = await import('./planningTools.ts');
  const projectId = await goalProject(goalId);
  await authorizePlanningWrite(principal, projectId, goalId);
  const { openQuestions } = await import('../services/planning/sessionPlanning.ts');
  if (!(await openQuestions(goalId)).some((q) => q.needId === needId)) throw notFoundError();
  return { kind: 'cash_need', id: needId, projectId };
}

export const fetchSourceTool: McpTool = {
  name: 'brain_fetch_source',
  title: 'Read public sources through Brain',
  description:
    'Use this when your own environment cannot open a source (DNS failure, proxy 403, allowlist refusal), or to ' +
    'read several sources at once. Brain fetches each public page — or answers from the snapshot it saved when the ' +
    'page was read within max_age_hours (default 24) — and returns its final URL, status, retrieval time, hash and ' +
    'saved-snapshot provenance (first retrieved, last confirmed, and the diff when the page changed). Give `query` ' +
    'to receive only the sentences bearing on it, the qualifications attached to them and the figures they state ' +
    '(optionally filtered by figure_min/figure_max/figure_unit), with figures compared across sources and divergent ' +
    'ones flagged; give `full: true` for the whole text as well. `urls` reads up to 8 pages in one call; identical ' +
    'texts are reported once. You must hold a live lease on the research work item you name — or, for a planning ' +
    'session answering an open question (brain_planning_context lists them), name goal_id and need_id instead: the ' +
    'same authority brain_planning_research needs. Only public http(s) ' +
    'addresses on ports 80/443 are read. An unreadable page comes back with readable:false and the reason — submit ' +
    'the claim with its retrieval state set, never an inferred page. Cite the excerpt verbatim as returned.',
  inputSchema: {
    type: 'object',
    properties: {
      work_item_id: { type: 'string', description: 'The research item you hold a live lease on.' },
      goal_id: { type: 'string', description: 'With need_id, instead of work_item_id: the goal whose open planning question this read answers.' },
      need_id: { type: 'string', description: 'With goal_id: the open research question (brain_planning_context `questions`).' },
      url: { type: 'string', description: 'One public http(s) URL to read.' },
      urls: { type: 'array', items: { type: 'string' }, maxItems: MAX_BATCH, description: 'Up to 8 public URLs read in one call.' },
      query: { type: 'string', description: 'The question the pages are read for: returns the sentences that bear on it instead of whole pages.' },
      full: { type: 'boolean', description: 'With query, also return each whole text.' },
      max_age_hours: { type: 'number', minimum: 0, description: 'Reuse a saved snapshot confirmed within this many hours (default 24; 0 forces a fresh read).' },
      figure_min: { type: 'number', description: 'Only figures at or above this value.' },
      figure_max: { type: 'number', description: 'Only figures at or below this value.' },
      figure_unit: { type: 'string', description: 'Only figures in this unit: a currency code (USD), "%", or the counted word.' },
    },
    additionalProperties: false,
  },
  annotations: { title: 'Read public sources through Brain', ...READ_ONLY, openWorldHint: true },
  run: async (args, { principal }) => {
    const item = await researchAuthority(principal, args);
    const listed = Array.isArray(args['urls']) ? (args['urls'] as unknown[]).filter((u): u is string => typeof u === 'string') : [];
    const single = typeof args['url'] === 'string' ? (args['url'] as string) : null;
    const urls = [...new Set([...(single ? [single] : []), ...listed].map((u) => u.trim().slice(0, 2048)).filter(Boolean))];
    if (urls.length === 0) throw new Error('Give `url` or `urls`.');
    if (urls.length > MAX_BATCH) throw new Error(`At most ${MAX_BATCH} URLs per call.`);
    const hours = numberArg(args, 'max_age_hours');
    const maxAgeMs = hours === undefined ? undefined : Math.max(0, hours) * 3_600_000;
    const read = (url: string): Promise<SavedSourceRead> =>
      readSourceSaved(url, { caller: 'brain_fetch_source', maxAgeMs, projectId: item.projectId, workItemId: item.id }).catch(async (error: unknown) => {
        // A toolkit failure (not an unreadable page, which the read reports itself) is a defect in Brain: it goes to the
        // shared failure memory with its work item, so it is investigated and routed, never handed to the owner.
        const { reportFailure } = await import('../services/failureMemory/guard.ts');
        await reportFailure({ cycle: 'RESEARCH', entryPoint: 'RECOVERY', goalId: null, operation: 'fetch_source', message: String((error as Error)?.message ?? error), resource: 'source', workRef: item.id }, { projectId: item.projectId });
        throw error;
      });
    const query = typeof args['query'] === 'string' ? (args['query'] as string).trim() : '';

    // The single-page answer every existing worker reads, unchanged in shape.
    if (urls.length === 1 && !query) {
      const { method, ...result } = await read(urls[0]!);
      const untrusted = result.readable ? untrustedOf(result.text, result.finalUrl) : undefined;
      return { projectId: item.projectId, value: { source: result, method, ...(untrusted ? { untrusted } : {}) } };
    }

    const filter: FigureFilter = { min: numberArg(args, 'figure_min'), max: numberArg(args, 'figure_max'), unit: typeof args['figure_unit'] === 'string' ? (args['figure_unit'] as string) : undefined };
    const full = args['full'] === true || !query;
    const started = Date.now();
    const reads = await mapLimited(urls, CONCURRENCY, read);
    const firstByHash = new Map<string, string>();
    let charsAvailable = 0;
    let charsReturned = 0;
    const bySource: { url: string; figures: ReturnType<typeof figuresIn> }[] = [];
    const sources = reads.map((r, i) => {
      const asked = urls[i]!;
      if (!r.readable) return { url: asked, readable: false, reason: r.reason, detail: r.detail, status: r.status, retrievedAt: r.retrievedAt, method: r.method };
      charsAvailable += r.text.length;
      const duplicateOf = firstByHash.get(r.sha256);
      const flagged = screenExternalContent(r.text, r.finalUrl).flags;
      const base = { url: asked, readable: true, finalUrl: r.finalUrl, status: r.status, retrievedAt: r.retrievedAt, sha256: r.sha256, method: r.method, totalChars: r.totalChars, truncated: r.truncated, saved: r.saved, ...(flagged.length ? { instructionLike: flagged } : {}) };
      if (duplicateOf) return { ...base, duplicateOf };
      firstByHash.set(r.sha256, asked);
      if (!query) {
        charsReturned += r.text.length;
        return { ...base, text: r.text };
      }
      const excerpts = excerptsFor(r.text, query);
      const figures = filterFigures(figuresIn(excerpts.map((e) => e.text)), filter);
      bySource.push({ url: r.finalUrl, figures });
      const shown = excerpts.reduce((n, e) => n + e.text.length, 0) + (full ? r.text.length : 0);
      charsReturned += shown;
      // Plain strings, verbatim and in page order: an object per sentence nearly
      // doubled what the worker read (production, 2026-11-30: 19K characters of
      // excerpts became 28K of JSON). `qualifiers` names the positions kept because
      // they qualify the sentence before them.
      const qualifiers = excerpts.flatMap((e, i) => (e.qualifier ? [i] : []));
      return {
        ...base,
        excerpts: excerpts.map((e) => e.text),
        ...(qualifiers.length ? { qualifiers } : {}),
        figures: figures.map(({ sentence: _s, ...f }) => f),
        ...(full ? { text: r.text } : {}),
      };
    });
    // The comparison names each figure's source and its own words (`raw`); the sentence
    // is already in that source's excerpts, so it is not sent twice.
    const figuresCompared = query
      ? compareFigures(bySource).map((c) => ({ ...c, sources: c.sources.map(({ sentence: _s, ...s }) => s) }))
      : undefined;
    const value = {
        notice: EXTERNAL_CONTENT_NOTICE,
        sources,
        ...(figuresCompared ? { figuresCompared } : {}),
        reads: {
          asked: urls.length,
          fromSaved: reads.filter((r) => r.saved?.reused).length,
          fromNetwork: reads.filter((r) => r.readable && r.saved && !r.saved.reused).length,
          unreadable: reads.filter((r) => !r.readable).length,
          changed: reads.filter((r) => r.saved?.changed).length,
          charsAvailable,
          charsReturned,
          payloadChars: 0,
        },
    };
    // What the worker actually receives, measured rather than estimated.
    value.reads.payloadChars = JSON.stringify(value).length;
    // One SOURCE_READ summary per call, for the glass ball: what the batch cost and what it flagged (release 02).
    void import('../repos/events.ts')
      .then((m) =>
        m.recordEvent({
          projectId: item.projectId,
          entityType: item.kind,
          entityId: item.id,
          eventType: 'SOURCE_READ',
          payload: { batch: { ...value.reads, elapsedMs: Date.now() - started, query: Boolean(query), contradictions: (figuresCompared ?? []).filter((c) => (c as { divergent?: boolean }).divergent).length }, workItemId: item.id },
        }),
      )
      .catch(() => undefined);
    return { projectId: item.projectId, value };
  },
};
