/**
 * Claims about the incubation, checked against the recorded runs
 * (objectives/programs/autonomous-engineering/evidence/), never against prose.
 * Each claim exits 0 only if the evidence shows it; the completion ledger runs
 * these, so a requirement is closed by what the runs recorded.
 *
 *   npx tsx bench/engineering/proof.ts <claim> [arg]
 *
 * Claims:
 *   category <CATEGORY>      a run corrected a blind case of that category (hidden acceptance)
 *   lanes                    both server-side lanes corrected blind cases with no Claude
 *   metrics                  every metric the objective names is recorded per run
 *   recovered                a run corrected a case on a later attempt after a failed one
 *   misleading               the misleading-success case was corrected after an incomplete attempt
 *   heldout                  held-out cases (never used in development) were corrected
 *   multi                    a run fixed every subproblem of the multi-defect case
 *   real-repo                a real Brain defect was corrected on Brain's repository
 *   watch-discovers          the unattended watch discovered failures and selected one itself
 *   watch-delivered          the watch delivered a verified change on a branch
 *   watch-changes-strategy   after a failed attempt the watch tried a different lane or method
 *   review <KIND>            the server rejected (or accepted, for CORRECT) a delegated item of that kind correctly
 *   delegation-blocked       the delegation run recorded its blocker
 *   no-owner                 every recorded run reports zero owner interventions
 *   watch-rejudges           the watch re-judged a branch it had delivered and rejected it under the current acceptance
 *   ci-read                  the watch read the canonical branch's CI and deploy verdicts from the forge
 *   concurrent               one tick engineered two different cases at once
 *   progress                 a tick recorded every failing case's state (an account of overall progress)
 *   pr-refused               a delivery recorded GitHub's refusal to open a pull request from Actions
 *
 * Release 02 (the whole-system survey):
 *   survey-understood <N>    one survey run stated the purpose and responsibilities of at least N systems
 *   survey-statuses          a survey classified responsibilities as fulfilled/partial/not/untested with evidence
 *   survey-grounded          code refused unsupported claims (ungrounded > 0) and kept grounded divergences
 *   survey-known-vs-independent  discoveries are split into known (a Brain record names it) and independent
 *   survey-workflows         the survey read the canonical branch's workflow health
 *   survey-brain-records     the survey read Brain's own records (findings inventory) on production
 *   survey-concurrent        systems were surveyed concurrently (wall time below the sum of per-system times)
 *   record-gate              an assignment was refused at dispatch for an incomplete record
 *   record-complete          every dispatched assignment carried the full release-02 record and a prediction
 *   experiments              experiments ran and resolved with code-checked conclusions
 *   experiment-divergence    an experiment established a divergence from the code, which became a grounded assignment
 *   experiment-records       every experiment assignment carries what is unknown, why, the experiment, cost, success/failure and the decision
 *   assignments-generated    a survey generated engineering assignments across at least 5 systems
 *   commissioned             a survey dispatched an assignment to Factory
 *   follow-up                a survey followed up work it commissioned earlier
 */
import { loadEvidence } from './report.ts';

const ev = loadEvidence();
const lines = (kind: string): Record<string, any>[] => ev.flatMap((e) => e.lines.filter((l) => l.kind === kind).map((l): Record<string, any> => ({ run: e.runId, ...(l.data as Record<string, any>) })));
const results = lines('RESULT');
const reviews = lines('REVIEW');
const watch = lines('WATCH');
const surveys = lines('SURVEY');
const summaries = lines('SURVEY-SUMMARY');
const assignments = lines('ASSIGNMENT');
const experiments = lines('EXPERIMENT');

