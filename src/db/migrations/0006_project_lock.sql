-- SPDX-License-Identifier: CC-BY-NC-SA-4.0
-- Copyright (C) 2026 Jaco Steyn
-- 0006: project locking.
--   * project.lock_level / locked_UTC / locked_by_user_id / lock_reason:
--     a manual lock set by an integration manager or a platform admin. An
--     approved project is also locked, derived from project.status (no column).
--   * audit_entry.action gains 'lock' and 'unlock'
-- NOTE: MariaDB DDL is non-transactional. Every statement uses IF NOT EXISTS
-- so a re-run after a partial failure is safe.

SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION';
SET SESSION time_zone = '+00:00';

ALTER TABLE project
  ADD COLUMN IF NOT EXISTS lock_level ENUM('integration_manager','admin') NULL AFTER status;
ALTER TABLE project
  ADD COLUMN IF NOT EXISTS locked_UTC DATETIME(6) NULL AFTER lock_level;
ALTER TABLE project
  ADD COLUMN IF NOT EXISTS locked_by_user_id BIGINT UNSIGNED NULL AFTER locked_UTC;
ALTER TABLE project
  ADD COLUMN IF NOT EXISTS lock_reason VARCHAR(500) NULL AFTER locked_by_user_id;
ALTER TABLE project
  ADD CONSTRAINT fk_project_locked_by FOREIGN KEY IF NOT EXISTS (locked_by_user_id) REFERENCES app_user(id);
-- lock_level and locked_UTC are set together (locked_by_user_id stays NULL for
-- system actors; lock_reason is optional).
ALTER TABLE project
  ADD CONSTRAINT IF NOT EXISTS chk_project_lock CHECK (
    (lock_level IS NULL AND locked_UTC IS NULL AND locked_by_user_id IS NULL AND lock_reason IS NULL) OR
    (lock_level IS NOT NULL AND locked_UTC IS NOT NULL));

ALTER TABLE audit_entry
  MODIFY COLUMN action ENUM('create','update','archive','restore','redact','run','reprocess','login','logout','password_reset','lock','unlock') NOT NULL;
