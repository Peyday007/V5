#!/usr/bin/env node
/**
 * The development test run: only what the change can reach.
 *
 * The full suite is thousands of tests and, against Postgres, the best part of an
 * hour on a slow runner. Paying that on every intermediate commit buys nothing the
 * final gate does not already buy, and it is what made a routine change wait on
 * three full suites before it could merge. So ordinary development runs this, and
 * exactly one full cross-system gate runs on the SHA that is actually integrated
 * and released: the `Postgres suite` workflow on a push to the canonical branch,
 * and `Deploy`'s own test job on the commit it releases (see CLAUDE.md, "Checks
 * before you call a change done").
 *
 * What it selects, and why each part is there:
 *
 *   * every test file the change itself added or edited;
 *   * every test that imports a changed file directly — not transitively (see
 *     `directlyCovering`), and not through `import type`, which is erased
 *     before anything runs; `--transitive` asks vitest's module graph instead;
 *   * the structural guards that read the repository rather than import it, and
 *     which a module graph therefore cannot see: the migration chains, the
 *     deployment ownership walk, and the workflow rules. They are cheap, and they
 *     are exactly the defects that arrive as a clean merge and fail at boot.
 *
 * The Postgres selection. SQLite and Postgres are one repository layer over two
 * databases, and a test can pass on one and fail on the other: production went
 * red after merge twice on 2026-12-03 for exactly that (Postgres suite run
 * 47028727206, shard 8: tests/freeLaneCapacity.test.ts read the *measured*
 * database pool, which only Postgres has). So the selection is also narrowed to
 * the tests that reach the database at run time — a runtime import chain from
 * the test, through tests/ helpers and server code, to server/db/ — and that
 * subset is what `--postgres` runs. A test that never opens a database cannot
 * answer differently on the other backend, so running it twice buys nothing.
 *
 * What gates the merge is the `Postgres (impacted)` pull-request check
 * (.github/workflows/postgres-impacted.yml), which runs `--postgres` against the
 * PR's base, and `npm run release-wait`, which refuses to let a session merge a
 * PR whose check is red. Locally `npm run test:pg` runs the same selection on a
 * throwaway cluster; it is not automatic here, because Factory's release gate
 * already runs the whole suite on Postgres after this script, and a local run
 * that silently skipped Postgres where no cluster can start would be no gate.
 *
 * Usage:
 *   npm run test:impacted                  # against origin/<canonical branch>
 *   npm run test:impacted -- --base <ref>  # against another base
 *   npm run test:impacted -- --list        # print the selection, run nothing
 *   npm run test:impacted -- --transitive  # every test the module graph reaches
 *   npm run test:impacted -- --postgres    # only the database-reaching tests, on Postgres
 *                                          # (a throwaway cluster via scripts/test-postgres.sh
 *                                          # unless BRAIN_TEST_DATABASE_URL is already set)
 *
 * With BRAIN_TEST_DATABASE_URL set and no --postgres, the whole selection runs
 * on that database, as before.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
process.chdir(root);

/** Guards that read files instead of importing them, so no module graph finds them. */
export const ALWAYS_RUN = [
  'tests/deploymentOwnership.test.ts',
  'tests/testingWorkflow.test.ts',
];
/**
 * Run when a workflow changed: the integration registry reads every workflow for the
 * secrets it names, so a workflow that reads a new secret fails it, and no import
 * reaches it (2026-12-02: a Deploy's gate failed on CLAUDE_CODE_OAUTH_TOKEN after
 * test:impacted had passed). The shell integration extracts workflow steps through
 * helpers, so literal source-read detection cannot discover that dependency either.
 */
export const WHEN_WORKFLOWS_CHANGE = ['tests/integrationRegistry.test.ts', 'tests/releaseMachinery.test.ts'];
/** Run when either migration chain moved. */
export const WHEN_SCHEMA_CHANGES = [
  'tests/migration.test.ts',
  'tests/migrations.test.ts',
];
/**
 * Run when a shell wrapper under scripts/ moved. The guard that every wrapper
 * bounds its pooler ceiling reads the directory rather than importing a file,
 * so no module graph reaches it — and missing it once let a new script fail the
 * release SHA's full gate (Deploy 421) instead of the developer's run.
 */
