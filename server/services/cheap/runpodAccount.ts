/**
 * The RunPod account's money, read from RunPod (§108): the balance, what it is
 * spending per hour, and how long the balance lasts at that rate.
 *
 * Production, 2026-11-12: balance $15.48 at $0.196/h — about 79 hours. RunPod
 * deletes every pod when the balance reaches zero (2026-11-10), so the runway
 * is the number that decides whether a GPU change is affordable at all.
 */
import type { Fetch } from './runpod.ts';

export interface AccountReading {
  balance: number | null;
  spendPerHour: number | null;
  /** Hours the balance lasts at the current spend; null when either is unknown or nothing is spent. */
  runwayHours: number | null;
  error: string | null;
}

export function runway(balance: number | null, spendPerHour: number | null): number | null {
  if (balance === null || spendPerHour === null || spendPerHour <= 0) return null;
  return balance / spendPerHour;
}

function billingNumber(value: unknown): number | null {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : null;
}

export async function accountReading(apiKey: string, fetchImpl: Fetch = fetch): Promise<AccountReading> {
  try {
    const res = await fetchImpl('https://api.runpod.io/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ query: '{ myself { clientBalance currentSpendPerHr } }' }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return { balance: null, spendPerHour: null, runwayHours: null, error: `HTTP ${res.status}` };
    const body = (await res.json()) as { data?: { myself?: { clientBalance?: unknown; currentSpendPerHr?: unknown } }; errors?: { message: string }[] };
    const me = body.data?.myself;
    if (!me) return { balance: null, spendPerHour: null, runwayHours: null, error: body.errors?.[0]?.message ?? `HTTP ${res.status}` };
    const balance = billingNumber(me.clientBalance);
    const rate = billingNumber(me.currentSpendPerHr);
    const spend = rate !== null && rate >= 0 ? rate : null;
    const error = balance === null || spend === null ? 'RunPod account billing telemetry is incomplete' : null;
    return { balance, spendPerHour: spend, runwayHours: runway(balance, spend), error };
  } catch (error) {
    return { balance: null, spendPerHour: null, runwayHours: null, error: (error as Error).message };
  }
}
