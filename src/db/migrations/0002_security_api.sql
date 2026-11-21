-- SPDX-License-Identifier: CC-BY-NC-SA-4.0
-- Copyright (C) 2026 Jaco Steyn
-- 0002: API security & robustness.
--   * project_member (per-project authorization)
--   * endpoint.webhook_secret_env_var (per-endpoint webhook HMAC secret)
--   * audit_entry.project_id + wider actor_label
--   * missing FKs / indexes on project-scoped run artefacts
--   * app_session keys become sha256(token); existing sessions are revoked
-- NOTE: MariaDB DDL is non-transactional (implicit commit per statement).
-- Statements are ordered so a re-run after a partial failure is easy to reason
-- about; this file does not depend on 0003.

SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION';
SET SESSION time_zone = '+00:00';

-- ─────────────────────────── Project membership ──────────────────────────────
CREATE TABLE project_member (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  user_id         BIGINT UNSIGNED NOT NULL,
  role            ENUM('editor','viewer') NOT NULL DEFAULT 'viewer',
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  user_active     BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN user_id ELSE NULL END) STORED,
  UNIQUE KEY uk_project_member_active (project_id, user_active),
  INDEX idx_project_member_user (user_id, archived_at_UTC),
  CONSTRAINT fk_project_member_project FOREIGN KEY (project_id) REFERENCES project(id),
  CONSTRAINT fk_project_member_user    FOREIGN KEY (user_id)    REFERENCES app_user(id)
) ENGINE=InnoDB;

-- Backfill: whoever created an existing project becomes its editor (admins
-- bypass membership anyway, so this only matters for global editors).
INSERT IGNORE INTO project_member (project_id, user_id, role, created_at_UTC, updated_at_UTC)
SELECT DISTINCT a.entity_id, a.actor_user_id, 'editor', UTC_TIMESTAMP(6), UTC_TIMESTAMP(6)
  FROM audit_entry a
  JOIN project p  ON p.id = a.entity_id
  JOIN app_user u ON u.id = a.actor_user_id
 WHERE a.entity_type = 'project' AND a.action = 'create' AND a.actor_user_id IS NOT NULL;

-- ─────────────────────────── Webhook secrets ─────────────────────────────────
-- Holds the NAME of an environment variable (never the secret itself).
ALTER TABLE endpoint
  ADD COLUMN webhook_secret_env_var VARCHAR(128) NULL AFTER idempotency_key_jsonpath;

-- ─────────────────────────── Audit scoping ───────────────────────────────────
ALTER TABLE audit_entry
  MODIFY COLUMN actor_label VARCHAR(255) NOT NULL,
  ADD COLUMN project_id BIGINT UNSIGNED NULL AFTER actor_label,
  ADD INDEX idx_audit_project (project_id, occurred_at_UTC, id);

-- Backfill project_id for existing audit rows.
UPDATE audit_entry SET project_id = entity_id
 WHERE project_id IS NULL AND entity_type = 'project';
UPDATE audit_entry
   SET project_id = CAST(JSON_VALUE(COALESCE(after_json, before_json), '$.project_id') AS UNSIGNED)
 WHERE project_id IS NULL
   AND JSON_VALUE(COALESCE(after_json, before_json), '$.project_id') REGEXP '^[0-9]+$';

-- ─────────────────────────── Missing FKs / indexes ───────────────────────────
-- Rows written by the app always reference live parents, and projects/systems
-- are archive-only (never hard-deleted), so these FKs are safe to add.
ALTER TABLE dead_letter
  ADD INDEX idx_dead_letter_project (project_id, created_at_UTC, id),
  ADD CONSTRAINT fk_dead_letter_project FOREIGN KEY (project_id) REFERENCES project(id);

ALTER TABLE reconciliation_report
  ADD INDEX idx_reconciliation_project (project_id, created_at_UTC, id),
  ADD CONSTRAINT fk_reconciliation_project FOREIGN KEY (project_id) REFERENCES project(id);

ALTER TABLE record_sync_log
  ADD INDEX idx_record_sync_log_run (flow_run_id, recorded_at_UTC, id),
  ADD CONSTRAINT fk_record_sync_log_project FOREIGN KEY (project_id) REFERENCES project(id),
  ADD CONSTRAINT fk_record_sync_log_source_system FOREIGN KEY (source_system_id) REFERENCES `system`(id),
  ADD CONSTRAINT fk_record_sync_log_target_system FOREIGN KEY (target_system_id) REFERENCES `system`(id);

-- ─────────────────────────── Sessions ────────────────────────────────────────
-- app_session.id now stores sha256(token) hex (still CHAR(64)). Plain-token
-- sessions from before this migration can never match again; revoke them so
-- the table is unambiguous.
UPDATE app_session SET revoked_at_UTC = UTC_TIMESTAMP(6) WHERE revoked_at_UTC IS NULL;

ALTER TABLE app_session
  ADD INDEX idx_app_session_expires (expires_at_UTC);