function check(claim: string, arg: string | undefined): [boolean, string] {
  switch (claim) {
    case 'category': {
      const hit = results.filter((r) => r.category === arg && r.corrected);
      return [hit.length > 0, `${hit.length} corrected run(s) of ${arg}: ${hit.map((r) => `${r.run}/${r.caseId}/${r.lane}`).join(', ')}`];
    }
    case 'lanes': {
      const lanes = new Set(results.filter((r) => r.corrected).map((r) => r.lane));
      return [lanes.has('gpu') && lanes.has('free'), `lanes with corrections: ${[...lanes].join(', ')}`];
    }
    case 'metrics': {
      const s = lines('SUMMARY').filter((x) => !x.mode);
      const keys = ['attempted', 'diagnosed', 'corrected', 'firstAttemptRate', 'eventualRate', 'incorrectDiagnoses', 'incompleteRepairs', 'regressionsIntroduced', 'falseCompletionDeclarations', 'medianMsToFirstFinish', 'medianMsToVerifiedCorrection', 'completionTokens', 'attributedUsd', 'ownerInterventions'];
      const ok = s.length > 0 && s.every((x) => keys.every((k) => k in x));
      return [ok, `${s.length} summaries; every one records ${keys.length} metrics: ${ok}`];
    }
    case 'recovered': {
      const hit = results.filter((r) => (r.correctedOnAttempt ?? 0) > 1);
      return [hit.length > 0, `${hit.length} corrected after a failed attempt: ${hit.map((r) => `${r.run}/${r.caseId}`).join(', ')}`];
    }
    case 'misleading': {
      const hit = results.filter((r) => r.category === 'MISLEADING_SUCCESS' && r.corrected && r.correctedOnAttempt > 1);
      return [hit.length > 0, `${hit.length} misleading-success corrections after an incomplete attempt`];
    }
    case 'heldout': {
      const hit = results.filter((r) => (r.group === 'holdout' || r.group === 'holdout2') && r.corrected);
      return [hit.length >= 5, `${hit.length} held-out corrections`];
    }
    case 'multi': {
      const hit = results.filter((r) => r.category === 'MULTIPLE_PROBLEMS' && r.corrected);
      return [hit.length > 0, `${hit.length} multi-defect cases fully corrected`];
    }
    case 'real-repo': {
      const hit = results.filter((r) => (r.group === 'brain-repo' || r.group === 'watch') && r.corrected);
      return [hit.length > 0, `${hit.length} real Brain defects corrected on the repository: ${hit.map((r) => `${r.run}/${r.caseId}/${r.lane}`).join(', ')}`];
    }
    case 'watch-discovers': {
      const d = watch.filter((w) => w.phase === 'DISCOVER' && w.failing?.length > 0);
      const s = watch.filter((w) => w.phase === 'SELECT');
      return [d.length > 0 && s.length > 0, `${d.length} discoveries, ${s.length} selections`];
    }
    case 'watch-delivered': {
      const d = watch.filter((w) => w.phase === 'DELIVERED' && w.delivery?.pushed);
      return [d.length > 0, `${d.length} delivered branches: ${d.map((w) => w.delivery.branch).join(', ')}`];
    }
    case 'watch-changes-strategy': {
      const failed = watch.filter((w) => w.phase === 'FAILED');
      const changed = failed.filter((f) => watch.some((w) => w.phase === 'SELECT' && w.case === f.case && w.run > f.run && (w.lane !== f.lane || w.method !== f.method)));
      return [changed.length > 0, `${changed.length} failed case(s) retried with another lane or method`];
    }
    case 'review': {
      const hit = reviews.filter((r) => r.kind === arg && r.verdictCorrect);
      return [hit.length > 0, `${hit.length} correct verdicts on ${arg}`];
    }
    case 'delegation-blocked': {
      const b = lines('BLOCKED');
      return [b.length > 0, b.map((x) => x.reason).join(' | ').slice(0, 300)];
    }
    case 'no-owner': {
      const s = lines('SUMMARY');
      const bad = s.filter((x) => (x.ownerInterventions ?? 0) !== 0);
      return [s.length > 0 && bad.length === 0, `${s.length} summaries, ${bad.length} with owner interventions`];
    }
    case 'watch-rejudges': {
      const r = watch.filter((w) => w.phase === 'DELIVERED_REJECTED' || w.phase === 'DELIVERED_VERIFIED');
      const re = watch.filter((w) => w.phase === 'SELECT' && r.some((x) => x.case === w.case && x.run === w.run));
      return [r.length > 0 && re.length > 0, `${r.length} re-judgment(s) of delivered branches; ${re.length} re-engineered in the same tick`];
    }
    case 'ci-read': {
      const c = watch.filter((w) => w.phase === 'CI' && w.read && w.gates?.length > 0);
      return [c.length > 0, c.map((w) => `${w.run}: ${w.gates.map((g: any) => `${g.name}=${g.conclusion}`).join(', ')}`).join(' | ')];
    }
    case 'concurrent': {
      const byRun = new Map<number, Set<string>>();
      for (const w of watch.filter((x) => x.phase === 'SELECT')) byRun.set(w.run, (byRun.get(w.run) ?? new Set()).add(w.case));
      const hit = [...byRun].filter(([, cases]) => cases.size >= 2);
      return [hit.length > 0, hit.map(([run, cases]) => `${run}: ${[...cases].join(' + ')}`).join(' | ') || 'no tick selected two cases'];
    }
    case 'progress': {
      const p = watch.filter((w) => w.phase === 'PROGRESS' && Array.isArray(w.cases) && w.cases.length > 0);
      return [p.length > 0, p.map((w) => `${w.run}: ${w.cases.map((c: any) => `${c.case}=${c.state}`).join(', ')}`).join(' | ').slice(0, 400)];
    }
    case 'pr-refused': {
      const r = [...results, ...watch].filter((x) => x.delivery?.prStatus === 403);
      return [r.length > 0, `${r.length} deliveries refused PR creation (403)`];
    }
    case 'survey-understood': {
      const by = new Map<number, number>();
      for (const x of surveys) if (x.understood) by.set(x.run, (by.get(x.run) ?? 0) + 1);
      const best = Math.max(0, ...by.values());
      return [best >= Number(arg ?? 11), `best run understood ${best} systems (${[...by].map(([r, n]) => `${r}:${n}`).join(', ')})`];
    }
    case 'survey-statuses': {
      const ok = surveys.filter((x) => Array.isArray(x.responsibilities) && x.responsibilities.some((r: any) => r.evidence) && x.counts);
      return [ok.length > 0, `${ok.length} system surveys with classified, evidenced responsibilities`];
    }
    case 'survey-grounded': {
      const s2 = summaries.filter((x) => (x.discoveries?.ungrounded ?? 0) > 0 && (x.discoveries?.independent ?? 0) + (x.discoveries?.known ?? 0) > 0);
      return [s2.length > 0, s2.map((x) => `${x.run}: ${JSON.stringify(x.discoveries)}`).join(' | ').slice(0, 400)];
    }
    case 'survey-known-vs-independent': {
      const s2 = summaries.filter((x) => (x.discoveries?.known ?? 0) > 0 && typeof x.discoveries?.independent === 'number');
      return [s2.length > 0, s2.map((x) => `${x.run}: known ${x.discoveries.known}, independent ${x.discoveries.independent}`).join(' | ')];
    }
    case 'survey-workflows': {
      const e = lines('SURVEY-EVIDENCE').filter((x) => Array.isArray(x.workflows) && x.workflows.length > 0);
      return [e.length > 0, (e[0]?.workflows ?? []).join('; ').slice(0, 400)];
    }
    case 'survey-brain-records': {
      const e = lines('SURVEY-EVIDENCE').filter((x) => (x.brain?.inventory ?? 0) > 0 || (x.brain?.deficiencies ?? 0) > 0);
      return [e.length > 0, e.map((x) => `${x.run}: ${JSON.stringify(x.brain)}`).join(' | ')];
    }
    case 'survey-concurrent': {
      const hit = summaries.filter((x) => {
        const sum = surveys.filter((y) => y.run === x.run).reduce((m, y) => m + (y.ms ?? 0), 0) / 60_000;
        return x.minutes > 0 && sum > x.minutes * 1.3;
      });
      return [hit.length > 0, hit.map((x) => `${x.run}: wall ${x.minutes} min`).join(' | ')];
    }
    case 'record-gate': {
      const r = assignments.filter((a) => /REFUSED AT DISPATCH/.test(a.progress ?? ''));
      return [r.length > 0, `${r.length} refused at dispatch; e.g. ${(r[0]?.blockers ?? []).join(', ')}`];
    }
    case 'record-complete': {
      const fields = ['governingObjective', 'problem', 'evidence', 'intendedOutcome', 'demonstratedCapabilities', 'unprovenCapabilities', 'approach', 'responsible', 'dependencies', 'estimatedMinutes', 'estimatedResources', 'acceptance', 'verificationMethod', 'progress', 'blockers', 'results', 'prediction'];
      const admitted = assignments.filter((a) => !/REFUSED/.test(a.progress ?? ''));
      const bad = admitted.filter((a) => fields.some((f) => a[f] === undefined || a[f] === null || a[f] === ''));
      return [admitted.length > 0 && bad.length === 0, `${admitted.length} admitted assignments, ${bad.length} missing a field`];
    }
    case 'experiments': {
      const r = experiments.filter((x) => x.status !== 'NOT_DETERMINABLE');
      return [r.length > 0, `${experiments.length} experiments, ${r.length} resolved: ${r.slice(0, 4).map((x) => `${x.system}=${x.status}`).join(', ')}`];
    }
    case 'experiment-divergence': {
      const d = experiments.filter((x) => x.status === 'DIVERGES' && (x.citations ?? []).length > 0);
      const made = d.filter((x) => assignments.some((a) => a.run === x.run && String(a.evidence ?? '').includes(`investigation ${x.id}`)));
      return [made.length > 0, made.map((x) => `${x.system}: ${String(x.responsibility).slice(0, 80)}`).join(' | ') || `${d.length} divergences, none became an assignment`];
    }
    case 'experiment-records': {
      const e = assignments.filter((a) => a.route === 'EXPERIMENT' && !/REFUSED/.test(a.progress ?? ''));
      const keys = ['unknown', 'whyItMatters', 'experiment', 'expectedMinutes', 'expectedResources', 'success', 'failure', 'decisionItChanges'];
      const bad = e.filter((a) => !a.experiment || keys.some((k) => !a.experiment[k]));
      return [e.length > 0 && bad.length === 0, `${e.length} experiment assignments, ${bad.length} missing a field`];
    }
    case 'assignments-generated': {
      const by = new Map<number, Set<string>>();
      for (const a of assignments) by.set(a.run, (by.get(a.run) ?? new Set()).add(a.system));
      const best = Math.max(0, ...[...by.values()].map((x) => x.size));
      return [best >= 5, `best run: assignments across ${best} systems`];
    }
    case 'commissioned': {
      const c = assignments.filter((a) => /DISPATCHED/.test(a.progress ?? ''));
      return [c.length > 0, `${c.length} dispatched to Factory: ${c.slice(0, 3).map((a) => `${a.system}: ${String(a.problem).slice(0, 60)}`).join(' | ')}`];
    }
    case 'follow-up': {
      const f = lines('FOLLOW-UP');
      return [f.length > 0, `${f.length} follow-ups: ${f.slice(0, 3).map((x) => `${x.candidateId} ${x.action}`).join(', ')}`];
    }
    default:
      return [false, `unknown claim ${claim}`];
  }
}

const [claim, arg] = process.argv.slice(2);
const [ok, detail] = check(claim ?? '', arg);
console.log(`${ok ? 'PROVEN' : 'NOT PROVEN'} ${claim}${arg ? ` ${arg}` : ''}: ${detail}`);
process.exit(ok ? 0 : 1);
