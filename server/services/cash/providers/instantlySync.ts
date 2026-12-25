/**
 * Replies from the owner's Instantly unibox, as evidence on the deal they
 * answer (§94).
 *
 * A contact Brain made through Instantly is recorded with the lead's id as
 * its reference (`perform.ts` stores the provider receipt). A received email
 * on Brain's campaign carries that lead id, so the reply is matched to the
 * contact by a row, never by guessing from an address. A shared reference
 * on one deal retains an unbound receipt; across deals it stays unmatched.
 * Each becomes one
 * `BUYER_REPLIED` observation from the PROVIDER, keyed by the email id, so a
 * second pass records nothing twice. Auto-replies (out-of-office) are not a
 * buyer's answer and are skipped. A provider's mutable mailbox label (even
 * won/lost) is NOT a written acceptance or rejection of this offer. Keep
 * status readings and unattributed receipts in the existing cash event
 * history, separate from the contact-bound reply and any actual agreement.
 * Never infer delivery/exposure or paid conversion from campaign activity.
 *
 * Read-only toward Instantly: nothing is sent, marked or moved there.
 */
import { contactEvidenceRef } from '../../../domain/cashJourney.ts';
import { recordCashEvidenceEventOnce } from '../../../repos/cashMode.ts';
import { contactByReference } from '../../../repos/cashActions.ts';
import { recordObservation } from '../journey/deal.ts';
import { messagingConfig } from './config.ts';
import { ensureBrainCampaign, readInstantlyReplies } from './instantly.ts';
import type { FetchLike } from './http.ts';

export interface ReplySyncReport {
  /** Distinct provider email IDs read on this pass, not raw page rows. */
  read: number;
  recorded: number;
  /** No accepted/declined buyer observations are minted from provider labels. Kept for report compatibility. */
  answers: number;
  /** No exact matched contact (possibly a known deal with multiple contacts). */
  unmatched: number;
  autoReplies: number;
  /** Observed email IDs whose source scope or occurrence time cannot bind an
   * observation. Return diagnostics without assigning a guessed buyer/deal. */
  unattributed: { emailId: string; campaignId: string | null; reason: 'UNVERIFIED_CAMPAIGN' | 'MISSING_OR_INVALID_EVENT_TIME' | 'CONFLICTING_EMAIL_ID' | 'UNVERIFIED_REPLY_TYPE' | 'NO_MATCHED_CONTACT' | 'AMBIGUOUS_CONTACT' | 'OBSERVATION_BINDING_CONFLICT' | 'OBSERVATION_REFUSED' }[];
  skipped: string | null;
}

