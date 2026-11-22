-- SPDX-License-Identifier: CC-BY-NC-SA-4.0
-- Copyright (C) 2026 Jaco Steyn
-- 0010: flow endpoints A and B.
--   * flow.endpoint_a_id / flow.endpoint_b_id name the two sides that
--     flow.direction (a_to_b / b_to_a / bidirectional) refers to. Both are
--     optional; existing flows keep NULL.
-- NOTE: MariaDB DDL is non-transactional. Every statement uses IF NOT EXISTS
-- so a re-run after a partial failure works.

SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION';
SET SESSION time_zone = '+00:00';

ALTER TABLE flow
  ADD COLUMN IF NOT EXISTS endpoint_a_id BIGINT UNSIGNED NULL AFTER name,
  ADD COLUMN IF NOT EXISTS endpoint_b_id BIGINT UNSIGNED NULL AFTER endpoint_a_id;

ALTER TABLE flow
  ADD CONSTRAINT fk_flow_endpoint_a FOREIGN KEY IF NOT EXISTS (endpoint_a_id) REFERENCES endpoint(id);
ALTER TABLE flow
  ADD CONSTRAINT fk_flow_endpoint_b FOREIGN KEY IF NOT EXISTS (endpoint_b_id) REFERENCES endpoint(id);
