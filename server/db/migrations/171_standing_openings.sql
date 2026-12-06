-- brain:rebuild-without-foreign-keys
--
-- ---------------------------------------------------------------------------
-- AN OPENING MAY BE FILED UNDER THE STANDING AUTHORITY RATHER THAN A SPRINT
-- ---------------------------------------------------------------------------
--
-- Discovery is a standing capability of the Brain, not a cash sprint's (§34,
-- §65, §124; migration 150 made the same change for `industry_rounds`). The
-- industry kernel searches for openings under a live standing research grant
-- with no sprint, and `harvest` files what that search found. `cash_mode_id`
-- was NOT NULL, so an opening could exist only inside a sprint's portfolio and
-- a project that never held one could file nothing. NULL now means "found by
-- the standing discovery, under no sprint": it belongs to the Brain's shared
-- frontier, and no sprint's lifecycle owns or stops it.
--
-- SQLite cannot drop a NOT NULL, so the table is rebuilt. Every other column,
-- constraint and index is restated exactly as the chain left it (052 and every
-- later ADD COLUMN); the tables that reference it keep their references, and
-- the runner checks foreign keys before committing.
-- ---------------------------------------------------------------------------

CREATE TABLE cash_opportunities_rebuilt (
  id                     TEXT PRIMARY KEY,
  project_id             TEXT NOT NULL REFERENCES projects(id),
  cash_mode_id           TEXT REFERENCES cash_modes(id),
  owner_user_id          TEXT NOT NULL,

  title                  TEXT NOT NULL,

  -- Which of the plan's search buckets this came from, and where it was found.
  -- `mechanism` is from a closed set; `industry` and `source` are free text,
  -- because narrowing either would be inventing a preference the mandate
  -- explicitly refuses.
  mechanism              TEXT NOT NULL,
  industry               TEXT,
  source                 TEXT,

  -- The Russell idea whose discovery mission produced or advanced this, when
  -- one did. Null for an opportunity a person entered directly.
  candidate_id           TEXT,
  -- The connected site's record, when this came from one (§25).
  external_record_id     TEXT,

  -- The evidence card (§3). Nullable on purpose: an unanswered field is
  -- **unknown**, and `readyToTest` refuses an opportunity with an unknown in a
  -- load-bearing position rather than reading the blank as a favourable
  -- assumption.
  payer                  TEXT,
  reachable_channel      TEXT,
  buying_signal          TEXT,
  signal_observed_at     TEXT,
  offer_scope            TEXT,
  acceptance_condition   TEXT,
  price_cents            INTEGER,
  currency               TEXT NOT NULL,
  payment_terms          TEXT,
  fulfillment_owner      TEXT,
  delivery_method        TEXT,
  required_inputs        TEXT,
  deadline               TEXT,
  economics_note         TEXT,

  -- Maximum cash out before money is usable, and the human hours it costs.
  -- Tracked beside contribution because a profitable deal can still tie up the
  -- capital three faster ones needed.
  peak_funding_cents     INTEGER,
  human_hours            REAL,

  -- When the opening is expected to close. A temporary exploit records why it
  -- will disappear; that reason is what makes it schedulable rather than a
  -- guess.
  expires_at             TEXT,
  expiry_reason          TEXT,

  -- What this waits for, and what it duplicates. Both are opportunities, and
  -- both are how the portfolio sequences itself without a scheduler.
  depends_on_id          TEXT,
  duplicate_of_id        TEXT,

  -- JSON array of capability names this needs to execute. A name with no
  -- capability behind it becomes a `cash_needs` row rather than a silent block.
  required_capabilities  TEXT NOT NULL,

  execution_asset        TEXT,
  asset_revision         TEXT,

  state                  TEXT NOT NULL
                         CHECK (state IN (
                           'DISCOVERED',      -- found, card incomplete
                           'EVIDENCE_CARD',   -- card complete, not yet credible
                           'READY',           -- payer, offer, delivery and exposure all credible
                           'EXECUTING',       -- the transaction is being pursued
                           'DELIVERING',      -- paid or agreed; the obligation is being met
                           'COLLECTED',       -- money received, delivery done
                           'DECLINED',        -- this owner passed
                           'ARCHIVED'         -- stopped, with the reason on the row
                         )),

  -- A completed profitable one-off is a success and its opening being finished
  -- is a *separate* fact. Two columns rather than a state, so banking the cash
  -- and marking the mechanism exhausted never have to be the same event.
  exhausted_at           TEXT,
  exhausted_reason       TEXT,

  next_action            TEXT,
  next_action_due        TEXT,
  outcome                TEXT,
  stop_rule              TEXT,

  -- A declined opportunity may be offered privately to another person. Both
  -- ends are recorded: nothing moves between private operations without a row
  -- saying who moved it and why.
  declined_by_user_id    TEXT,
  declined_reason        TEXT,
  reoffered_from_id      TEXT,

  archived_reason        TEXT,

  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL
, source_claim_id TEXT, discovered_by_candidate_id TEXT, orchestration_id TEXT, fragment_id TEXT, discovery_round_id TEXT, validation_orchestration_id TEXT, validation_state TEXT, validation_started_at TEXT, validation_settled_at TEXT, opportunity_signal TEXT, validation_rounds INTEGER, industry_node_id TEXT REFERENCES industry_nodes(id), reconsider_requested_at TEXT, dive_epoch_started_at TEXT, last_reconsider_change_ref TEXT);

