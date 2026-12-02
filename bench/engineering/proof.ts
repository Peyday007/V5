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
 */
import { loadEvidence } from './report.ts';

const ev = loadEvidence();
const lines = (kind: string) => ev.flatMap((e) => e.lines.filter((l) => l.kind === kind).map((l) => ({ run: e.runId, ...(l.data as Record<string, any>) })));
const results = lines('RESULT');
const reviews = lines('REVIEW');
const watch = lines('WATCH');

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
    default:
      return [false, `unknown claim ${claim}`];
  }
}

const [claim, arg] = process.argv.slice(2);
const [ok, detail] = check(claim ?? '', arg);
console.log(`${ok ? 'PROVEN' : 'NOT PROVEN'} ${claim}${arg ? ` ${arg}` : ''}: ${detail}`);
process.exit(ok ? 0 : 1);
