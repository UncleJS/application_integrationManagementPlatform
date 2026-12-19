-- SPDX-License-Identifier: AGPL-3.0-or-later
-- Copyright (C) 2026 UncleJS
-- Schema fixes from the 2026-12 review. No new tables.
--
-- 1. uk_pim_target becomes a partial unique index (active rows only), like
--    every other unique key of the archive-only model: an archived target
--    link no longer blocks linking the same target again.
-- 2. flow.verified_working_by gets the foreign key to app_user it always
--    meant to have (plus its FK index). Added NOT VALID and then validated,
--    so a dangling value stops the migration with a clear error instead of
--    being changed silently (app_user rows are never deleted, so there
--    should be none).
-- 3. Indexes for lookups that had none: user_channel by user (the partial
--    unique indexes cover active rows only) and app_session by revocation
--    time (the hourly cleanup in src/auth/sessions.ts).

-- ─────────────────────────── 1. path_intermediary_target ───────────────────
ALTER TABLE path_intermediary_target DROP CONSTRAINT uk_pim_target;
CREATE UNIQUE INDEX uk_pim_target ON path_intermediary_target (path_intermediary_id, target_type, target_id)
  WHERE archived_at_UTC IS NULL;

-- ─────────────────────────── 2. flow.verified_working_by ───────────────────
ALTER TABLE flow ADD CONSTRAINT fk_flow_verified_working_by
  FOREIGN KEY (verified_working_by) REFERENCES app_user(id) NOT VALID;
ALTER TABLE flow VALIDATE CONSTRAINT fk_flow_verified_working_by;
CREATE INDEX idx_flow_verified_working_by ON flow (verified_working_by);

-- ─────────────────────────── 3. Missing indexes ────────────────────────────
CREATE INDEX idx_user_channel_user ON user_channel (user_id);
CREATE INDEX idx_app_session_revoked ON app_session (revoked_at_UTC)
  WHERE revoked_at_UTC IS NOT NULL;
