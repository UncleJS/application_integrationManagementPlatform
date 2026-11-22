-- SPDX-License-Identifier: CC-BY-NC-SA-4.0
-- Copyright (C) 2026 Jaco Steyn
-- 0009: central people.
--   * person.scope_type: 'project' (owned by one project, as before),
--     'client' (a contact shared by every project of one client) or
--     'global' (a contact every client's projects may use). Existing rows
--     stay 'project'. Central rows have project_id NULL.
--   * person.global_user_active: at most one active global person per
--     app_user (the user's central contact).
--   * project_person_member: which central people a project uses. A central
--     person can be linked (project roles, RACI, systems, connections) only
--     on projects where it has an active membership. Removing a membership
--     archives the row; links made meanwhile stay as history.
--   NOTE: project_member (0002) is user authorization, not this table.
-- NOTE: MariaDB DDL is non-transactional. Every statement uses IF NOT EXISTS
-- (or is otherwise safe to repeat) so a re-run after a partial failure works.

SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION';
SET SESSION time_zone = '+00:00';

-- ─────────────────────────── person scope ────────────────────────────────────
ALTER TABLE person
  ADD COLUMN IF NOT EXISTS scope_type ENUM('global','client','project') NOT NULL DEFAULT 'project' AFTER id,
  ADD COLUMN IF NOT EXISTS client_id BIGINT UNSIGNED NULL AFTER project_id;

ALTER TABLE person
  MODIFY COLUMN project_id BIGINT UNSIGNED NULL;

ALTER TABLE person
  ADD COLUMN IF NOT EXISTS global_user_active BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN scope_type = 'global' AND archived_at_UTC IS NULL THEN user_id ELSE NULL END) STORED;

ALTER TABLE person
  ADD UNIQUE KEY IF NOT EXISTS uk_person_global_user_active (global_user_active);
ALTER TABLE person
  ADD INDEX IF NOT EXISTS idx_person_client (client_id, archived_at_UTC);
ALTER TABLE person
  ADD INDEX IF NOT EXISTS idx_person_scope (scope_type, archived_at_UTC);
ALTER TABLE person
  ADD CONSTRAINT fk_person_client FOREIGN KEY IF NOT EXISTS (client_id) REFERENCES client(id);
ALTER TABLE person
  ADD CONSTRAINT IF NOT EXISTS chk_person_scope CHECK (
    (scope_type = 'project' AND project_id IS NOT NULL AND client_id IS NULL) OR
    (scope_type = 'client'  AND client_id  IS NOT NULL AND project_id IS NULL) OR
    (scope_type = 'global'  AND client_id  IS NULL     AND project_id IS NULL));

-- ─────────────────────────── project ↔ central person ────────────────────────
CREATE TABLE IF NOT EXISTS project_person_member (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  project_id      BIGINT UNSIGNED NOT NULL,
  person_id       BIGINT UNSIGNED NOT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  person_active   BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN person_id ELSE NULL END) STORED,
  UNIQUE KEY uk_project_person_member_active (project_id, person_active),
  INDEX idx_project_person_member_person (person_id, archived_at_UTC),
  CONSTRAINT fk_project_person_member_project FOREIGN KEY (project_id) REFERENCES project(id),
  CONSTRAINT fk_project_person_member_person  FOREIGN KEY (person_id)  REFERENCES person(id)
) ENGINE=InnoDB;
