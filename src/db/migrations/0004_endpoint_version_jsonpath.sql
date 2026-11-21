-- SPDX-License-Identifier: CC-BY-NC-SA-4.0
-- Copyright (C) 2026 Jaco Steyn
-- 0004_endpoint_version_jsonpath: webhook record version.
-- version_jsonpath: JSONPath into the webhook payload whose value is the
--   record's version (e.g. $.updatedAt). The WebhookConnector reads it so a
--   redelivered record with the same id but a changed version gets a new
--   idempotency key and is processed again. NULL = no version (same id is
--   skipped after the first success).
ALTER TABLE endpoint
  ADD COLUMN IF NOT EXISTS version_jsonpath VARCHAR(255) NULL AFTER idempotency_key_jsonpath;
