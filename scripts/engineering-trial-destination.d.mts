export interface PrivateTrialDestination {
  repo: string;
  id: string;
  url: string;
}

export const PRIVATE_TRIAL_REMOTE: string;
export function verifyPrivateTrialDestination(root: string): PrivateTrialDestination | null;
export function privateTrialGitArgs(root: string, destination: PrivateTrialDestination): string[];
