/**
 * The §82 transfer in the standing world-expansion pass (W-8).
 *
 * A design a held opening shows working — its payer and its way of being paid
 * established by gated claims — is a precedent. Goal construction carried it to
 * other buyers only while a live goal was being planned, so a mechanism proven
 * in one industry was never offered to the rest of the map. Here the kernel
 * carries each held precedent's design to the buyer populations on the map
 * that are not its own, as a research ASK: an ordinary SCAN round whose bucket
 * names the design and the precedent, opened through `openAsks` like a role
 * question — no second pipeline, no new purpose, no migration.
 *
 * Never a fact. Nothing here writes a node, a fact or an opening: the question
 * says the transfer is a hypothesis, names each material difference the
 * precedent leaves unbridged (`TRANSFER_MATERIAL`), and what research finds is
 * absorbed through the gate like every other answer.
 *
 * One ask per (population, design, precedent), ever: the round key is the
 * subject and the bucket.
 */
import { heldPrecedents, PRICE_SHOWN_FIELDS, shownWorking, TRANSFER_MATERIAL } from '../cash/construct.ts';
import { defaultDesign, describeDesign, designKey, FUNDING, AGGREGATION, REPEAT, STRUCTURE_KEYS, type Design } from '../cash/properties.ts';
import { designToPosition } from './construction/designs.ts';
import { positionKey } from './construction/businesses.ts';
import { pathOf } from '../../domain/industry.ts';
import { EQUIPMENT_WORDS } from '../../domain/construction.ts';
import { normalizeName } from '../../domain/naming.ts';
import { epistemicStatusOf } from '../../domain/researchIntegrity.ts';
import { cardFactsForProject } from '../../repos/cashCardFacts.ts';
import { paidOpportunityIds } from '../../repos/cashLedger.ts';
import { claimsByIds } from '../../repos/research.ts';
import type { Ask } from './allocate.ts';
import type { GraphSnapshot } from './graph.ts';
import type { CashOpportunity, ResearchClaim } from '../../domain/types.ts';

const TRANSFER_BUCKET = 'transfer:';

/** `transfer:<BASE>/<FUNDING>/<AGGREGATION>/<REPEAT>:<precedent opportunity id>`. */
export function transferBucketId(design: Design, precedentId: string): string {
  return `${TRANSFER_BUCKET}${designKey(design)}:${precedentId}`;
}

/** The design and precedent a transfer bucket names, or null for any other bucket. */
export function transferOfBucket(bucketId: string | null): { design: Design; precedentId: string } | null {
  if (!bucketId || !bucketId.startsWith(TRANSFER_BUCKET)) return null;
  const rest = bucketId.slice(TRANSFER_BUCKET.length);
  const at = rest.indexOf(':');
  if (at < 0) return null;
  const [base, funding, aggregation, repeat] = rest.slice(0, at).split('/');
  const precedentId = rest.slice(at + 1);
  if (!precedentId) return null;
  const known = <T extends string>(set: readonly T[], value: string | undefined): value is T => value !== undefined && (set as readonly string[]).includes(value);
  if (!known(STRUCTURE_KEYS, base) || !known(FUNDING, funding) || !known(AGGREGATION, aggregation) || !known(REPEAT, repeat)) return null;
  return { design: { base, funding, aggregation, repeat }, precedentId };
}

/** One held precedent: the opening and the design it shows working. */
export interface HeldPrecedent {
  opportunity: CashOpportunity;
  design: Design;
}

function transferNameKey(text: string | null | undefined): string {
  return normalizeName(text?.normalize('NFKC').replace(/[^\p{L}\p{N}\p{M}]+/gu, ' '));
}

/** A card's filing label can outlive the claim that established it. */
function currentTransferEvidence(claim: ResearchClaim, now: string): boolean {
  if (!claim.accepted || !claim.sourced || claim.validationState !== 'SOURCED' || claim.derived ||
      !claim.sourceUrl?.trim() || !claim.evidenceExcerpt?.trim()) return false;
  if (claim.contradictionState === 'CONTESTED' ||
      (claim.reconciliation === 'CONTRADICTS' && claim.contradictionKind === 'DIRECT_FACTUAL_CONFLICT')) return false;
  const status = epistemicStatusOf({
    id: claim.id,
    claim_type: claim.claimType,
    accepted: Number(claim.accepted),
    contradiction_state: claim.contradictionState,
    retrieval_state: claim.retrievalState,
    valid_until: claim.validUntil,
    invalidation_met_at: claim.invalidationMetAt,
    derived: Number(claim.derived),
    source_url: claim.sourceUrl,
    evidence_excerpt: claim.evidenceExcerpt,
    source_date: claim.sourceDate,
    retrieved_at: claim.retrievedAt,
    primary_source: Number(claim.primarySource),
    source_group: claim.sourceGroup,
  }, claim.validUntil?.length === 10 ? now.slice(0, 10) : now);
  return status === 'OBSERVED' || status === 'VERIFIED';
}

