-- SPDX-License-Identifier: CC-BY-NC-SA-4.0
-- Copyright (C) 2026 Jaco Steyn
-- 0005: clients, groups and role-based access.
--   * client (groups projects) + project.client_id
--   * user_group / user_group_member
--   * role_assignment: a role granted to a user or a group at client or
--     project scope (replaces project_member, which is kept but no longer read)
--   * app_user.must_change_password / password_changed_at_UTC
--   * person.user_id (a People contact linked to a login user)
--   * audit_entry.action gains 'password_reset'
-- NOTE: MariaDB DDL is non-transactional. Every statement uses IF NOT EXISTS
-- (or INSERT IGNORE) so a re-run after a partial failure is safe.

SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION';
SET SESSION time_zone = '+00:00';

-- ─────────────────────────── Client ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS client (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  code            VARCHAR(32) NOT NULL,                  -- short handle, e.g. ACME
  name            VARCHAR(255) NOT NULL,
  description     TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  code_active     VARCHAR(32) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN code ELSE NULL END) STORED,
  name_active     VARCHAR(255) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN name ELSE NULL END) STORED,
  UNIQUE KEY uk_client_code_active (code_active),
  UNIQUE KEY uk_client_name_active (name_active)
) ENGINE=InnoDB;

-- NULL = "Unassigned".
ALTER TABLE project
  ADD COLUMN IF NOT EXISTS client_id BIGINT UNSIGNED NULL AFTER stable_id;
ALTER TABLE project
  ADD INDEX IF NOT EXISTS idx_project_client (client_id);
ALTER TABLE project
  ADD CONSTRAINT fk_project_client FOREIGN KEY IF NOT EXISTS (client_id) REFERENCES client(id);

-- ─────────────────────────── Groups ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS user_group (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  name            VARCHAR(255) NOT NULL,
  description     TEXT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  name_active     VARCHAR(255) GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN name ELSE NULL END) STORED,
  UNIQUE KEY uk_user_group_name_active (name_active)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS user_group_member (
  id              BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  group_id        BIGINT UNSIGNED NOT NULL,
  user_id         BIGINT UNSIGNED NOT NULL,
  created_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  archived_at_UTC DATETIME(6) NULL,
  user_active     BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN user_id ELSE NULL END) STORED,
  UNIQUE KEY uk_user_group_member_active (group_id, user_active),
  INDEX idx_user_group_member_user (user_id, archived_at_UTC),
  CONSTRAINT fk_user_group_member_group FOREIGN KEY (group_id) REFERENCES user_group(id),
  CONSTRAINT fk_user_group_member_user  FOREIGN KEY (user_id)  REFERENCES app_user(id)
) ENGINE=InnoDB;

