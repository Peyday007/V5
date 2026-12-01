/**
 * GET /api/intents — the governing owner intents as this Brain stores them (§128): each intent's versions and
 * digests, every requirement with its provenance and validity, and every bound artifact with whether it is current or
 * stale and why. The repository snapshot (`objectives/intents/registry.json`) must carry the same digests. Brain
 * administrators only: it is the owner's own words.
 */
import { Router } from 'express';
import { handler, requireBrainAdmin } from './helpers.ts';

export const intentsRouter = Router();

intentsRouter.get(
  '/intents',
  handler(async () => {
    await requireBrainAdmin();
    const { fidelityStatus } = await import('../services/intent/gate.ts');
    return fidelityStatus();
  }),
);
