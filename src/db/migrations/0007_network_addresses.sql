-- SPDX-License-Identifier: CC-BY-NC-SA-4.0
-- Copyright (C) 2026 Jaco Steyn
-- 0007: network addresses.
--   * system.hostname / ip_address: where the system lives on the network
--   * connection.source_ip / dest_ip and the same on connection_env_overlay,
--     next to the existing *_host and *_cidr columns
-- NOTE: MariaDB DDL is non-transactional. Every statement uses IF NOT EXISTS
-- so a re-run after a partial failure is safe.

SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION';
SET SESSION time_zone = '+00:00';

ALTER TABLE `system`
  ADD COLUMN IF NOT EXISTS hostname VARCHAR(255) NULL AFTER base_url;
ALTER TABLE `system`
  ADD COLUMN IF NOT EXISTS ip_address VARCHAR(45) NULL AFTER hostname;

ALTER TABLE connection
  ADD COLUMN IF NOT EXISTS source_ip VARCHAR(45) NULL AFTER source_host;
ALTER TABLE connection
  ADD COLUMN IF NOT EXISTS dest_ip VARCHAR(45) NULL AFTER dest_host;

ALTER TABLE connection_env_overlay
  ADD COLUMN IF NOT EXISTS source_ip VARCHAR(45) NULL AFTER source_host;
ALTER TABLE connection_env_overlay
  ADD COLUMN IF NOT EXISTS dest_ip VARCHAR(45) NULL AFTER dest_host;
