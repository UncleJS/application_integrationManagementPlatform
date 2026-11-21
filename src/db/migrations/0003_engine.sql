-- SPDX-License-Identifier: CC-BY-NC-SA-4.0
-- Copyright (C) 2026 Jaco Steyn
-- 0003_engine: engine correctness (job ownership + leases, scheduler dedupe,
-- dead-letter linkage + dedupe, record claim state, idempotency key v2,
-- outbox claiming, one reconciliation report per run).
-- Independent of 0002. All new datetime columns are UTC and suffixed _UTC.

-- ── job_queue ──────────────────────────────────────────────────────────────
-- heartbeat_at_UTC: refreshed by the runner (worker or inline API) while a job
--   runs. The worker reaper resets/fails jobs whose lease
--   (COALESCE(heartbeat_at_UTC, picked_up_at_UTC)) is older than
--   IMP_WORKER_LEASE_SECONDS.
-- schedule_slot: '<flowId>:<envId>:<yyyyMMddHHmm>' for scheduler-created jobs.
--   UNIQUE so several workers cannot enqueue the same tick twice (NULLs allowed).
-- dead_letter_id: set on reprocess jobs, links the job to the dead letter it
--   retries.
ALTER TABLE job_queue
  ADD COLUMN IF NOT EXISTS heartbeat_at_UTC DATETIME(6) NULL AFTER picked_up_at_UTC,
  ADD COLUMN IF NOT EXISTS schedule_slot VARCHAR(64) NULL AFTER trigger_source,
  ADD COLUMN IF NOT EXISTS dead_letter_id BIGINT UNSIGNED NULL AFTER schedule_slot;

ALTER TABLE job_queue
  ADD UNIQUE INDEX IF NOT EXISTS uk_job_queue_schedule_slot (schedule_slot),
  ADD INDEX IF NOT EXISTS idx_job_queue_lease_e3 (status, picked_up_at_UTC),
  ADD INDEX IF NOT EXISTS idx_job_queue_flow_status_e3 (flow_id, environment_id, status),
  ADD INDEX IF NOT EXISTS idx_job_queue_dead_letter_e3 (dead_letter_id);

ALTER TABLE job_queue
  ADD CONSTRAINT fk_job_queue_dead_letter_e3 FOREIGN KEY IF NOT EXISTS (dead_letter_id) REFERENCES dead_letter(id);

-- ── idempotency key v2 ('v2:' + 64 hex = 67 chars) ─────────────────────────
ALTER TABLE record_sync_log
  MODIFY COLUMN idempotency_key VARCHAR(80) NOT NULL;

ALTER TABLE dead_letter
  MODIFY COLUMN idempotency_key VARCHAR(80) NOT NULL;

-- ── record_sync_log: 'pending' claim state ─────────────────────────────────
-- A run inserts (or takes over) the row as 'pending' BEFORE calling the
-- target, then sets the final status. Another live run that sees 'pending'
-- skips the record instead of loading it a second time.
ALTER TABLE record_sync_log
  MODIFY COLUMN status ENUM('pending','succeeded','failed','skipped') NOT NULL;

ALTER TABLE record_sync_log
  ADD INDEX IF NOT EXISTS idx_record_sync_log_run_e3 (flow_run_id);

-- ── dead_letter: context for single-record reprocess + dedupe ──────────────
-- environment_id / mapping_id / source_version: what is needed to re-run only
--   this record (no re-extract).
-- attempt_count / updated_at_UTC / last_flow_run_id: a repeat failure of the
--   same record bumps the existing unarchived row instead of inserting a new one.
-- key_active: idempotency key while unarchived, NULL once archived, so the
--   UNIQUE index only constrains active rows.
ALTER TABLE dead_letter
  ADD COLUMN IF NOT EXISTS environment_id BIGINT UNSIGNED NULL AFTER project_id,
  ADD COLUMN IF NOT EXISTS mapping_id BIGINT UNSIGNED NULL AFTER environment_id,
  ADD COLUMN IF NOT EXISTS source_version VARCHAR(128) NULL AFTER source_pk,
  ADD COLUMN IF NOT EXISTS attempt_count INT UNSIGNED NOT NULL DEFAULT 1 AFTER retryable,
  ADD COLUMN IF NOT EXISTS last_flow_run_id BIGINT UNSIGNED NULL AFTER flow_run_id,
  ADD COLUMN IF NOT EXISTS updated_at_UTC DATETIME(6) NULL AFTER created_at_UTC;

UPDATE dead_letter d
  JOIN flow_run fr ON fr.id = d.flow_run_id
   SET d.environment_id = fr.environment_id
 WHERE d.environment_id IS NULL;

-- Collapse pre-existing duplicates (same flow + key, both unarchived) so the
-- unique index below can be created: keep the newest, archive the older ones.
UPDATE dead_letter d
  JOIN dead_letter newer
    ON newer.flow_id = d.flow_id
   AND newer.idempotency_key = d.idempotency_key
   AND newer.archived_at_UTC IS NULL
   AND newer.id > d.id
   SET d.archived_at_UTC = UTC_TIMESTAMP(6),
       d.updated_at_UTC = UTC_TIMESTAMP(6)
 WHERE d.archived_at_UTC IS NULL;

ALTER TABLE dead_letter
  ADD COLUMN IF NOT EXISTS key_active VARCHAR(80) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN idempotency_key ELSE NULL END) STORED;

ALTER TABLE dead_letter
  ADD UNIQUE INDEX IF NOT EXISTS uk_dead_letter_active_e3 (flow_id, key_active),
  ADD INDEX IF NOT EXISTS idx_dead_letter_last_run_e3 (last_flow_run_id);

ALTER TABLE dead_letter
  ADD CONSTRAINT fk_dead_letter_environment_e3 FOREIGN KEY IF NOT EXISTS (environment_id) REFERENCES environment(id),
  ADD CONSTRAINT fk_dead_letter_mapping_e3 FOREIGN KEY IF NOT EXISTS (mapping_id) REFERENCES data_mapping(id),
  ADD CONSTRAINT fk_dead_letter_last_run_e3 FOREIGN KEY IF NOT EXISTS (last_flow_run_id) REFERENCES flow_run(id);

-- ── outbox_event: atomic claiming ──────────────────────────────────────────
-- A publisher claims a batch with one UPDATE (claim_token + claimed_at_UTC),
-- publishes it, then sets published_at_UTC. Stale claims (> 60 s) are
-- re-claimable.
ALTER TABLE outbox_event
  ADD COLUMN IF NOT EXISTS claim_token VARCHAR(64) NULL AFTER published_at_UTC,
  ADD COLUMN IF NOT EXISTS claimed_at_UTC DATETIME(6) NULL AFTER claim_token;

ALTER TABLE outbox_event
  ADD INDEX IF NOT EXISTS idx_outbox_claim_e3 (claim_token);

-- ── reconciliation_report: one per run ─────────────────────────────────────
-- Derived data: drop older duplicates for the same run before adding UNIQUE.
DELETE r FROM reconciliation_report r
  JOIN reconciliation_report newer
    ON newer.flow_run_id = r.flow_run_id AND newer.id > r.id;

ALTER TABLE reconciliation_report
  ADD UNIQUE INDEX IF NOT EXISTS uk_reconciliation_run_e3 (flow_run_id);
