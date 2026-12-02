-- Accepted throughput read by completion time (§129): the execution report counts the work items that finished in
-- the last day, and a finished item has no lease left to range on (`completeWork` clears `lease_expires_at`).
CREATE INDEX IF NOT EXISTS idx_work_items_completed ON work_items (state, completed_at);