export async function syncInstantlyReplies(projectId: string, options: { fetch?: FetchLike; env?: NodeJS.ProcessEnv } = {}): Promise<ReplySyncReport> {
  const report: ReplySyncReport = { read: 0, recorded: 0, answers: 0, unmatched: 0, autoReplies: 0, unattributed: [], skipped: null };
  const config = messagingConfig(options.env ?? process.env);
  if (config.provider !== 'instantly' || !config.configured) {
    report.skipped = 'Instantly is not the configured messaging provider';
    return report;
  }
  // Only Brain's own campaign: the owner's other campaigns' replies are not Brain's deals.
  const campaign = await ensureBrainCampaign({ ...options, create: false });
  if (!campaign.ok) {
    report.skipped = campaign.reason;
    return report;
  }
  const replies = await readInstantlyReplies({ campaignId: campaign.id, ...options });
  if (!replies.ok) {
    report.skipped = replies.reason;
    return report;
  }
  for (const reply of replies.replies) {
    report.read += 1;
    const defect = reply.receiptConflict ? 'CONFLICTING_EMAIL_ID'
      : reply.campaignId !== campaign.id ? 'UNVERIFIED_CAMPAIGN'
      : reply.at === null ? 'MISSING_OR_INVALID_EVENT_TIME'
      : reply.autoReply === null ? 'UNVERIFIED_REPLY_TYPE' : null;
    // Persist a scoped *reading*, before attribution. Even a defect, an auto
    // reply or an unmatched lead remains auditable. Do not store addresses,
    // contents or provider credentials. Status changes are separate readings,
    // not backdated buyer answers; identical replays are one event.
    const detail = {
      provider: 'instantly', emailId: reply.emailId, requestedCampaignId: campaign.id,
      campaignId: reply.campaignId, leadId: reply.leadId, eventAt: reply.at,
      autoReply: reply.autoReply, interestStatus: reply.interestStatus,
      receiptConflict: reply.receiptConflict === true, receiptVariants: reply.receiptVariants ?? [], defect,
    };
    await recordCashEvidenceEventOnce({
      projectId, kind: 'CASH_PROVIDER_REPLY_RECEIPT', actorRef: 'BRAIN',
      summary: 'Instantly reply metadata reading; not an agreement, delivery or cohort observation.',
      receiptKey: JSON.stringify(detail), detail,
    });
    if (defect) {
      report.unmatched += 1;
      report.unattributed.push({ emailId: reply.emailId, campaignId: reply.campaignId, reason: defect });
      continue;
    }
    // Keep the occurrence time source-bound; never allow recordObservation to
    // default it to the current ingestion time.
    const observedAt = reply.at;
    if (observedAt === null) continue;
    if (reply.autoReply) {
      report.autoReplies += 1;
      continue;
    }
    const contact = reply.leadId ? await contactByReference(projectId, reply.leadId) : null;
    const retainAttribution = async (reason: 'NO_MATCHED_CONTACT' | 'AMBIGUOUS_CONTACT' | 'OBSERVATION_BINDING_CONFLICT' | 'OBSERVATION_REFUSED') => {
      report.unattributed.push({ emailId: reply.emailId, campaignId: reply.campaignId, reason });
      const attribution = { ...detail, reason, candidateOpportunityId: contact?.opportunityId ?? null, candidateContactId: contact?.id ?? null };
      await recordCashEvidenceEventOnce({
        projectId, kind: 'CASH_PROVIDER_REPLY_ATTRIBUTION', actorRef: 'BRAIN',
        summary: 'Reply attribution unresolved; preserve source history without guessing offer or buyer.',
        receiptKey: JSON.stringify(attribution), detail: attribution,
      });
    };
    if (!contact) {
      report.unmatched += 1;
      await retainAttribution('NO_MATCHED_CONTACT');
      continue;
    }
    if (!contact.id) {
      report.unmatched += 1;
      await retainAttribution('AMBIGUOUS_CONTACT');
    } // Deal known, exact contact still unresolved.
    const contactId = contact.id ?? 'ambiguous';
    const evidenceRef = contactEvidenceRef(`instantly:email:${reply.emailId}`, contactId);
    const requestKey = `observation:instantly:${reply.emailId}`;
    const written = await recordObservation({
      opportunityId: contact.opportunityId,
      kind: 'BUYER_REPLIED',
      source: 'PROVIDER',
      evidenceRef,
      channel: 'email (Instantly)',
      observedAt,
      note: 'A reply in the Instantly unibox to the lead Brain added for this deal.',
      actorRef: 'BRAIN',
      requestKey,
    });
    // Idempotent insertion can return an earlier row under the same project
    // key. A later changed lead/contact must not be silently reattributed
    // to a different deal when the generic reply was not bound to it.
    const held = written.ok ? written.value : null;
    if (!held || held.projectId !== projectId || held.opportunityId !== contact.opportunityId
      || held.kind !== 'BUYER_REPLIED' || held.source !== 'PROVIDER' || held.recordedBy !== 'BRAIN'
      || held.requestKey !== requestKey || held.evidenceRef !== evidenceRef
      || Date.parse(held.observedAt) !== Date.parse(observedAt)) {
      if (contact.id) report.unmatched += 1;
      await retainAttribution(written.ok ? 'OBSERVATION_BINDING_CONFLICT' : 'OBSERVATION_REFUSED');
      continue;
    }
    if (written.ok && written.message === 'Recorded.') report.recorded += 1;

  }
  return report;
}
