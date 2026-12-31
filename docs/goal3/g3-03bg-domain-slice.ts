export function planningContinuationOf(f: ContinuationFacts): PlanningContinuation {
  const actions: ContinuationAction[] = [];
  /*
   * Loop prevention (§15, invariant 16): an action's key carries the inputs it acts on, so the same key is the same
   * approach on the same evidence. One that already ran to its end and is still needed learned nothing; it is
   * exhausted with that reason, never queued again. A changed input is a new key and a new attempt.
   */
  const settle = (a: Omit<ContinuationAction, 'state' | 'why'> & { why: string }): ContinuationAction => {
    const tries = f.attempts.filter((t) => t.key === a.key);
    const active = tries.find((t) => !t.terminal);
    if (active) return { ...a, state: 'IN_PROGRESS', why: `${a.why}; queued as ${active.ref}`, dependency: { kind: 'WORK_ITEM', ref: active.ref, resumeWhen: `${active.ref} completes` } };
    const ended = tries.find((t) => t.terminal);
    if (ended) return { ...a, state: 'EXHAUSTED', why: `already attempted in ${ended.ref} (${ended.outcome}) on unchanged inputs and still unresolved; repeating it is not progress` };
    return { ...a, state: 'READY' };
  };
  for (const o of f.openings) {
    if (o.weighed || o.excludedWhy?.trim() || o.ruledOutBy?.trim()) continue;
    actions.push(settle({ key: `evaluate:${o.opportunityId}:${o.fingerprint}`, kind: 'EVALUATE_OPENING', subject: o.opportunityId, resolves: `weigh "${o.title.slice(0, 120)}" in a revision, or reject it with an evidence-backed reason`, why: 'a promising opening no revision weighed or rejected with a reason' }));
  }
  for (const alt of f.alternatives) {
    if (alt.why.trim()) continue;
    const name = alt.title.trim().toLowerCase().replace(/\s+/g, ' ');
    actions.push(settle({ key: `alternative:${name}`, kind: 'EVALUATE_ALTERNATIVE', subject: alt.title, resolves: `file "${alt.title.slice(0, 120)}" as a route and weigh it, or state why it is not pursued`, why: 'an alternative named without a reason it is not pursued' }));
  }
  // F-15: alternatives that are only channel variants of the strategy's offer are one action, asked once per inputs.
  const arr = f.arrangements;
  if (f.revisionId && arr && (arr.status === 'CHANNEL_VARIANTS_ONLY' || arr.status === 'NO_ARRANGEMENT_COMPARED')) {
    const subject = arr.candidates.map((c) => c.opportunityId).sort().join(',') || 'construct';
    actions.push(settle({
      key: `arrangement:${digestOf({ variants: [...arr.channelVariants].sort(), candidates: subject }).slice(0, 16)}`,
      kind: 'COMPARE_ARRANGEMENT',
      subject,
      resolves: arr.candidates.length
        ? `weigh an opening of a materially different arrangement (${arr.candidates.slice(0, 5).map((c) => `${c.opportunityId}${c.mechanism ? ` ${c.mechanism}` : ''}`).join(', ')}) as an alternative, or set it aside in \`excluded\` with an evidence-backed reason`
        : 'name an alternative of a materially different arrangement (a different payer, offer or mechanism), or record in `alternatives` the reasoned comparison establishing none is relevant',
      why: arr.reason,
    }));
  }
  for (const q of f.questions) {
    const key = `research:${q.needId}:${q.occurrence}`;
    const resolves = `establish ${q.field}${q.opportunityId ? ` on ${q.opportunityId}` : ''}`;
    if (q.parked) actions.push(settle({ key, kind: 'RESEARCH_QUESTION', subject: q.needId, resolves, why: 'an open question no research is running for' }));
    else if (q.researchAlive) actions.push({ key, kind: 'RESEARCH_QUESTION', subject: q.needId, resolves, state: 'IN_PROGRESS', why: 'its research is under way', dependency: { kind: 'RESEARCH', ref: q.needId, resumeWhen: `the research on ${q.needId} returns` } });
    else if (q.occurrence < q.maxAskings) actions.push({ key, kind: 'RESEARCH_QUESTION', subject: q.needId, resolves, state: 'WAITING', why: `its research ended without an answer (asking ${q.occurrence} of ${q.maxAskings})`, dependency: { kind: 'RESEARCH', ref: q.needId, resumeWhen: `path research asks ${q.needId} again a different way (asking ${q.occurrence + 1} of ${q.maxAskings}) once its re-ask delay has passed` } });
    else actions.push({ key, kind: 'RESEARCH_QUESTION', subject: q.needId, resolves, state: 'EXHAUSTED', why: `asked ${q.occurrence} times, each a different way, without an answer` });
  }
  for (const p of f.pending.filter((one) => !one.stop)) {
    const kind: ContinuationActionKind = p.workType === 'PLAN_VERIFY' ? 'VERIFY_RESEARCH' : 'REVIEW_REVISION';
    actions.push({ key: `item:${p.itemId}`, kind, subject: p.subject, resolves: kind === 'VERIFY_RESEARCH' ? `an independent verdict on the research for ${p.subject}` : `an independent verdict on revision ${p.subject}`, state: 'WAITING', why: `waits for its independent ${kind === 'VERIFY_RESEARCH' ? 'verifier' : 'reviewer'}; it holds back nothing else`, dependency: { kind: 'WORK_ITEM', ref: p.itemId, resumeWhen: `${p.workType} item ${p.itemId} is completed` } });
  }
  if (f.authority) {
    const a = f.authority;
    const what = a.action ?? a.kind;
    if (a.granted) actions.push(settle({ key: `authority:${a.kind}:${f.revisionId ?? ''}`, kind: 'REVISE_ON_AUTHORITY', subject: what, resolves: `revise the plan now that ${what} is granted (${a.gap.slice(0, 160)})`, why: `the authority the finding waited on (${what}) is now granted` }));
    else actions.push({ key: `authority:${a.kind}:${f.revisionId ?? ''}`, kind: 'OWNER_AUTHORIZATION', subject: what, resolves: a.gap, state: 'BLOCKED', why: `only the owner can grant ${what}`, dependency: { kind: 'AUTHORITY', ref: what, resumeWhen: a.action ? `the owner grants ${a.action} for this project (${a.gap.slice(0, 160)})` : `the owner grants what the finding names: ${a.gap.slice(0, 200)}` } });
  }
  if (f.defects?.codes.length) {
    // Release 03 (independent audit, finding 1): a known critical structural defect is never a stopping point. The repair
    // is a session action; once a repair on these same defects has run and left them, it is a genuine blocker with its
    // evidence — never an exhausted action a stop can step past.
    const d = f.defects;
    const repair = settle({ key: `repair:${d.revisionId}:${d.codes.slice().sort().join(',')}`, kind: 'REPAIR_STRUCTURE', subject: d.revisionId, resolves: `repair the structural defect(s) ${d.codes.join(', ')} in a new revision: ${d.detail.slice(0, 200)}`, why: 'an independent PASS was refused by the instruction gate: the revision is structurally incomplete' });
    actions.push(repair.state === 'EXHAUSTED'
      ? { ...repair, state: 'BLOCKED', why: `${repair.why}; the known structural defect(s) remain, so planning cannot stop on this revision`, dependency: { kind: 'RESOURCE', ref: d.revisionId, resumeWhen: `a revision that repairs ${d.codes.join(', ')}, or evidence that changes what the gate refused` } }
      : repair);
  }
  if (f.stale) {
    const { revisionId, because, basisDigest } = f.stale;
    const legacyKey = `replan:${revisionId}:${digestOf(because)}`;
    const key = basisDigest ? `replan:${revisionId}:${digestOf({ because, basis: basisDigest })}` : legacyKey;
    const action = settle({ key, kind: 'REPLAN_STALE', subject: revisionId, resolves: `plan the goal as it now stands: ${because.join('; ').slice(0, 240)}`, why: 'the plan or check is stale' });
    // Old attempts recorded reasons only. Do not start another writer while an old-key item is active,
    // but it cannot establish exhaustion on a material basis it never recorded.
    const legacyActive = basisDigest && action.state === 'READY' ? f.attempts.find((t) => t.key === legacyKey && !t.terminal) : null;
    actions.push(legacyActive ? { ...action, state: 'IN_PROGRESS', why: `prior stale-plan work ${legacyActive.ref} is active without an evidence-bound key`, dependency: { kind: 'WORK_ITEM', ref: legacyActive.ref, resumeWhen: `${legacyActive.ref} completes` } } : action);
  }

  const live = actions.filter((a) => a.state === 'READY' || a.state === 'IN_PROGRESS');
  const held = actions.filter((a) => a.state === 'WAITING' || a.state === 'BLOCKED');
  const base = { stopKey: null, stopRound: 0 };
  if (!f.revisionId) {
    const construct = settle({ key: 'construct:first-revision', kind: 'CONSTRUCT_PLAN', subject: 'first revision', resolves: "state the goal contract from the owner's words, run Brain's planner, research the decisive unknowns and submit the first revision", why: 'no plan revision is recorded yet' });
    // Constructed once and still no revision: a named blocker with its evidence, never a silent "still constructing".
    actions.unshift(construct.state === 'EXHAUSTED'
      ? { ...construct, state: 'BLOCKED', why: `${construct.why}; the construction attempt ended without one`, dependency: { kind: 'RESOURCE', ref: 'first-revision', resumeWhen: 'a session submits a revision for this goal, or the goal changes' } }
      : construct);
    const reason = construct.state === 'READY' ? 'no plan revision is recorded yet: constructing the first one is queued for a planning session'
      : construct.state === 'IN_PROGRESS' ? 'no plan revision is recorded yet: a planning session is constructing the first one'
      : 'no plan revision is recorded yet: an attempt to construct one ended without a revision';
    return { ...base, status: construct.state === 'EXHAUSTED' ? 'BLOCKED' : 'ACTIVE', continues: true, reason, actions, resumeWhen: construct.state === 'EXHAUSTED' ? ['a session submits a revision for this goal, or the goal changes'] : [] };
  }
  if (live.length) {
    return { ...base, status: 'ACTIVE', continues: true, reason: `${live.length} useful action(s) remain${f.stopPoint ? ` after ${f.stopPoint}` : ''}: ${live.map((a) => a.kind.toLowerCase()).filter((v, i, all) => all.indexOf(v) === i).join(', ')}${held.length ? `; ${held.length} other(s) wait on a named dependency without holding them back` : ''}`, actions, resumeWhen: [] };
  }
  if (held.length) {
    const status = held.some((a) => a.state === 'WAITING') ? 'WAITING' : 'BLOCKED';
    return { ...base, status, continues: false, reason: `every remaining action waits on a named ${status === 'WAITING' ? 'dependency' : 'authority or resource limit'}: ${held.map((a) => `${a.kind} ${a.subject} (${a.dependency!.kind.toLowerCase()} ${a.dependency!.ref})`).join('; ')}`, actions, resumeWhen: held.map((a) => a.dependency!.resumeWhen) };
  }
  // Nothing useful is left. The stop is proposed for exactly this revision and this exhausted work.
  const exhausted = actions.filter((a) => a.state === 'EXHAUSTED' && a.kind !== 'ANSWER_STOP_OBJECTION').map((a) => a.key).sort();
  const stopKey = digestOf({ revisionId: f.revisionId, exhausted }).slice(0, 16);
  const reviews = f.stopReviews.filter((r) => r.stopKey === stopKey && r.independent);
  const objections = reviews.filter((r) => r.verdict === 'REVISE');
  const last = reviews[reviews.length - 1] ?? null;
  const stopRound = objections.length;
  if (last?.verdict === 'PASS') {
    return { status: 'STOPPED', continues: false, reason: `the stop after ${f.stopPoint ?? 'the latest revision'} was challenged and upheld by independent reviewer ${last.reviewer}: ${last.reasons.slice(0, 240)}`, actions, resumeWhen: ['new evidence, a new opening, a changed goal term or a granted authority changes what is useful'], stopKey, stopRound };
  }
  if (last?.verdict === 'REVISE') {
    const objection = settle({ key: `objection:${stopKey}:${objections.length}`, kind: 'ANSWER_STOP_OBJECTION', subject: last.reviewer, resolves: last.reasons.slice(0, 240), why: `independent reviewer ${last.reviewer} objected to the stop` });
    actions.push(objection);
    if (objection.state !== 'EXHAUSTED') return { status: 'ACTIVE', continues: true, reason: `the proposed stop was challenged: ${last.reasons.slice(0, 240)}`, actions, resumeWhen: [], stopKey, stopRound };
  }
  const pendingStop = f.pending.find((p) => p.stop && p.subject === `${stopKey}:${stopRound}`);
  actions.push({ key: `stop:${stopKey}:${stopRound}`, kind: 'CHALLENGE_STOP', subject: f.revisionId, resolves: 'an independent reviewer confirms nothing useful is left, or names what is', state: pendingStop ? 'WAITING' : 'READY', why: `nothing useful is left after ${f.stopPoint ?? 'the latest revision'}: ${exhausted.length} action(s) exhausted with their reasons`, ...(pendingStop ? { dependency: { kind: 'WORK_ITEM' as const, ref: pendingStop.itemId, resumeWhen: `stop-review item ${pendingStop.itemId} is completed` } } : {}) });
  return { status: 'STOP_PROPOSED', continues: true, reason: `nothing useful is left after ${f.stopPoint ?? 'the latest revision'}; the stop is final only once an independent reviewer has challenged it`, actions, resumeWhen: [], stopKey, stopRound };
}
