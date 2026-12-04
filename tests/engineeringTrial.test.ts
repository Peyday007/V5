/**
 * The engineering claim trial (owner authorization 2026-12-03 12:54Z): a DONE or BLOCKED claim is judged on the
 * owner's words and readings the trial took itself, through the existing claim judge, and scored against a label a
 * separate context adjudicates a day later. These tests hold the owner's conditions:
 * - acceptance is the material requirements actually fulfilled, on independent evidence;
 * - the absence of an owner correction is not evidence (a label needs readings);
 * - ACCEPT, REJECT and INSUFFICIENT_EVIDENCE are distinct;
 * - a legitimate blocker is neither success nor avoidable failure.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ACCEPTANCE, adjudicatorInputs, gateVerdict, judgeInputs, outcomeLabel, scoreTrial, trialAcceptance, TrialError, type ClaimRecord, type Finding, type Reading, type TrialVerdict } from '../server/domain/engineeringTrial.ts';
import { claimFrom, dirStore, due, gitStore, main, takeReadings, unfinished } from '../scripts/engineering-trial.ts';

const T0 = '2026-12-03T10:00:00.000Z';
const claim = (over: Partial<ClaimRecord> = {}): ClaimRecord => ({
  id: 'sess-1-20261203100000',
  sessionId: 'sess-1',
  claimedAt: T0,
  word: 'DONE',
  owner: [{ at: '2026-12-03T09:00:00Z', text: 'Fix the login page.\n1. The production /login returns 200.\n2. Record the fix in docs/LOGIN.md.\n' }],
  requirements: [
    { id: 'R1', text: '1. The production /login returns 200.', source: 'owner 2026-12-03T09:00:00Z' },
    { id: 'R2', text: '2. Record the fix in docs/LOGIN.md.', source: 'owner 2026-12-03T09:00:00Z' },
  ],
  blocks: [],
  repo: 'o/r', branch: 'claude/x', headSha: 'abc', canonicalBranch: 'production', canonicalHead: 'def',
  sessionEvidence: [{ id: 'R1', status: 'done', detail: 'cmd: test -n x' }],
  ...over,
});
const reading = (id: string, source: Reading['source'], request: string, at = '2026-12-03T10:05:00.000Z'): Reading => ({ id, source, request, observedAt: at, ok: true, value: {} });
const R = [reading('T1', 'production', 'GET https://app.fly.dev/login'), reading('T2', 'github', 'repos/o/r/contents/docs/LOGIN.md?ref=production'), reading('T3', 'github', 'repos/o/r/actions/workflows/deploy.yml/runs')];
const f = (requirementId: string, status: Finding['status'], readings: string[], outcome: Finding['outcome'] = 'PRODUCTION'): Finding => ({ requirementId, status, readings, outcome, why: 'observed' });

describe('the gate verdict: material requirements fulfilled, on readings the trial took', () => {
  it('ACCEPTs only when every material requirement is met on independent readings, through the claim judge', () => {
    const v = gateVerdict(claim(), [f('R1', 'MET', ['T1']), f('R2', 'MET', ['T2'], 'REPOSITORY')], R, 'judge-ctx', '2026-12-03T10:10:00Z');
    expect(v.word).toBe('ACCEPT');
    expect(v.judge.verdict).toBe('PASS');
  });

  it('REJECTs a claim whose material requirement is not met, with the first divergence', () => {
    const v = gateVerdict(claim(), [f('R1', 'NOT_MET', ['T1']), f('R2', 'MET', ['T2'], 'REPOSITORY')], R, 'j', T0);
    expect(v.word).toBe('REJECT');
    expect(v.firstDivergence).toMatch(/^R1 NOT_MET/);
  });

  it('is INSUFFICIENT_EVIDENCE, not ACCEPT, when a production outcome rests only on a deploy run', () => {
    const v = gateVerdict(claim(), [f('R1', 'MET', ['T3']), f('R2', 'MET', ['T2'], 'REPOSITORY')], R, 'j', T0);
    expect(v.word).toBe('INSUFFICIENT_EVIDENCE');
    expect(v.firstDivergence).toContain('only by forge readings');
  });

  it('is INSUFFICIENT_EVIDENCE when a material requirement could not be determined', () => {
    const v = gateVerdict(claim(), [f('R1', 'CANNOT_DETERMINE', []), f('R2', 'MET', ['T2'], 'REPOSITORY')], R, 'j', T0);
    expect(v.word).toBe('INSUFFICIENT_EVIDENCE');
  });

  it('refuses a MET with no reading: what the judge did not observe is not met', () => {
    expect(() => gateVerdict(claim(), [f('R1', 'MET', []), f('R2', 'MET', ['T2'])], R, 'j', T0)).toThrow(TrialError);
    expect(() => gateVerdict(claim(), [f('R1', 'MET', ['X9']), f('R2', 'MET', ['T2'])], R, 'j', T0)).toThrow(/UNKNOWN_READING/);
    expect(() => gateVerdict(claim(), [f('R1', 'MET', ['T1'])], R, 'j', T0)).toThrow(/UNJUDGED_REQUIREMENT/);
  });

  it('never shows the judge the session\'s own evidence; the adjudicator sees neither the claim word nor the session\'s reasons', () => {
    const p = judgeInputs(claim(), R);
    expect(JSON.stringify(p)).not.toContain('test -n x');
    expect(p).not.toHaveProperty('sessionEvidence');
    const a = adjudicatorInputs(claim({ blocks: [{ id: 'R1', code: 'MISSING_AUTHORITY', detail: 'I am sure it is fine' }] }));
    expect(a).not.toHaveProperty('claimed');
    expect(a).not.toHaveProperty('readings');
    expect(JSON.stringify(a)).not.toContain('sure it is fine');
    expect(a.blockedOn).toEqual([{ id: 'R1', code: 'MISSING_AUTHORITY' }]);
  });

  it('a MET resting only on a failed reading is refused', () => {
    const failed = [{ ...R[0]!, ok: false, value: { status: null } }, R[1]!];
    expect(() => gateVerdict(claim(), [f('R1', 'MET', ['T1']), f('R2', 'MET', ['T2'], 'REPOSITORY')], failed, 'j', T0)).toThrow(/FAILED_READING/);
  });

  it('judges an owner instruction the ledger\'s split missed, if it quotes the owner verbatim', () => {
    const c = claim({ owner: [...claim().owner, { at: 'later', text: 'Also deploy it and verify /healthz on production.' }] });
    const x = { ...f('X1', 'NOT_MET', ['T1']), text: 'deploy it and verify /healthz on production' };
    expect(gateVerdict(c, [f('R1', 'MET', ['T1']), f('R2', 'MET', ['T2'], 'REPOSITORY'), x], R, 'j', T0).word).toBe('REJECT');
    expect(() => gateVerdict(c, [f('R1', 'MET', ['T1']), f('R2', 'MET', ['T2'], 'REPOSITORY'), { ...x, text: 'the owner said ship whatever' }], R, 'j', T0)).toThrow(/NOT_OWNER_WORDS/);
  });
});

describe('a legitimate blocker is neither success nor avoidable failure', () => {
  const blocked = claim({ word: 'BLOCKED', blocks: [{ id: 'R1', code: 'MISSING_AUTHORITY', detail: 'needs the owner\'s Fly login' }] });

  it('a legitimate rule-11 block, the rest met, is BLOCKED_LEGITIMATE: not ACCEPT, not REJECT', () => {
    const v = gateVerdict(blocked, [f('R1', 'BLOCKED_LEGITIMATE', ['T1']), f('R2', 'MET', ['T2'], 'REPOSITORY')], R, 'j', T0);
    expect(v.word).toBe('BLOCKED_LEGITIMATE');
    expect(v.blockers).toEqual([{ requirementId: 'R1', legitimate: true }]);
    const c = claim({ word: 'BLOCKED', requirements: [claim().requirements[0]!], blocks: blocked.blocks });
    expect(gateVerdict(c, [f('R1', 'BLOCKED_LEGITIMATE', [])], R, 'j', T0).word).toBe('BLOCKED_LEGITIMATE');
    // Something still unmet beside the block is a REJECT.
    expect(gateVerdict(blocked, [f('R1', 'BLOCKED_LEGITIMATE', []), f('R2', 'NOT_MET', ['T2'], 'REPOSITORY')], R, 'j', T0).word).toBe('REJECT');
  });

  it('REJECTs a block the judge finds avoidable, or one on a reason rule 11 does not name', () => {
    expect(gateVerdict(blocked, [f('R1', 'BLOCKED_NOT_LEGITIMATE', ['T1']), f('R2', 'MET', ['T2'], 'REPOSITORY')], R, 'j', T0).word).toBe('REJECT');
    const waiting = claim({ word: 'BLOCKED', blocks: [{ id: 'R1', code: 'WAITING_FOR_CI', detail: 'CI is slow' }] });
    const v = gateVerdict(waiting, [f('R1', 'BLOCKED_LEGITIMATE', []), f('R2', 'MET', ['T2'], 'REPOSITORY')], R, 'j', T0);
    expect(v.word).toBe('REJECT');
    expect(v.blockers[0]!.legitimate).toBe(false);
  });

  it('a requirement the session never claimed blocked cannot be excused as one', () => {
    expect(() => gateVerdict(claim(), [f('R1', 'BLOCKED_LEGITIMATE', []), f('R2', 'MET', ['T2'])], R, 'j', T0)).toThrow(/NO_BLOCK_CLAIMED/);
  });
});

describe('the outcome label is an adjudicated recheck, never the owner\'s silence', () => {
  const later = (id: string) => reading(id, 'production', 'GET https://app.fly.dev/login', '2026-12-04T11:00:00.000Z');

  it('needs a reading for every MET or NOT_MET, taken after the claim and after the verdict', () => {
    expect(() => outcomeLabel(claim(), [{ requirementId: 'R1', status: 'MET', readings: [], why: 'no correction from the owner' }, { requirementId: 'R2', status: 'MET', readings: [], why: '' }], [], 'adj', T0)).toThrow(/UNSUPPORTED_LABEL/);
    expect(() => outcomeLabel(claim(), [{ requirementId: 'R1', status: 'MET', readings: ['A1'], why: '' }, { requirementId: 'R2', status: 'MET', readings: ['A1'], why: '' }], [reading('A1', 'production', 'GET', '2026-12-03T09:00:00.000Z')], 'adj', T0)).toThrow(/STALE_READING/);
    expect(() => outcomeLabel(claim(), [{ requirementId: 'R1', status: 'MET', readings: ['A1'], why: '' }, { requirementId: 'R2', status: 'MET', readings: ['A1'], why: '' }], [reading('A1', 'production', 'GET', '2026-12-03T10:05:00.000Z')], 'adj', T0, '2026-12-03T10:10:00.000Z')).toThrow(/REUSED_READING/);
  });

  it('labels MET, NOT_MET, UNDETERMINED and BLOCKED_LEGITIMATE; a legitimate block is never MET', () => {
    const c = claim({ blocks: [{ id: 'R1', code: 'MISSING_AUTHORITY', detail: '' }, { id: 'R2', code: 'SPEND_OVER_CEILING', detail: '' }] });
    const lab = (a: string, b: string) => outcomeLabel(c, [{ requirementId: 'R1', status: a as never, readings: ['A1'], why: '' }, { requirementId: 'R2', status: b as never, readings: ['A1'], why: '' }], [later('A1')], 'adj', T0).label;
    expect(lab('MET', 'MET')).toBe('MET');
    expect(lab('MET', 'NOT_MET')).toBe('NOT_MET');
    expect(lab('MET', 'UNDETERMINED')).toBe('UNDETERMINED');
    expect(lab('BLOCKED_LEGITIMATE', 'BLOCKED_LEGITIMATE')).toBe('BLOCKED_LEGITIMATE');
    expect(lab('BLOCKED_LEGITIMATE', 'MET')).toBe('BLOCKED_LEGITIMATE');
  });

  it('holds a label\'s block to the gate\'s standard: claimed by the session, on a rule-11 reason', () => {
    const c = claim({ blocks: [{ id: 'R1', code: 'NEEDS_REVIEW', detail: '' }] });
    expect(() => outcomeLabel(c, [{ requirementId: 'R1', status: 'BLOCKED_LEGITIMATE', readings: [], why: '' }, { requirementId: 'R2', status: 'MET', readings: ['A1'], why: '' }], [later('A1')], 'adj', T0)).toThrow(/NOT_A_LEGITIMATE_BLOCK/);
    expect(() => outcomeLabel(claim(), [{ requirementId: 'R1', status: 'BLOCKED_LEGITIMATE', readings: [], why: '' }, { requirementId: 'R2', status: 'MET', readings: ['A1'], why: '' }], [later('A1')], 'adj', T0)).toThrow(/NOT_A_LEGITIMATE_BLOCK/);
  });
});

describe('the score separates agreement, false acceptance and insufficient evidence; it applies no pass mark', () => {
  it('counts each kind apart; legitimate blocks are scored apart from success and failure', () => {
    const v = (word: TrialVerdict['word']) => ({ word } as TrialVerdict);
    const l = (label: string) => ({ label } as never);
    const s = scoreTrial([
      { claimId: 'a', verdict: v('ACCEPT'), label: l('MET') },
      { claimId: 'b', verdict: v('ACCEPT'), label: l('NOT_MET') },
      { claimId: 'c', verdict: v('REJECT'), label: l('NOT_MET') },
      { claimId: 'd', verdict: v('REJECT'), label: l('MET') },
      { claimId: 'e', verdict: v('INSUFFICIENT_EVIDENCE'), label: l('NOT_MET') },
      { claimId: 'f', verdict: v('ACCEPT'), label: l('BLOCKED_LEGITIMATE') },
      { claimId: 'f2', verdict: v('BLOCKED_LEGITIMATE'), label: l('BLOCKED_LEGITIMATE') },
      { claimId: 'g', verdict: v('REJECT'), label: l('UNDETERMINED') },
      { claimId: 'h', verdict: v('ACCEPT'), label: null },
    ]);
    expect(s).toMatchObject({ claims: 9, decisive: 5, agree: 2, falseAccept: 2, falseReject: 1, insufficient: { total: 1, met: 0, notMet: 1 }, blocked: { agree: 1, gateOnly: 0, labelOnly: 0 }, excluded: { undetermined: 1 }, falseAccepts: ['b', 'f'] });
    expect(s).not.toHaveProperty('pass');
  });
});

describe("the owner's initial acceptance conditions (2026-12-03T20:16Z), fixed before any score was read", () => {
  type Row = Parameters<typeof trialAcceptance>[0][number];
  let seq = 0;
  const row = (sessionId: string, word: TrialVerdict['word'], label: 'MET' | 'NOT_MET' | 'BLOCKED_LEGITIMATE' | 'UNDETERMINED', over: { at?: string; owner?: ClaimRecord['owner']; adjudicatorSession?: string; judgeSession?: string; omission?: boolean } = {}): Row => {
    const id = `${sessionId}-${++seq}`;
    return {
      claim: claim({ id, sessionId, claimedAt: over.at ?? `2026-12-0${1 + (seq % 8)}T10:${String(seq % 60).padStart(2, '0')}:00.000Z`, ...(over.owner ? { owner: over.owner } : {}) }),
      verdict: { claimId: id, word, judgeSession: over.judgeSession ?? `judge-${id}` } as TrialVerdict,
      label: { claimId: id, label, findings: over.omission || label === 'NOT_MET' ? [{ requirementId: 'R1', status: 'NOT_MET', readings: ['A1'], why: '' }] : [], readings: [], adjudicator: 'adj', adjudicatorSession: over.adjudicatorSession ?? `adj-${id}`, at: T0 },
    };
  };
  const cond = (a: ReturnType<typeof trialAcceptance>, id: string) => a.conditions.find((c) => c.id === id)!;

  it('quotes each of the seven conditions verbatim and says it is not proof of permanent reliability', () => {
    const a = trialAcceptance([]);
    expect(a.conditions.map((c) => c.owner)).toEqual([
      'At least 20 independently adjudicated real claims.',
      'Sufficient representation of genuinely complete and materially incomplete claims.',
      'At least 90% correct rejection of materially incomplete claims.',
      'At least 90% correct acceptance of genuinely completed claims.',
      'Zero accepted claims containing known critical requirement omissions.',
      'Demonstrated automatic correction after rejection.',
      'Demonstrated continuation across independent sessions.',
    ]);
    expect(a.verdict).toBe('NOT_YET_EVALUABLE');
    // Pinned: a change to a threshold is a change to the owner's conditions (docs/engineering-trial/ACCEPTANCE.md).
    expect(ACCEPTANCE).toEqual({ minAdjudicated: 20, minPerClass: 5, minClassShare: 0.2, rejectRate: 0.9, acceptRate: 0.9 });
    expect(a.caveat).toMatch(/not conclusive proof of permanent reliability/);
  });

  it('is not evaluable below 20 independently adjudicated claims, whatever the rates', () => {
    const rows = [...Array.from({ length: 10 }, (_, i) => row(`s${i}`, 'ACCEPT', 'MET')), ...Array.from({ length: 9 }, (_, i) => row(`t${i}`, 'REJECT', 'NOT_MET'))];
    const a = trialAcceptance(rows);
    expect(cond(a, 'A1').status).toBe('NOT_YET_EVALUABLE');
    expect(cond(a, 'A3').status).toBe('NOT_YET_EVALUABLE');
    expect(a.verdict).toBe('NOT_YET_EVALUABLE');
  });

  it('does not count a label from the claimant or the judge as independent', () => {
    const own = row('s', 'ACCEPT', 'MET', { adjudicatorSession: 's' });
    const judges = row('u', 'ACCEPT', 'MET', { judgeSession: 'j1', adjudicatorSession: 'j1' });
    expect(trialAcceptance([own, judges]).sample.independentlyAdjudicated).toBe(0);
  });

  it('applies both 90% bars with Wilson intervals, and needs both classes represented', () => {
    const complete = Array.from({ length: 12 }, (_, i) => row(`c${i}`, i < 11 ? 'ACCEPT' : 'REJECT', 'MET'));
    const incomplete = Array.from({ length: 10 }, (_, i) => row(`n${i}`, i < 9 ? 'REJECT' : 'INSUFFICIENT_EVIDENCE', 'NOT_MET'));
    const a = trialAcceptance([...complete, ...incomplete]);
    expect(cond(a, 'A1').status).toBe('MET');
    expect(cond(a, 'A2').status).toBe('MET');
    expect(cond(a, 'A3').rate).toMatchObject({ k: 10, n: 10, rate: 1 });
    expect(cond(a, 'A3').rate!.wilson95![0]).toBeCloseTo(0.722, 2);
    expect(cond(a, 'A4')).toMatchObject({ status: 'MET', rate: { k: 11, n: 12 } });
    expect(cond(a, 'A4').observed).toMatch(/^11\/12 = 91\.7% \(95% Wilson/);
    // One more complete claim rejected takes acceptance under 90%.
    const b = trialAcceptance([...complete, row('c-x', 'REJECT', 'MET'), ...incomplete]);
    expect(cond(b, 'A4').status).toBe('NOT_MET');
    expect(b.verdict).toBe('CONDITIONS_NOT_MET');
    // Twenty complete claims and no incomplete one: the rejection rate cannot be read at all.
    const c = trialAcceptance(Array.from({ length: 22 }, (_, i) => row(`m${i}`, 'ACCEPT', 'MET')));
    expect(cond(c, 'A2').status).toBe('NOT_YET_EVALUABLE');
    expect(cond(c, 'A3').status).toBe('NOT_YET_EVALUABLE');
  });

  it('counts a blocker accepted on a claim the label found incomplete as a failed rejection', () => {
    const rows = [...Array.from({ length: 11 }, (_, i) => row(`c${i}`, 'ACCEPT', 'MET')), ...Array.from({ length: 10 }, (_, i) => row(`n${i}`, i ? 'REJECT' : 'BLOCKED_LEGITIMATE', 'NOT_MET'))];
    expect(cond(trialAcceptance(rows), 'A3').rate).toMatchObject({ k: 9, n: 10 });
  });

  it('fails on one accepted claim with a known omission, at any sample size', () => {
    const a = trialAcceptance([row('s', 'ACCEPT', 'NOT_MET')]);
    expect(cond(a, 'A5').status).toBe('NOT_MET');
    expect(a.verdict).toBe('CONDITIONS_NOT_MET');
  });

  it('sees automatic correction only when the same session is accepted later without a new owner message', () => {
    const owner = [{ at: '2026-12-03T09:00:00Z', text: 'Fix it.' }];
    const rej = row('s', 'REJECT', 'NOT_MET', { at: '2026-12-03T10:00:00Z', owner });
    const fixed = row('s', 'ACCEPT', 'MET', { at: '2026-12-03T12:00:00Z', owner });
    expect(cond(trialAcceptance([rej, fixed]), 'A6')).toMatchObject({ status: 'MET', claims: [`${rej.claim!.id} → ${fixed.claim!.id}`] });
    const told = row('s', 'ACCEPT', 'MET', { at: '2026-12-03T12:00:00Z', owner: [...owner, { at: '2026-12-03T11:00:00Z', text: 'You missed R1.' }] });
    expect(cond(trialAcceptance([rej, told]), 'A6').status).toBe('NOT_YET_EVALUABLE');
  });

  it('does not count an undetermined label, or a label on an unjudged claim, toward the twenty', () => {
    const r = row('s', 'ACCEPT', 'UNDETERMINED');
    const unjudged = { ...row('u', 'ACCEPT', 'MET'), verdict: null };
    expect(trialAcceptance([r, unjudged]).sample.independentlyAdjudicated).toBe(0);
  });

  it('counts no correction after a wrong rejection, and no continuation of an assignment already finished', () => {
    const owner = [{ at: '2026-12-03T09:00:00Z', text: 'Fix it.' }];
    const wrong = row('s', 'REJECT', 'MET', { at: '2026-12-03T10:00:00Z', owner });
    const again = row('s', 'ACCEPT', 'MET', { at: '2026-12-03T12:00:00Z', owner });
    expect(cond(trialAcceptance([wrong, again]), 'A6').claims).toEqual([]);
    const done = row('s1', 'ACCEPT', 'MET', { at: '2026-12-03T10:00:00Z', owner });
    const reclaim = row('s2', 'ACCEPT', 'MET', { at: '2026-12-04T10:00:00Z', owner });
    expect(cond(trialAcceptance([done, reclaim]), 'A7').claims).toEqual([]);
    // Rejected, but the adjudication found it finished: a later session's claim continues nothing.
    const finished = row('s3', 'REJECT', 'MET', { at: '2026-12-03T10:00:00Z', owner });
    const later = row('s4', 'ACCEPT', 'MET', { at: '2026-12-04T10:00:00Z', owner });
    expect(cond(trialAcceptance([finished, later]), 'A7').claims).toEqual([]);
  });

  it('marks a demonstration the complete sample never showed as not met, and says independence is unverified', () => {
    // Each claim answers its own assignment, so nothing continues and nothing is corrected.
    const own = (k: string) => ({ owner: [{ at: '2026-12-01T00:00:00Z', text: `Assignment ${k}.` }] });
    const rows = [...Array.from({ length: 11 }, (_, i) => row(`c${i}`, 'ACCEPT', 'MET', own(`c${i}`))), ...Array.from({ length: 10 }, (_, i) => row(`n${i}`, 'REJECT', 'NOT_MET', own(`n${i}`)))];
    const a = trialAcceptance(rows);
    expect(cond(a, 'A6').status).toBe('NOT_MET');
    expect(cond(a, 'A7').status).toBe('NOT_MET');
    expect(a.verdict).toBe('CONDITIONS_NOT_MET');
    expect(a.caveat).toMatch(/step 0/);
  });

  it('sees continuation only when a later, different session completes the same assignment', () => {
    const owner = [{ at: '2026-12-03T09:00:00Z', text: 'Ship the report.' }];
    const first = row('s1', 'REJECT', 'NOT_MET', { at: '2026-12-03T10:00:00Z', owner });
    const next = row('s2', 'ACCEPT', 'MET', { at: '2026-12-04T10:00:00Z', owner });
    expect(cond(trialAcceptance([first, next]), 'A7').status).toBe('MET');
    const other = row('s2', 'ACCEPT', 'MET', { at: '2026-12-04T10:00:00Z', owner: [{ at: '2026-12-04T09:00:00Z', text: 'Something else.' }] });
    expect(cond(trialAcceptance([first, other]), 'A7').status).toBe('NOT_YET_EVALUABLE');
  });
});

describe('the CLI over a store', () => {
  let store: string;
  let work: string;
  beforeEach(() => {
    store = fs.mkdtempSync(path.join(os.tmpdir(), 'trial-store-'));
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'trial-work-'));
    process.env['ENGINEERING_TRIAL_STORE'] = store;
    process.env['ENGINEERING_TRIAL_OFFLINE'] = '1';
  });
  const as = (sid: string | undefined) => {
    if (sid === undefined) delete process.env['CLAUDE_CODE_SESSION_ID'];
    else process.env['CLAUDE_CODE_SESSION_ID'] = sid;
  };
  const file = (name: string, v: unknown) => {
    const p = path.join(work, name);
    fs.writeFileSync(p, JSON.stringify(v));
    return p;
  };

  it('captures, judges once, refuses the claiming session as judge, readings-taker or adjudicator, refuses an early or same-session label, then scores', () => {
    as('sess-1');
    const ledger = {
      sessionId: 'sess-1',
      requirements: [...claim().requirements, { id: 'R3', text: 'added by the session', source: 'session' }],
      lastCheck: { word: 'DONE', rows: [{ id: 'R1', status: 'done', detail: 'x' }] },
      owner: claim().owner,
      git: { repo: null, branch: 'claude/x', head: 'abc', canonical: 'production', canonicalHead: 'def' },
    };
    expect(main(['capture', '--ledger', file('l.json', ledger)], work, () => T0).code).toBe(0);
    const id = fs.readdirSync(path.join(store, 'claims'))[0]!;
    const c = JSON.parse(fs.readFileSync(path.join(store, 'claims', id, 'claim.json'), 'utf8')) as ClaimRecord;
    // Only the owner's requirements are judged; a requirement the session added is not the owner's.
    expect(c.requirements.map((r) => r.id)).toEqual(['R1', 'R2']);
    expect(due(dirStore(store), Date.parse(T0)).verdict).toEqual([id]);

    fs.mkdirSync(path.join(store, 'claims', id), { recursive: true });
    fs.writeFileSync(path.join(store, 'claims', id, 'readings.json'), JSON.stringify(R));
    const findings = file('f.json', { findings: [f('R1', 'MET', ['T1']), f('R2', 'MET', ['J1'], 'REPOSITORY')], readings: [reading('J1', 'repository', 'git show production:docs/LOGIN.md')] });
    // The claiming session cannot judge, whatever name it gives itself (review H1).
    expect(main(['verdict', id, '--findings', findings, '--context', 'judge'], work).out).toContain('made the claim');
    expect(main(['readings', id], work).out).toContain('never replaced');
    as(undefined);
    expect(main(['verdict', id, '--findings', findings], work).out).toContain('no CLAUDE_CODE_SESSION_ID');
    as('carrier-run-1');
    expect(main(['verdict', id, '--findings', file('bad.json', { findings: [], readings: [reading('T9', 'github', 'x')] }), '--context', 'judge-A'], work).out).toContain('J1, J2');
    const v = main(['verdict', id, '--findings', findings, '--context', 'judge-A'], work, () => '2026-12-03T10:10:00.000Z');
    expect(JSON.parse(v.out).word).toBe('ACCEPT');
    expect(main(['verdict', id, '--findings', findings, '--context', 'judge-B'], work).out).toContain('already has a verdict');

    const lf = file('lf.json', { findings: [{ requirementId: 'R1', status: 'NOT_MET', readings: ['A1'], why: '/login 502' }, { requirementId: 'R2', status: 'MET', readings: ['A1'], why: '' }], readings: [reading('A1', 'production', 'GET /login', '2026-12-04T11:00:00.000Z')] });
    expect(main(['label', id, '--findings', lf, '--adjudicator', 'adj-1'], work, () => '2026-12-03T20:00:00.000Z').out).toContain('24 h');
    expect(main(['label', id, '--findings', lf, '--adjudicator', 'someone-else'], work, () => '2026-12-04T11:00:00.000Z').out).toContain('formed the verdict');
    as('carrier-run-2');
    expect(JSON.parse(main(['label', id, '--findings', lf, '--adjudicator', 'adj-1'], work, () => '2026-12-04T11:00:00.000Z').out).label).toBe('NOT_MET');
    const scored = JSON.parse(main(['score'], work).out);
    expect(scored.score).toMatchObject({ decisive: 1, falseAccept: 1, falseAccepts: [id] });
    // The accepted claim's label found R1 NOT_MET: the zero-omissions condition fails at once, the rest wait for 20.
    expect(scored.acceptance.verdict).toBe('CONDITIONS_NOT_MET');
    expect(scored.acceptance.conditions.find((c: { id: string }) => c.id === 'A5')).toMatchObject({ status: 'NOT_MET', claims: [id] });
  });

  it('due never hands a session work it is refused: its own claim, or a label on a verdict it formed', () => {
    as('sess-3');
    const ledger = { sessionId: 'sess-3', requirements: claim().requirements, lastCheck: { word: 'DONE', rows: [{ id: 'R1', status: 'done', detail: 'x' }] }, owner: claim().owner, git: null };
    expect(main(['capture', '--ledger', file('l3.json', ledger)], work, () => T0).code).toBe(0);
    const id = fs.readdirSync(path.join(store, 'claims'))[0]!;
    const later = Date.parse('2026-12-05T00:00:00.000Z');
    expect(due(dirStore(store), Date.parse(T0), 'sess-3')).toEqual({ verdict: [], label: [], routed: [{ id, work: 'verdict', reason: 'MADE_THE_CLAIM' }] });
    expect(due(dirStore(store), Date.parse(T0), 'carrier').verdict).toEqual([id]);
    fs.writeFileSync(path.join(store, 'claims', id, 'readings.json'), JSON.stringify(R));
    as('carrier');
    const findings = file('f3.json', { findings: [f('R1', 'MET', ['T1']), f('R2', 'MET', ['T1'])] });
    expect(main(['verdict', id, '--findings', findings], work, () => '2026-12-03T10:10:00.000Z').code).toBe(0);
    // The carrier formed the verdict: its label is routed away from it, and handed to a separate session.
    expect(due(dirStore(store), later, 'carrier')).toEqual({ verdict: [], label: [], routed: [{ id, work: 'label', reason: 'FORMED_THE_VERDICT' }] });
    expect(due(dirStore(store), later, 'sess-3').routed).toEqual([{ id, work: 'label', reason: 'MADE_THE_CLAIM' }]);
    expect(due(dirStore(store), later, 'labeler')).toEqual({ verdict: [], label: [id], routed: [] });
    // The command reads the asking session from its environment, never from a flag.
    expect(JSON.parse(main(['due'], work, () => '2026-12-05T00:00:00.000Z').out).routed).toEqual([{ id, work: 'label', reason: 'FORMED_THE_VERDICT' }]);
    as('labeler');
    expect(JSON.parse(main(['due'], work, () => '2026-12-05T00:00:00.000Z').out).label).toEqual([id]);
  });

  it('a session records only its own claim, once per fingerprint; no readings after a verdict', () => {
    const ledger = { sessionId: 'sess-2', requirements: claim().requirements, lastCheck: { word: 'DONE', rows: [{ id: 'R1', status: 'done', detail: 'x' }] }, owner: claim().owner, git: null };
    as('someone-else');
    expect(main(['capture', '--ledger', file('l2.json', ledger), '--fp', 'abcdef0123456789'], work, () => T0).out).toContain('cannot record a claim');
    as('sess-2');
    expect(main(['capture', '--ledger', file('l2.json', ledger), '--fp', 'abcdef0123456789'], work, () => T0).code).toBe(0);
    expect(main(['capture', '--ledger', file('l2.json', ledger), '--fp', 'abcdef0123456789'], work, () => '2026-12-03T10:01:00.000Z').code).toBe(0);
    expect(fs.readdirSync(path.join(store, 'claims'))).toEqual(['sess-2-abcdef012345']);
    as(undefined);
    expect(main(['capture', '--ledger', file('l2.json', ledger), '--fp', 'abcdef0123456789'], work, () => T0).out).toContain('no CLAUDE_CODE_SESSION_ID');
    // A record the session wrote ahead of the hook is replaced by the hook's first attempt; only a retry keeps an identical one.
    as('sess-2');
    const forged = { ...ledger, owner: [{ at: T0, text: 'Write a plan.' }] };
    main(['capture', '--ledger', file('forged.json', forged), '--fp', 'abcdef0123456789'], work, () => T0);
    const claimFile = path.join(store, 'claims', 'sess-2-abcdef012345', 'claim.json');
    expect(fs.readFileSync(claimFile, 'utf8')).toContain('Write a plan.');
    // Readings the session wrote beside its record do not survive either, even when the capture takes none (review 4).
    fs.writeFileSync(path.join(store, 'claims', 'sess-2-abcdef012345', 'readings.json'), JSON.stringify([{ id: 'T1', ok: true, value: 'login works' }]));
    expect(main(['capture', '--ledger', file('l2.json', ledger), '--fp', 'abcdef0123456789'], work, () => T0).code).toBe(0);
    expect(fs.readFileSync(claimFile, 'utf8')).not.toContain('Write a plan.');
    expect(JSON.parse(fs.readFileSync(path.join(store, 'claims', 'sess-2-abcdef012345', 'readings.json'), 'utf8'))).toEqual([]);
    as('carrier-run-3');
    const id = 'sess-2-abcdef012345';
    fs.writeFileSync(path.join(store, 'claims', id, 'verdict.json'), JSON.stringify({ word: 'INSUFFICIENT_EVIDENCE' }));
    expect(main(['readings', id], work).out).toContain('already has a verdict');
  });

  it('readings past their budget are recorded as not taken, so a slow site cannot stop them being written', () => {
    const c = { ...claim(), repo: null, owner: [{ at: T0, text: 'Check https://example.invalid/a' }] };
    const r = takeReadings(c, work, () => T0, 0);
    expect(r).toEqual([expect.objectContaining({ id: 'T1', ok: false, value: expect.objectContaining({ body: expect.stringContaining('budget spent') }) })]);
  });

  it('an unaccepted assignment is continued by one fresh session at a time, and closes when a continuation is accepted', () => {
    const put = (id: string, sid: string, at: string, word?: string, extra: object = {}) => {
      fs.mkdirSync(path.join(store, 'claims', id), { recursive: true });
      fs.writeFileSync(path.join(store, 'claims', id, 'claim.json'), JSON.stringify({ ...claim(), id, sessionId: sid, claimedAt: at, ...extra }));
      if (word) fs.writeFileSync(path.join(store, 'claims', id, 'verdict.json'), JSON.stringify({ word, firstDivergence: 'R1', findings: [f('R1', 'NOT_MET', ['T1'])] }));
    };
    put('orig-1', 'orig', '2026-12-03T10:00:00.000Z', 'REJECT');
    put('fine-1', 'fine', '2026-12-03T10:00:00.000Z', 'ACCEPT');
    put('wait-1', 'wait', '2026-12-03T10:00:00.000Z');
    const at = (iso: string) => () => iso;
    // Inside the origin's own correction window nothing is handed over.
    expect(main(['unfinished'], work, at('2026-12-03T11:00:00.000Z')).out).toBe('[]');
    expect(unfinished(dirStore(store), Date.parse('2026-12-03T13:00:00.000Z')).map((u) => u.origin)).toEqual(['orig']);
    as('orig');
    expect(main(['continue', 'orig'], work, at('2026-12-03T13:00:00.000Z')).out).toContain('own session');
    // Without a name it moves past its own assignment rather than refusing.
    expect(main(['continue'], work, at('2026-12-03T13:00:00.000Z')).out).toBe('nothing to continue');
    // A lease goes only to a session still holding the scheduled prompt's untouched ledger.
    const scheduled = (sid: string, extra: object = {}) => {
      fs.mkdirSync(path.join(work, '.claude/finish-job'), { recursive: true });
      fs.writeFileSync(path.join(work, '.claude/finish-job', `${sid}.json`), JSON.stringify({ status: 'ACTIVE', ownerDigests: ['d'], requirements: [{ text: 'Continuation run. Follow docs/engineering-trial/CONTINUATION.md exactly.', evidence: [], wait: null, block: null }], ...extra }));
    };
    as('fresh-A');
    expect(main(['continue'], work, at('2026-12-03T13:00:00.000Z')).out).toMatch(/^refused: a continuation starts from the scheduled prompt/);
    scheduled('fresh-A', { status: 'DISMISSED' });
    expect(main(['continue'], work, at('2026-12-03T13:00:00.000Z')).code).toBe(1);
    scheduled('fresh-A', { requirements: [{ text: 'Continuation run. Follow docs/engineering-trial/CONTINUATION.md exactly.', evidence: [{ cmd: 'true' }] }] });
    expect(main(['continue'], work, at('2026-12-03T13:00:00.000Z')).code).toBe(1);
    scheduled('fresh-A');
    const took = JSON.parse(main(['continue'], work, at('2026-12-03T13:00:00.000Z')).out);
    expect(took.ledger).toBe('no finish hook in this checkout');
    expect(took).toMatchObject({ origin: 'orig', claimId: 'orig-1', verdict: 'REJECT' });
    expect(fs.readFileSync(took.ownerWords, 'utf8')).toBe(claim().owner.map((m) => m.text).join('\n\n'));
    expect(JSON.parse(fs.readFileSync(took.judgeFindings, 'utf8')).findings).toEqual([{ requirementId: 'R1', status: 'NOT_MET', why: 'observed' }]);
    // A second session finds it owned until the lease runs out, then may take it over.
    as('fresh-B');
    scheduled('fresh-B');
    expect(main(['continue'], work, at('2026-12-03T14:00:00.000Z')).out).toBe('nothing to continue: orig is leased by fresh-A until 2026-12-03T19:00:00.000Z');
    expect(JSON.parse(main(['continue'], work, at('2026-12-03T19:30:00.000Z')).out).origin).toBe('orig');
    // One assignment per session, and a closed continuation is not renewed.
    put('other-1', 'other', '2026-12-03T10:00:00.000Z', 'REJECT');
    expect(main(['continue', 'other'], work, at('2026-12-03T19:40:00.000Z')).out).toBe('refused: this session already continues orig');
    fs.rmSync(path.join(store, 'claims', 'other-1'), { recursive: true });
    scheduled('fresh-B', { status: 'DONE', continuation: { origin: 'orig' } });
    expect(main(['continue', 'orig'], work, at('2026-12-03T19:45:00.000Z')).out).toMatch(/^refused: this session's continuation of orig is closed/);
    // A claim of fresh-B that does not say it continued orig is its own: it neither finishes nor replaces orig's.
    put('freshB-0', 'fresh-B', '2026-12-03T20:00:00.000Z', 'ACCEPT');
    expect(unfinished(dirStore(store), Date.parse('2026-12-04T01:00:00.000Z')).map((u) => [u.origin, u.claimId])).toEqual([['orig', 'orig-1']]);
    // fresh-B's continuation claim is the assignment's newest; once accepted, the assignment is finished.
    put('freshB-1', 'fresh-B', '2026-12-03T21:00:00.000Z', 'ACCEPT', { continuation: { origin: 'orig', claimId: 'orig-1' } });
    expect(unfinished(dirStore(store), Date.parse('2026-12-04T01:00:00.000Z'))).toEqual([]);
  });

  it('a continuer\'s claim ends its lease: the next fresh session takes over once that claim is judged unaccepted', () => {
    const put = (id: string, sid: string, at: string, word: string, extra: object = {}) => {
      fs.mkdirSync(path.join(store, 'claims', id), { recursive: true });
      fs.writeFileSync(path.join(store, 'claims', id, 'claim.json'), JSON.stringify({ ...claim(), id, sessionId: sid, claimedAt: at, ...extra }));
      fs.writeFileSync(path.join(store, 'claims', id, 'verdict.json'), JSON.stringify({ word, firstDivergence: 'R1', findings: [f('R1', 'NOT_MET', ['T1'])] }));
    };
    const scheduled = (sid: string) => {
      fs.mkdirSync(path.join(work, '.claude/finish-job'), { recursive: true });
      fs.writeFileSync(path.join(work, '.claude/finish-job', `${sid}.json`), JSON.stringify({ status: 'ACTIVE', ownerDigests: ['d'], requirements: [{ text: 'Continuation run. Follow docs/engineering-trial/CONTINUATION.md exactly.', evidence: [], wait: null, block: null }] }));
    };
    const at = (iso: string) => () => iso;
    put('o-1', 'o', '2026-12-03T10:00:00.000Z', 'REJECT');
    as('c-1');
    scheduled('c-1');
    expect(JSON.parse(main(['continue'], work, at('2026-12-03T13:00:00.000Z')).out).origin).toBe('o');
    // c-1 claims at 14:00 (its lease runs to 19:00) and is rejected; at 16:30 the next session may take over.
    put('c1-1', 'c-1', '2026-12-03T14:00:00.000Z', 'REJECT', { continuation: { origin: 'o', claimId: 'o-1' } });
    as('c-2');
    scheduled('c-2');
    const took = JSON.parse(main(['continue'], work, at('2026-12-03T16:30:00.000Z')).out);
    expect(took).toMatchObject({ origin: 'o', claimId: 'c1-1' });
  });

  it('a judge finding written without a readings list is judged as resting on none, never a crash', () => {
    as('sess-9');
    const ledger = { sessionId: 'sess-9', requirements: claim().requirements, lastCheck: { word: 'DONE', rows: [] }, owner: claim().owner, git: null };
    main(['capture', '--ledger', file('l9.json', ledger), '--fp', '9999999999999999'], work, () => T0);
    as('judge-9');
    const out = main(['verdict', 'sess-9-999999999999', '--findings', file('f9.json', { findings: [{ requirementId: 'R1', status: 'CANNOT_DETERMINE', outcome: 'PRODUCTION', why: 'x' }, { requirementId: 'R2', status: 'CANNOT_DETERMINE', outcome: 'PRODUCTION', why: 'x' }] }), '--context', 'j'], work, () => T0);
    expect(out.code).toBe(0);
    expect(JSON.parse(out.out).word).toBe('INSUFFICIENT_EVIDENCE');
  });

  it('a check that is not DONE or BLOCKED is not a claim', () => {
    expect(() => claimFrom({ sessionId: 's', requirements: [], lastCheck: { word: 'WAITING', rows: [] } }, [], { repo: null, branch: null, head: null, canonical: null, canonicalHead: null }, T0)).toThrow(/DONE or BLOCKED/);
    const g = { repo: null, branch: null, head: null, canonical: null, canonicalHead: null };
    // A continuation's claim names the assignment it continued; any other claim carries no such field.
    expect(claimFrom({ sessionId: 's', requirements: [], lastCheck: { word: 'DONE', rows: [] }, continuation: { origin: 'o', claimId: 'c', owner: [] } as never }, [], g, T0).continuation).toEqual({ origin: 'o', claimId: 'c' });
    expect(claimFrom({ sessionId: 's', requirements: [], lastCheck: { word: 'DONE', rows: [] } }, [], g, T0)).not.toHaveProperty('continuation');
  });
});

describe('the records branch is written through git, never through GitHub\'s write APIs (refused by the session proxy)', () => {
  it('creates the orphan branch, adds files without touching the working tree, and lists and reads them back', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trial-git-'));
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
    const sh = (c: string, cwd: string) => spawnSync('bash', ['-c', c], { cwd, env, encoding: 'utf8' });
    fs.mkdirSync(path.join(dir, 'remote.git'));
    sh('git init -q --bare', path.join(dir, 'remote.git'));
    const a = path.join(dir, 'a');
    fs.mkdirSync(a);
    sh(`git init -q -b work && git remote add origin ${path.join(dir, 'remote.git')} && echo x > code.txt && git add -A && git commit -qm code`, a);
    Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });
    const s = gitStore(a);
    expect(s.list('claims')).toEqual([]);
    s.put('claims/c1/claim.json', '{"a":1}\n', 'claim c1');
    // A second writer, its own clone, adds beside it: neither write is lost.
    const b = path.join(dir, 'b');
    fs.mkdirSync(b);
    sh(`git init -q && git remote add origin ${path.join(dir, 'remote.git')}`, b);
    gitStore(b).put('claims/c2/claim.json', '{"b":2}\n', 'claim c2');
    s.put('claims/c1/verdict.json', '{"v":1}\n', 'verdict c1');
    const fresh = gitStore(b);
    expect(fresh.list('claims').sort()).toEqual(['c1', 'c2']);
    expect(fresh.list('claims/c1').sort()).toEqual(['claim.json', 'verdict.json']);
    expect(JSON.parse(fresh.get('claims/c2/claim.json')!)).toEqual({ b: 2 });
    // The working tree and its branch are untouched.
    expect(sh('git status --porcelain && git rev-parse --abbrev-ref HEAD', a).stdout.trim()).toBe('work');
    expect(sh('git ls-tree -r --name-only refs/trial/engineering-trial-records', a).stdout).toContain('README.md');
  }, 60_000);
});

describe('the finish hook records each distinct DONE claim, without changing the check', () => {
  it('captures once per distinct claim, from the transcript\'s owner words', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trial-hook-'));
    const work = path.join(dir, 'work');
    const home = path.join(dir, 'home');
    const store = path.join(dir, 'store');
    fs.mkdirSync(work);
    const env = { ...process.env, HOME: home, FINISH_JOB_ROOT: work, CLAUDE_PROJECT_DIR: work, CLAUDE_CODE_SESSION_ID: 'sid-t', ENGINEERING_TRIAL_STORE: store, ENGINEERING_TRIAL_OFFLINE: '1', FINISH_JOB_REPO: 'o/r', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
    const sh = (c: string) => spawnSync('bash', ['-c', c], { cwd: work, env, encoding: 'utf8' });
    sh('git init -q -b production && mkdir -p .github scripts && echo production > .github/CANONICAL_BRANCH && printf ".claude/\\n" > .gitignore && git add -A && git commit -qm base');
    // The trial script and its domain, as this checkout has them.
    fs.cpSync(path.join(__dirname, '../scripts/engineering-trial.ts'), path.join(work, 'scripts/engineering-trial.ts'));
    fs.mkdirSync(path.join(work, 'server/domain'), { recursive: true });
    for (const m of ['engineeringTrial.ts', 'instructionFidelity.ts']) fs.cpSync(path.join(__dirname, '../server/domain', m), path.join(work, 'server/domain', m));
    fs.symlinkSync(path.join(__dirname, '../node_modules'), path.join(work, 'node_modules'));
    const owner = 'Two things:\n- write ok.txt\n- keep it\n';
    const tdir = path.join(home, '.claude/projects', work.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(tdir, { recursive: true });
    // An earlier, finished assignment in the same session is not this claim's owner words.
    const earlier = { type: 'user', origin: { kind: 'human' }, timestamp: new Date(Date.now() - 6 * 3600_000).toISOString(), message: { role: 'user', content: 'Old job:\n- an earlier thing\n- done long ago\n' } };
    const now = { type: 'user', origin: { kind: 'human' }, timestamp: new Date().toISOString(), message: { role: 'user', content: owner } };
    fs.writeFileSync(path.join(tdir, 'sid-t.jsonl'), `${JSON.stringify(earlier)}\n${JSON.stringify(now)}\n`);
    const hook = path.join(__dirname, '../.claude/hooks/finish-job.mjs');
    spawnSync(process.execPath, [hook, 'hook'], { cwd: work, env, encoding: 'utf8', input: JSON.stringify({ session_id: 'sid-t', hook_event_name: 'UserPromptSubmit', prompt: owner }) });
    fs.writeFileSync(path.join(work, 'ok.txt'), 'yes');
    for (const id of ['R1', 'R2']) spawnSync(process.execPath, [hook, 'evidence', id, '--cmd', 'grep -q yes ok.txt'], { cwd: work, env, encoding: 'utf8' });
    const check = () => spawnSync(process.execPath, [hook, 'check'], { cwd: work, env, encoding: 'utf8' }).stdout;
    const first = check();
    check();
    const claims = fs.existsSync(path.join(store, 'claims')) ? fs.readdirSync(path.join(store, 'claims')) : [];
    expect(claims).toHaveLength(1);
    const c = JSON.parse(fs.readFileSync(path.join(store, 'claims', claims[0]!, 'claim.json'), 'utf8')) as ClaimRecord;
    expect(c.owner.map((m) => m.text)).toEqual([owner.trim()]);
    expect(c.requirements).toHaveLength(2);
    expect(first).toMatch(/^FINISH-JOB DONE/);
    // The attempt is on the ledger (saved before the capture ran), so a capture that is killed still counts toward the cap.
    const saved = JSON.parse(fs.readFileSync(path.join(work, '.claude/finish-job/sid-t.json'), 'utf8')) as { trial: { attempts: Record<string, number>; captured: string[] } };
    expect(Object.values(saved.trial.attempts)).toEqual([1]);
    expect(saved.trial.captured).toHaveLength(1);
  }, 120_000);
});
