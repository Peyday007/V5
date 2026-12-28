// Shared by the trial CLI and its finish hook. Configuration carries only public
// GitHub identifiers. Authentication comes from the actor's existing connection.
import { spawnSync } from 'node:child_process';

export const PRIVATE_TRIAL_REMOTE = 'engineering-trial-private-verified';

export function verifyPrivateTrialDestination(root) {
  const repo = process.env.ENGINEERING_TRIAL_PRIVATE_REPO;
  const id = process.env.ENGINEERING_TRIAL_PRIVATE_REPO_ID;
  if (repo === undefined && id === undefined) return null;
  if (!repo || !/^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9_.-]+$/.test(repo) ||
      repo.endsWith('.git') || !id || !/^[1-9][0-9]*$/.test(id) ||
      !Number.isSafeInteger(Number(id))) {
    throw new Error('private trial destination requires an exact GitHub owner/repo and numeric repository ID');
  }
  if (process.env.ENGINEERING_TRIAL_STORE) {
    throw new Error('private trial destination cannot be combined with the local test store');
  }

  const result = spawnSync('gh', ['api', '--hostname', 'github.com', `repos/${repo}`], {
    cwd: root, encoding: 'utf8', timeout: 20_000, maxBuffer: 1 << 20,
  });
  let details;
  try {
    if (result.status === 0) details = JSON.parse(result.stdout);
  } catch {
    // Unreadable metadata cannot establish the destination.
  }
  const url = `https://github.com/${repo}.git`;
  if (details?.full_name !== repo || details.id !== Number(id) || details.visibility !== 'private' ||
      details.private !== true || details.clone_url !== url || details.permissions?.pull !== true ||
      details.permissions?.push !== true || details.archived === true || details.disabled === true) {
    throw new Error('could not verify the exact private trial destination and actor read/write metadata');
  }
  return { repo, id, url };
}

export function privateTrialGitArgs(root, destination) {
  const args = [
    '-c', 'http.followRedirects=false',
    '-c', `remote.${PRIVATE_TRIAL_REMOTE}.url=${destination.url}`,
    '-c', `remote.${PRIVATE_TRIAL_REMOTE}.pushurl=${destination.url}`,
  ];
  // The temporary remote must have exactly one URL in each direction.
  // Explicit pushurl disables pushInsteadOf; check ordinary insteadOf too.
  const checks = [
    ['config', '--get-all', `remote.${PRIVATE_TRIAL_REMOTE}.url`],
    ['config', '--get-all', `remote.${PRIVATE_TRIAL_REMOTE}.pushurl`],
    ['ls-remote', '--get-url', PRIVATE_TRIAL_REMOTE],
  ];
  for (const check of checks) {
    const checked = spawnSync('git', [...args, ...check], {
      cwd: root, encoding: 'utf8', timeout: 5_000, maxBuffer: 4096,
    });
    if (checked.status !== 0 || checked.stdout.trim() !== destination.url) {
      throw new Error('private trial Git endpoint does not match the verified repository');
    }
  }
  return args;
}