INSERT INTO cash_opportunities_rebuilt
  (rowid, id, project_id, cash_mode_id, owner_user_id, title, mechanism, industry, source,
   candidate_id, external_record_id, payer, reachable_channel, buying_signal, signal_observed_at,
   offer_scope, acceptance_condition, price_cents, currency, payment_terms, fulfillment_owner,
   delivery_method, required_inputs, deadline, economics_note, peak_funding_cents, human_hours,
   expires_at, expiry_reason, depends_on_id, duplicate_of_id, required_capabilities,
   execution_asset, asset_revision, state, exhausted_at, exhausted_reason, next_action,
   next_action_due, outcome, stop_rule, declined_by_user_id, declined_reason, reoffered_from_id,
   archived_reason, created_at, updated_at, source_claim_id, discovered_by_candidate_id,
   orchestration_id, fragment_id, discovery_round_id, validation_orchestration_id,
   validation_state, validation_started_at, validation_settled_at, opportunity_signal,
   validation_rounds, industry_node_id, reconsider_requested_at, dive_epoch_started_at,
   last_reconsider_change_ref)
SELECT rowid, id, project_id, cash_mode_id, owner_user_id, title, mechanism, industry, source,
   candidate_id, external_record_id, payer, reachable_channel, buying_signal, signal_observed_at,
   offer_scope, acceptance_condition, price_cents, currency, payment_terms, fulfillment_owner,
   delivery_method, required_inputs, deadline, economics_note, peak_funding_cents, human_hours,
   expires_at, expiry_reason, depends_on_id, duplicate_of_id, required_capabilities,
   execution_asset, asset_revision, state, exhausted_at, exhausted_reason, next_action,
   next_action_due, outcome, stop_rule, declined_by_user_id, declined_reason, reoffered_from_id,
   archived_reason, created_at, updated_at, source_claim_id, discovered_by_candidate_id,
   orchestration_id, fragment_id, discovery_round_id, validation_orchestration_id,
   validation_state, validation_started_at, validation_settled_at, opportunity_signal,
   validation_rounds, industry_node_id, reconsider_requested_at, dive_epoch_started_at,
   last_reconsider_change_ref
  FROM cash_opportunities;

DROP TABLE cash_opportunities;
ALTER TABLE cash_opportunities_rebuilt RENAME TO cash_opportunities;

CREATE INDEX IF NOT EXISTS idx_cash_opportunities_project
  ON cash_opportunities(project_id, state, created_at);

CREATE INDEX IF NOT EXISTS idx_cash_opportunities_candidate
  ON cash_opportunities(candidate_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_opportunities_claim
  ON cash_opportunities(project_id, source_claim_id);

CREATE INDEX IF NOT EXISTS idx_cash_opportunities_validation
  ON cash_opportunities(project_id, validation_state);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_opportunities_one_per_claim
  ON cash_opportunities(project_id, source_claim_id)
  WHERE source_claim_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_opportunities_node
  ON cash_opportunities(industry_node_id);