export const WHEN_WRAPPERS_CHANGE = ['tests/dealflowKernel.test.ts'];

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i === -1 ? undefined : process.argv[i + 1];
}

const canonical = fs.readFileSync('.github/CANONICAL_BRANCH', 'utf8').trim();
const base = argValue('--base') ?? `origin/${canonical}`;
const listOnly = process.argv.includes('--list');

let mergeBase;
try {
  mergeBase = git('merge-base', base, 'HEAD');
} catch {
  console.error(`test:impacted: cannot find a merge base with ${base}. Fetch it first, or pass --base <ref>.`);
  process.exit(2);
}

const changed = new Set(
  [
    git('diff', '--name-only', mergeBase, 'HEAD'),
    git('diff', '--name-only', 'HEAD'),
    git('ls-files', '--others', '--exclude-standard'),
  ]
    .join('\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((file) => fs.existsSync(file)),
);

const isTest = (file) => /^tests\/.*\.test\.tsx?$/.test(file);
const isSchema = (file) => /^server\/db\/(pg-)?migrations\/.*\.sql$/.test(file);
const isWrapper = (file) => /^scripts\/[^/]+\.sh$/.test(file);
const transitive = process.argv.includes('--transitive');

/**
 * The tests that import a changed file *directly* — a static `from '…'` or a
 * dynamic `import('…')` in the test file itself, or in a `tests/` helper it
 * imports. Deliberately not the whole module graph: `policy.ts` and the router
 * sit under the server every HTTP suite boots, so the transitive closure of
 * almost any server change is most of the suite, which is the cost this script
 * exists to stop paying on every commit. `--transitive` asks vitest for the
 * wide answer when a change genuinely needs it.
 */
/** The relative imports of a file that run code: static (not `import type`), side-effect and dynamic. */
function runtimeImportsOf(file, text = fs.readFileSync(file, 'utf8')) {
  const out = [];
  const add = (spec) => out.push(path.normalize(path.join(path.dirname(file), spec)));
  // A static import, skipped when it is `import type`: that is erased before the
  // test runs, so a test naming a type from a changed module exercises none of it.
  for (const match of text.matchAll(/(?:^|\n)\s*(import|export)\s+(type\s+)?[^;'"]*?\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]/g)) {
    if (!match[2]) add(match[3]);
  }
  // A side-effect import and a dynamic one always run code.
  for (const match of text.matchAll(/(?:^|\n)\s*import\s+['"](\.{1,2}\/[^'"]+)['"]/g)) add(match[1]);
  for (const match of text.matchAll(/import\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]/g)) add(match[1]);
  return out;
}
function importsOf(file) {
  const text = fs.readFileSync(file, 'utf8');
  const out = runtimeImportsOf(file, text);
  // A test that reads a file's source by its repository path (`fs.readFileSync('server/…/plan.ts', …)`) asserts on
  // that file as surely as one that imports it. Missing it let a refactor pass this selection and fail the released
  // SHA's full gate (Deploy 47017058471: tests/instructionReferee.test.ts reads release/plan.ts as text).
  // A root-level file read the same way counts too: fe20995 changed package.json's test:pg and went red on
  // tests/factoryPermissions.test.ts, which reads package.json as text and was not selected.
  for (const match of text.matchAll(/readFileSync\(\s*['"]((?:server|scripts|client|bench|\.github)\/[^'"]+|[\w.-]+\.(?:json|md|ya?ml|toml))['"]/g)) out.push(path.normalize(match[1]));
  return out;
}
const testFiles = fs.readdirSync('tests').filter((name) => /\.test\.tsx?$/.test(name)).map((name) => `tests/${name}`);
const helperChanged = (file) => file.startsWith('tests/') && !isTest(file) && changed.has(file);
const directlyCovering = testFiles.filter((test) => {
  if (changed.has(test)) return true;
  const imports = importsOf(test);
  return imports.some((target) => changed.has(target) || helperChanged(target));
});

const guards = [
  ...ALWAYS_RUN,
  ...([...changed].some(isSchema) ? WHEN_SCHEMA_CHANGES : []),
  ...([...changed].some(isWrapper) ? WHEN_WRAPPERS_CHANGE : []),
  ...([...changed].some((f) => f.startsWith('.github/workflows/')) ? WHEN_WORKFLOWS_CHANGE : []),
]
  .filter((file) => fs.existsSync(file) && !directlyCovering.includes(file));

/** A relative import as written (`./x.ts`, `./x.js`, `./x`) to the file that exists, or null. */
function resolveSource(spec) {
  for (const candidate of [spec, spec.replace(/\.js$/, '.ts'), spec.replace(/\.jsx$/, '.tsx'), `${spec}.ts`, `${spec}.tsx`, path.join(spec, 'index.ts')]) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // not this one
    }
  }
  return null;
}
const runtimeImportCache = new Map();
/**
 * Whether running this test opens the database: a runtime import chain from it
 * reaches server/db/. Type-only imports are erased and do not count. Every
 * repository and almost every service reaches it, which is right: those are
 * exactly the tests whose answer can depend on the backend.
 */
function reachesDatabase(test) {
  const seen = new Set([test]);
  const queue = [test];
  while (queue.length) {
    const file = queue.shift();
    if (file.startsWith('server/db/')) return true;
    let imports = runtimeImportCache.get(file);
    if (!imports) {
      imports = runtimeImportsOf(file).map(resolveSource).filter(Boolean);
      runtimeImportCache.set(file, imports);
    }
    for (const next of imports) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

const postgresOnly = process.argv.includes('--postgres');
const postgresSelection = [...directlyCovering, ...guards].filter(reachesDatabase);

console.log(`test:impacted: ${changed.size} changed file(s) since ${base} (${mergeBase.slice(0, 7)})`);
console.log(`  tests covering them directly: ${directlyCovering.length}`);
console.log(`  structural guards: ${guards.join(', ') || 'none'}`);
console.log(`  reaching the database (the Postgres selection): ${postgresSelection.length}`);

const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
function run(args) {
  const result = spawnSync(process.execPath, [vitest, ...args], { stdio: 'inherit' });
  return result.status ?? 1;
}

if (postgresOnly) {
  // The Postgres pass: the database-reaching part of the selection, on Postgres.
  if (listOnly) {
    for (const file of postgresSelection) console.log(`${file}  (postgres)`);
    process.exit(0);
  }
  if (postgresSelection.length === 0) {
    console.log('test:impacted: no selected test reaches the database; nothing to run on Postgres.');
    process.exit(0);
  }
  if (!process.env.BRAIN_TEST_DATABASE_URL) {
    // A throwaway loopback cluster, as `npm run test:pg` has always used.
    const result = spawnSync('sh', ['scripts/test-postgres.sh', 'run', '--', process.execPath, ...process.argv.slice(1)], { stdio: 'inherit' });
    process.exit(result.status ?? 1);
  }
  const partition = process.env.IMPACTED_POSTGRES_PARTITION;
  const shard = partition && partition !== '1/1' ? [`--shard=${partition}`] : [];
  process.exit(run(['run', ...shard, ...postgresSelection]));
}

if (transitive) {
  // vitest's own module-graph selection, for a change whose reach is wide.
  const args = listOnly
    ? ['list', '--filesOnly', '--changed', mergeBase, '--passWithNoTests']
    : ['run', '--changed', mergeBase, '--passWithNoTests'];
  const status = run(args);
  if (listOnly) {
    for (const file of guards) console.log(`${file}  (guard)`);
    process.exit(0);
  }
  process.exit(run(['run', ...guards]) || status);
}

const selected = [...directlyCovering, ...guards];
if (listOnly) {
  for (const file of directlyCovering) console.log(file);
  for (const file of guards) console.log(`${file}  (guard)`);
  for (const file of postgresSelection) console.log(`${file}  (postgres)`);
  process.exit(0);
}
if (postgresSelection.length && !process.env.BRAIN_TEST_DATABASE_URL) {
  console.log(`  ${postgresSelection.length} of them reach the database: \`npm run test:pg\` runs those on Postgres, and the PR check \`Postgres (impacted)\` gates the merge on them.`);
}
if (selected.length === 0) {
  console.log('test:impacted: nothing to run.');
  process.exit(0);
}
process.exit(run(['run', ...selected]));