/** Held precedents in portfolio order, retaining choices for target-specific eligibility. */
export async function precedentsIn(snapshot: GraphSnapshot): Promise<HeldPrecedent[]> {
  const held = snapshot.opportunities.filter((one) => !one.duplicateOfId && one.state !== 'DECLINED' && one.state !== 'ARCHIVED');
  if (held.length === 0) return [];
  const heldIds = new Set(held.map((one) => one.id));
  const [facts, paid] = await Promise.all([
    cardFactsForProject(snapshot.projectId),
    paidOpportunityIds(snapshot.projectId),
  ]);
  const linked = facts.filter((fact) =>
    heldIds.has(fact.opportunityId) && !paid.has(fact.opportunityId) &&
    fact.kind === 'EVIDENCE' && fact.claimId && (fact.field === 'payer' || PRICE_SHOWN_FIELDS.includes(fact.field)),
  );
  const claimIds = [...new Set(linked.map((fact) => fact.claimId!))];
  const claims = await claimsByIds(claimIds);
  const current = new Set(claims.filter((claim) => currentTransferEvidence(claim, snapshot.at)).map((claim) => claim.id));
  const shown = shownWorking(linked.filter((fact) => current.has(fact.claimId!)), paid);
  return held.flatMap((opportunity) =>
    Array.from(heldPrecedents([opportunity], shown).keys(), (base) => ({ opportunity, design: defaultDesign(base) })),
  );
}

/**
 * The transfer asks a snapshot supports, at most `limit`. Pure.
 *
 * A target is a live BUYER_TYPE subject that is not the precedent's own
 * population: not its payer by name, and not under the map root the precedent
 * was filed in. Use the first eligible precedent per design for each target.
 * Already-asked (subject, bucket) pairs are skipped. Ordered by
 * when Brain came to know the population, then by precedent, so each pass
 * reaches a new population before it repeats one with another design.
 */
export function transferAsks(input: { snapshot: GraphSnapshot; precedents: readonly HeldPrecedent[]; limit: number }): Ask[] {
  const room = Math.max(0, Math.trunc(input.limit));
  if (room === 0 || input.precedents.length === 0) return [];
  const { snapshot } = input;
  const byId = new Map(snapshot.nodes.map((one) => [one.id, one]));
  const rootOf = (nodeId: string | null): string | null => {
    let current = nodeId ? byId.get(nodeId) : undefined;
    const seen = new Set<string>();
    while (current && current.parentId && !seen.has(current.id)) {
      seen.add(current.id);
      current = byId.get(current.parentId);
    }
    return current?.id ?? null;
  };
  const asked = new Set(snapshot.rounds.filter((one) => one.nodeId && one.bucketId).map((one) => `${one.nodeId}|${one.bucketId}`));
  const byDesign = new Map<string, Array<HeldPrecedent & { payer: string; industry: string; root: string | null }>>();
  for (const one of input.precedents) {
    const key = designKey(one.design);
    const group = byDesign.get(key) ?? [];
    group.push({
      ...one,
      payer: transferNameKey(one.opportunity.payer),
      industry: transferNameKey(one.opportunity.industry),
      root: rootOf(one.opportunity.industryNodeId),
    });
    byDesign.set(key, group);
  }
  const populations = snapshot.nodes
    .filter((one) => one.kind === 'BUYER_TYPE' && one.retiredAt === null)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const out: Ask[] = [];
  for (const node of populations) {
    const root = rootOf(node.id);
    const rootName = root ? transferNameKey(byId.get(root)?.name) : '';
    const payer = transferNameKey(node.name);
    for (const [design, precedents] of byDesign) {
      const one = precedents.find((candidate) =>
        (!candidate.payer || candidate.payer !== payer) &&
        (!candidate.opportunity.industryNodeId || candidate.root !== root) &&
        (!candidate.industry || candidate.industry !== rootName),
      );
      if (!one) continue;
      const precedent = one.opportunity;
      const bucketId = transferBucketId(one.design, precedent.id);
      if (asked.has(`${node.id}|${bucketId}`)) continue;
      const path = pathOf(node.id, byId);
      const position = designToPosition(one.design, EQUIPMENT_WORDS.test(`${precedent.title} ${node.name}`));
      out.push({
        purpose: 'SCAN',
        nodeId: node.id,
        bucketId,
        opportunityId: null,
        round: 1,
        rank: 500,
        subject: path.join(' → '),
        since: node.createdAt,
        why:
          `A held opening ("${precedent.title.slice(0, 120)}") shows the design ${design} ` +
          `(position ${positionKey(position)}) working for ${precedent.payer ?? 'its buyers'}; it has never been asked of ` +
          `${node.name}. A transfer is a hypothesis: it must bridge ${TRANSFER_MATERIAL.join(', ')}.`,
      });
      if (out.length >= room) return out;
    }
  }
  return out;
}

/** The words a transfer round is composed from, for `openAsks`. */
export function transferWords(design: Design, precedent: CashOpportunity, path: readonly string[]): {
  design: string;
  position: string;
  differences: readonly string[];
} {
  const position = designToPosition(design, EQUIPMENT_WORDS.test(`${precedent.title} ${path.join(' ')}`));
  return {
    design: describeDesign(design),
    position: positionKey(position),
    differences: TRANSFER_MATERIAL,
  };
}
