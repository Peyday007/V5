/**
 * Would the dispatcher route this bin now? The router's own answer, for a reader that is not the dispatcher.
 *
 * The idle watchdog (`services/engineering/watchdog.ts`) used to decide "executable work beside idle capacity" from
 * SQL time windows over the dispatcher's past refusals, against a fleet-wide count of eligible surfaces. The
 * dispatcher decides per bin, through `routeBin` over one `fleetSnapshot` — per-account and per-Routine targets,
 * project membership, family, pin, productivity. Whenever the two disagreed (a bin whose only serving accounts sat at
 * their target, beside free surfaces in projects that do not serve it), the watchdog read "unexplainedly idle", asked
 * for a dispatch tick, the tick correctly fired nothing, and the identical reading recurred — 53 times on unchanged
 * input (EXECUTION:dispatch_idle_with_executable_work#3).
 *
 * This asks `routeBin` itself, the same call the dispatcher's re-arm makes over the same snapshot, so there is no
 * second routing rule to fall behind the first. Read-only: it records nothing and fires nothing.
 */
import type { Bin } from '../../domain/types.ts';
import { binNeedsWeb } from '../../repos/bins.ts';
import { fleetSnapshot, type FleetSnapshot } from './candidates.ts';
import { routeBin, type RoutingRefusal } from './router.ts';

export interface RoutableReading {
  /** False when no Routine is registered: the dispatcher then falls back to its environment trigger, unrouted. */
  consulted: boolean;
  /** Bins `routeBin` would accept now. */
  routable: string[];
  /** Bins `routeBin` refuses now, with the refusal that names their limit. */
  refused: { binId: string; refusal: RoutingRefusal; reason: string }[];
  /** The distinct surfaces the router would choose for the routable bins. */
  surfaces: number;
}

export async function routableNow(bins: readonly Bin[], snapshot?: FleetSnapshot, now = new Date()): Promise<RoutableReading> {
  const fleet = snapshot ?? (await fleetSnapshot(now));
  if (fleet.candidates.length === 0) {
    return { consulted: false, routable: bins.map((bin) => bin.id), refused: [], surfaces: 0 };
  }
  const nowIso = now.toISOString();
  const webBlocked = fleet.candidates.some((candidate) => candidate.webBlocked);
  const routable: string[] = [];
  const refused: RoutableReading['refused'] = [];
  const chosen = new Set<string>();
  for (const bin of bins) {
    const needsWeb = webBlocked ? await binNeedsWeb(bin).catch(() => true) : true;
    const decision = routeBin({
      bin,
      candidates: fleet.candidates,
      fleetPolicy: fleet.fleetPolicy,
      fleetInFlight: fleet.fleetInFlight,
      factoryInFlight: fleet.factoryInFlight,
      now: nowIso,
      needsWeb,
    });
    if (decision.ok) {
      routable.push(bin.id);
      chosen.add(decision.routine.id);
    } else {
      refused.push({ binId: bin.id, refusal: decision.refusal, reason: decision.reason });
    }
  }
  return { consulted: true, routable, refused, surfaces: chosen.size };
}

/**
 * The routing reading as evidence a production row carries (repair F3 of EXECUTION:dispatch_idle_with_executable_work#3).
 *
 * The first form recorded only "N executable, M eligible": whether the reading's bins were router refusals or the
 * purpose/work-type gap (a PLAN_VERIFY item in a PLAY_RESEARCH bin no worker claims) was argued in comments and could
 * not be read back from the intervention row. Every idle row now names both halves: the refusals that limit the rest,
 * by kind, and the bins the router would route, by kind and purpose — so the next reading shows which stranding path
 * it is, rather than a diagnosis no row supports.
 */
export function routingSummary(reading: Pick<RoutableReading, 'consulted' | 'routable' | 'refused' | 'surfaces'>, labelOf: (binId: string) => string): string {
  const count = (keys: string[]) => {
    const tally = new Map<string, number>();
    for (const key of keys) tally.set(key, (tally.get(key) ?? 0) + 1);
    return [...tally.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([key, n]) => `${key}=${n}`).join(', ');
  };
  const routed = reading.routable.length === 0 ? 'none' : `${reading.routable.length} (${count(reading.routable.map(labelOf))})`;
  const limited = reading.refused.length === 0 ? 'none' : `${reading.refused.length} (${count(reading.refused.map((one) => one.refusal))})`;
  return reading.consulted
    ? `Router: routable ${routed} on ${reading.surfaces} surface(s); limited ${limited}.`
    : `Router not consulted (no Routine registered): ${routed} unrouted.`;
}
