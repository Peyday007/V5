/**
 * Operational reporting of the actual execution system (coordinator release 02, §130; owner 2026-12-01).
 *
 * Confirmed defects, each pinned: a Hermes run that reached none of its Brain tools was recorded DONE; the report
 * printed a historical run summary and an old plan assessment as current; "Idle or constrained: none" sat beside idle
 * pools; "one more worker" was recommended from an empty registration table; pools lost their reason and age. And the
 * execution chain is classified only on evidence: busy, eligible-work starvation, no active path, stale leases.
 */
import { describe, expect, it } from 'vitest';
import { deriveExecution, deriveView, renderCoordinatorReport, EXISTING_OWNER_CADENCE, type ExecutionReadings, type CoordinatorReadings } from '../server/domain/coordinator.ts';
import { toolAccessFailure } from '../server/services/operator/run.ts';

const NOW = '2026-12-01T23:00:00.000Z';
const ago = (min: number) => new Date(Date.parse(NOW) - min * 60_000).toISOString();
const base = (over: Partial<ExecutionReadings> = {}): ExecutionReadings => ({ readAt: NOW, windowStart: ago(60), items: [], leases: [], workerNames: { w1: 'free-lane-a', w2: 'free-lane-b', r1: 'routine-7' }, serving: { revision: 'abc123def456', instanceId: 'proc_x', startedAt: ago(300), aliveAt: ago(0) }, ...over });
const q = (workType: string, n: number, availMin: number, extra: Partial<ExecutionReadings['items'][number]> = {}) => ({ workType, state: 'QUEUED' as const, workerId: null, n, oldestAvailableAt: ago(availMin), oldestCreatedAt: ago(availMin), lastHeartbeatAt: null, backoff: 0, exhausted: 0, staleLeases: 0, ...extra });
const lease = (workType: string, workerId: string, outcome: string, startMin: number, endMin: number) => ({ workType, workerId, outcome, claimedAt: ago(startMin), endedAt: ago(endMin), createdAt: ago(startMin + 5) });

describe('the execution chain is classified on evidence', () => {
  it('busy workers with waiting work are busy, not starved', () => {
    const e = deriveExecution(base({ items: [q('RESEARCH_FRAGMENT', 40, 180), { ...q('RESEARCH_FRAGMENT', 2, 0), state: 'LEASED', workerId: 'w1', lastHeartbeatAt: ago(1) }], leases: [lease('RESEARCH_FRAGMENT', 'w1', 'COMPLETED', 30, 10)] })).find((x) => x.objectiveClass === 'RESEARCH_SYSTEM')!;
    expect(e.waitingBecause).toMatch(/busy, not starved/);
    expect(e.activePaths).toEqual(['SERVER_WORKER']);
  });

  it('ready work beyond the dispatch expectation beside an idle server worker that does this work is starvation', () => {
    const r: CoordinatorReadings = { now: NOW, intents: [], goals: [], verdicts: [], failures: [], statusEvents: [], pools: [], routed: {}, resumptions: {}, missing: [], lastPassAt: null, notices: [], cadence: EXISTING_OWNER_CADENCE,
      execution: base({ items: [q('RESEARCH_VERIFY', 12, 240)], leases: [lease('RESEARCH_VERIFY', 'w2', 'COMPLETED', 50, 45)] }) };
    const view = deriveView(r);
    const f = view.findings.find((x) => x.code === 'EXECUTION_STARVATION')!;
    expect(f.objectiveClass).toBe('RESEARCH_SYSTEM');
    expect(f.owner).toBe('EXECUTION');
  });

  it('a large backlog within the dispatch expectation, or with no active path, is not a starvation', () => {
    const fresh = deriveExecution(base({ items: [q('RESEARCH_PLAN', 900, 20)] })).find((x) => x.objectiveClass === 'RESEARCH_SYSTEM')!;
    expect(fresh.waitingBecause).toMatch(/a backlog, not a starvation/);
    const noPath = deriveExecution(base({ items: [q('PLAN_REVIEW', 3, 300)] })).find((x) => x.objectiveClass === 'PLANNING_SYSTEM')!;
    expect(noPath.waitingBecause).toMatch(/no active executor/);
    expect(noPath.activePaths).toEqual([]);
  });

  it('backoff and exhausted work is not ready work, and a lease without a heartbeat is unknown, not running', () => {
    const e = deriveExecution(base({ items: [q('RESEARCH_FRAGMENT', 10, 30, { backoff: 4, exhausted: 3 }), { ...q('RESEARCH_FRAGMENT', 2, 0), state: 'LEASED', workerId: 'r1', lastHeartbeatAt: ago(40), staleLeases: 2 }] })).find((x) => x.objectiveClass === 'RESEARCH_SYSTEM')!;
    expect(e.ready).toBe(3);
    expect(e.staleLeases).toBe(2);
    const r: CoordinatorReadings = { now: NOW, intents: [], goals: [], verdicts: [], failures: [], statusEvents: [], pools: [], routed: {}, resumptions: {}, missing: [], lastPassAt: null, notices: [], cadence: EXISTING_OWNER_CADENCE, execution: base({ items: [{ ...q('RESEARCH_FRAGMENT', 2, 0), state: 'LEASED', workerId: 'r1', staleLeases: 2 }] }) };
    expect(deriveView(r).findings.map((x) => x.code)).toContain('STALE_LEASE');
  });

  it('the owner report names the serving process, the execution per glass ball, and what each pool counts', () => {
    const r: CoordinatorReadings = { now: NOW, intents: [], goals: [], verdicts: [], failures: [], statusEvents: [], pools: [{ pool: 'ROUTINES', idle: 12, waiting: 76 }], routed: {}, resumptions: {}, missing: [], lastPassAt: null, notices: [], cadence: EXISTING_OWNER_CADENCE,
      execution: base({ leases: [lease('RESEARCH_FRAGMENT', 'w1', 'COMPLETED', 30, 10)] }),
      operatorRuns: [{ id: 'opr_a', state: 'DONE', startedAt: ago(50), reachedTools: false, error: null }, { id: 'opr_b', state: 'DONE', startedAt: ago(20), reachedTools: true, error: null }] };
    const view = deriveView(r);
    const { text } = renderCoordinatorReport(view, { prev: null, cadence: EXISTING_OWNER_CADENCE, periodEnd: NOW, deliveryLine: null, serving: r.execution!.serving, pools: r.pools, poolsAge: 'test', executionWindowMin: 60 });
    expect(text).toMatch(/Serving: revision abc123def456, Brain process proc_x/);
    expect(text).toMatch(/free-lane-a \(server worker in the Brain process\): 0 leased/);
    expect(text).toMatch(/ROUTINES: Claude routines \(cloud sessions; leased bins \/ configured fleet target\)/);
    expect(view.findings.find((x) => x.code === 'OPERATOR_TOOLS_UNAVAILABLE')!.detail).toMatch(/1 of 2 recent Hermes run/);
  });
});

describe('the operator', () => {
  it('a run that reached none of its Brain tools is a failed run with its reason, never DONE', () => {
    const why = toolAccessFailure({ toolCalls: [{ tool: 'memory', ok: false }], error: null, preflight: 'HTTP 200 in 179 ms', mcpLog: ['MCP server brain: connection timed out'] });
    expect(why).toMatch(/reached none of its Brain operator tools \(called only memory\); preflight: HTTP 200 in 179 ms; Hermes MCP log: MCP server brain/);
    expect(toolAccessFailure({ toolCalls: [{ tool: 'mcp__brain__brain_operator_goals', ok: true }], error: null })).toBeNull();
  });
});
