-- SPDX-License-Identifier: CC-BY-NC-SA-4.0
-- Copyright (C) 2026 Jaco Steyn
-- 0011: platform settings.
--   * platform_setting: exactly one row (id = 1) of platform-wide settings.
--   * owner_company_name / owner_company_code: the company that owns this
--     platform. While the name is set it is the organisation (person.org) of
--     every global person (the platform's own users and contacts).
-- NOTE: MariaDB DDL is non-transactional. Every statement is safe to repeat.

SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION';
SET SESSION time_zone = '+00:00';

CREATE TABLE IF NOT EXISTS platform_setting (
  id                  TINYINT UNSIGNED PRIMARY KEY DEFAULT 1,
  owner_company_name  VARCHAR(255) NULL,
  owner_company_code  VARCHAR(32) NULL,
  updated_by          BIGINT UNSIGNED NULL,
  created_at_UTC      DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at_UTC      DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CONSTRAINT chk_platform_setting_single CHECK (id = 1),
  CONSTRAINT fk_platform_setting_updated_by FOREIGN KEY (updated_by) REFERENCES app_user(id)
) ENGINE=InnoDB;

INSERT IGNORE INTO platform_setting (id, created_at_UTC, updated_at_UTC)
VALUES (1, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6));
