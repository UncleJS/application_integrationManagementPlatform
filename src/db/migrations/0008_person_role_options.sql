-- SPDX-License-Identifier: CC-BY-NC-SA-4.0
-- Copyright (C) 2026 Jaco Steyn
-- 0008: person role options.
--   * person_role_option: extra values for project_person.role, defined on a
--     client (inherited by all its projects) or on one project. The built-in
--     roles live in code (src/shared/enums.ts PROJECT_PERSON_ROLE); the
--     allowed list for a project is built-ins + client options + project
--     options. Options are only ever added or archived, never deleted.
-- NOTE: MariaDB DDL is non-transactional. Every statement uses IF NOT EXISTS
-- so a re-run after a partial failure is safe.

SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION';
SET SESSION time_zone = '+00:00';

CREATE TABLE IF NOT EXISTS person_role_option (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  scope_type      ENUM('client','project') NOT NULL,
  client_id       BIGINT UNSIGNED NULL,
  project_id      BIGINT UNSIGNED NULL,
  code            VARCHAR(64) NOT NULL,                  -- stored in project_person.role
  label           VARCHAR(128) NOT NULL,                 -- shown in the UI
  sort_order      INT NOT NULL DEFAULT 0,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  scope_ref       BIGINT UNSIGNED GENERATED ALWAYS AS
    (COALESCE(client_id, project_id)) STORED,
  code_active     VARCHAR(64) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN code ELSE NULL END) STORED,
  UNIQUE KEY uk_person_role_option_active (scope_type, scope_ref, code_active),
  INDEX idx_person_role_option_client (client_id, archived_at_UTC),
  INDEX idx_person_role_option_project (project_id, archived_at_UTC),
  CONSTRAINT chk_person_role_option_scope CHECK (
    (scope_type = 'client'  AND client_id  IS NOT NULL AND project_id IS NULL) OR
    (scope_type = 'project' AND project_id IS NOT NULL AND client_id  IS NULL)),
  CONSTRAINT fk_person_role_option_client  FOREIGN KEY (client_id)  REFERENCES client(id),
  CONSTRAINT fk_person_role_option_project FOREIGN KEY (project_id) REFERENCES project(id)
) ENGINE=InnoDB;