-- ─────────────────────────── Role assignments ────────────────────────────────
-- principal: exactly one of user_id / group_id (matching principal_type).
-- scope:     exactly one of client_id / project_id (matching scope_type).
-- One active grant per (principal, scope); one active integration manager
-- per project (always a user).
CREATE TABLE IF NOT EXISTS role_assignment (
  id                  BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
  principal_type      ENUM('user','group') NOT NULL,
  user_id             BIGINT UNSIGNED NULL,
  group_id            BIGINT UNSIGNED NULL,
  scope_type          ENUM('client','project') NOT NULL,
  client_id           BIGINT UNSIGNED NULL,
  project_id          BIGINT UNSIGNED NULL,
  role                ENUM('client_admin','integration_manager','editor','viewer') NOT NULL,
  granted_by_user_id  BIGINT UNSIGNED NULL,
  created_at_UTC      DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC      DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  archived_at_UTC     DATETIME(6) NULL,
  principal_active    BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN COALESCE(user_id, group_id) ELSE NULL END) STORED,
  scope_ref           BIGINT UNSIGNED GENERATED ALWAYS AS
    (COALESCE(client_id, project_id)) STORED,
  im_project_active   BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL AND role = 'integration_manager' THEN project_id ELSE NULL END) STORED,
  UNIQUE KEY uk_role_assignment_active (principal_type, principal_active, scope_type, scope_ref),
  UNIQUE KEY uk_role_assignment_im_active (im_project_active),
  INDEX idx_role_assignment_user (user_id, archived_at_UTC),
  INDEX idx_role_assignment_group (group_id, archived_at_UTC),
  INDEX idx_role_assignment_client (client_id, archived_at_UTC),
  INDEX idx_role_assignment_project (project_id, archived_at_UTC),
  CONSTRAINT chk_role_assignment_principal CHECK (
    (principal_type = 'user'  AND user_id  IS NOT NULL AND group_id IS NULL) OR
    (principal_type = 'group' AND group_id IS NOT NULL AND user_id  IS NULL)),
  CONSTRAINT chk_role_assignment_scope CHECK (
    (scope_type = 'client'  AND client_id  IS NOT NULL AND project_id IS NULL) OR
    (scope_type = 'project' AND project_id IS NOT NULL AND client_id  IS NULL)),
  CONSTRAINT chk_role_assignment_client_admin CHECK (role <> 'client_admin' OR scope_type = 'client'),
  CONSTRAINT chk_role_assignment_im CHECK (
    role <> 'integration_manager' OR (scope_type = 'project' AND principal_type = 'user')),
  CONSTRAINT fk_role_assignment_user       FOREIGN KEY (user_id)            REFERENCES app_user(id),
  CONSTRAINT fk_role_assignment_group      FOREIGN KEY (group_id)           REFERENCES user_group(id),
  CONSTRAINT fk_role_assignment_client     FOREIGN KEY (client_id)          REFERENCES client(id),
  CONSTRAINT fk_role_assignment_project    FOREIGN KEY (project_id)         REFERENCES project(id),
  CONSTRAINT fk_role_assignment_granted_by FOREIGN KEY (granted_by_user_id) REFERENCES app_user(id)
) ENGINE=InnoDB;

-- ─────────────────────────── Users ───────────────────────────────────────────
ALTER TABLE app_user
  ADD COLUMN IF NOT EXISTS must_change_password TINYINT(1) NOT NULL DEFAULT 0 AFTER role,
  ADD COLUMN IF NOT EXISTS password_changed_at_UTC DATETIME(6) NULL AFTER must_change_password;

-- ─────────────────────────── Person ↔ login user ─────────────────────────────
ALTER TABLE person
  ADD COLUMN IF NOT EXISTS user_id BIGINT UNSIGNED NULL AFTER project_id,
  ADD COLUMN IF NOT EXISTS user_id_active BIGINT UNSIGNED GENERATED ALWAYS AS
    (CASE WHEN archived_at_UTC IS NULL THEN user_id ELSE NULL END) STORED;
ALTER TABLE person
  ADD UNIQUE KEY IF NOT EXISTS uk_person_user_active (project_id, user_id_active);
ALTER TABLE person
  ADD CONSTRAINT fk_person_user FOREIGN KEY IF NOT EXISTS (user_id) REFERENCES app_user(id);

-- ─────────────────────────── Audit ───────────────────────────────────────────
ALTER TABLE audit_entry
  MODIFY COLUMN action ENUM('create','update','archive','restore','redact','run','reprocess','login','logout','password_reset') NOT NULL;

-- ─────────────────────────── Backfill ────────────────────────────────────────
-- Active project memberships become user grants at project scope.
INSERT IGNORE INTO role_assignment
  (principal_type, user_id, scope_type, project_id, role, created_at_UTC, updated_at_UTC)
SELECT 'user', m.user_id, 'project', m.project_id, m.role, m.created_at_UTC, UTC_TIMESTAMP(6)
  FROM project_member m
 WHERE m.archived_at_UTC IS NULL
 ORDER BY m.created_at_UTC, m.id;

-- Every project without an integration manager gets its earliest editor.
UPDATE role_assignment ra
  JOIN (SELECT r.project_id, MIN(r.id) AS id
          FROM role_assignment r
         WHERE r.scope_type = 'project' AND r.principal_type = 'user'
           AND r.role = 'editor' AND r.archived_at_UTC IS NULL
           AND r.project_id NOT IN (
             SELECT x.project_id FROM role_assignment x
              WHERE x.role = 'integration_manager' AND x.archived_at_UTC IS NULL)
         GROUP BY r.project_id) pick ON pick.id = ra.id
   SET ra.role = 'integration_manager', ra.updated_at_UTC = UTC_TIMESTAMP(6);
