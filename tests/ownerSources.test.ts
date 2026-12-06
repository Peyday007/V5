/**
 * The contract every owner-message adapter keeps (scripts/owner-sources/<provider>.json; owner, 2026-12-06).
 *
 * An adapter decides whose words count as the owner's, so each one is held to the same test with records in its own
 * provider's shape: the message a person typed is proven, and everything a machine wrote is not. Adding a provider
 * adds two data files — the adapter and its fixtures — and this file runs against them unchanged.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript module without type declarations
import { ADAPTER_DIR, adapterProblems, evaluateMessage, loadAdapters, PROVIDER_HOSTS } from '../scripts/merge-judge.mjs';

interface Fixtures {
  claim: { provider: string; conversationId: string; messageId: string };
  human: { conversation: unknown; message: unknown; text: string };
  machine: { name: string; conversation?: unknown; message?: unknown }[];
}

const providers = fs.readdirSync(ADAPTER_DIR).map((f) => /^([a-z][a-z0-9]{1,30})\.json$/.exec(f)?.[1]).filter((p): p is string => !!p);

describe('every owner-message adapter keeps the contract', () => {
  it('there is an adapter, every file in the directory is data, and each adapter is one the judge\'s script loads', () => {
    expect(providers).toContain('anthropic');
    expect(fs.readdirSync(ADAPTER_DIR).filter((f) => !f.endsWith('.json'))).toEqual([]);
    expect(Object.keys(loadAdapters()).sort()).toEqual([...providers].sort());
  });

  for (const provider of providers) {
    describe(provider, () => {
      const spec = JSON.parse(fs.readFileSync(`${ADAPTER_DIR}/${provider}.json`, 'utf8'));
      const fixtures = JSON.parse(fs.readFileSync(`${ADAPTER_DIR}/${provider}.fixtures.json`, 'utf8')) as Fixtures;

      it('stays inside the limits: a listed provider and host, no credential of its own, a mark of the provider\'s record', () => {
        expect(adapterProblems(spec, provider)).toEqual([]);
        expect(PROVIDER_HOSTS[provider]).toContain(spec.host);
        expect(Object.keys(spec.message.forbid ?? []).length).toBeGreaterThan(0);
      });

      it('proves the message a person typed, and returns it whole', () => {
        expect(fixtures.claim.provider).toBe(provider);
        const got = evaluateMessage(spec, fixtures.human.conversation, fixtures.human.message, fixtures.claim);
        expect(got).toMatchObject({ provider, conversationId: fixtures.claim.conversationId, messageId: fixtures.claim.messageId, typedByHuman: true, text: fixtures.human.text });
        expect(got.evidence[0]).toBe(`read from ${spec.host}`);
      });

      it('does not prove anything a machine wrote: tools, hooks, other agents, schedules, machine-started conversations', () => {
        expect(fixtures.machine.length).toBeGreaterThanOrEqual(5);
        expect(fixtures.machine.some((m) => m.message !== undefined)).toBe(true);
        expect(fixtures.machine.some((m) => m.conversation !== undefined)).toBe(true);
        for (const m of fixtures.machine) {
          const got = evaluateMessage(spec, m.conversation ?? fixtures.human.conversation, m.message ?? fixtures.human.message, fixtures.claim);
          expect(got, m.name).toMatchObject({ typedByHuman: false, text: null });
          expect(got.evidence.length, m.name).toBeGreaterThan(0);
        }
      });

      it('fails closed when the provider returned nothing, or something else', () => {
        for (const [conversation, message] of [[null, fixtures.human.message], [fixtures.human.conversation, null], [null, null], ['text', 7], [{}, {}]]) {
          expect(evaluateMessage(spec, conversation, message, fixtures.claim)).toMatchObject({ typedByHuman: false, text: null });
        }
        // The typed message is not proof for a different claim.
        expect(evaluateMessage(spec, fixtures.human.conversation, fixtures.human.message, { ...fixtures.claim, messageId: 'another-message-id' }).typedByHuman).toBe(false);
        expect(evaluateMessage(spec, fixtures.human.conversation, fixtures.human.message, { ...fixtures.claim, conversationId: 'another-conversation' }).typedByHuman).toBe(false);
      });
    });
  }
});
