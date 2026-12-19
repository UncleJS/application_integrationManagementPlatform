-- SPDX-License-Identifier: AGPL-3.0-or-later
-- Copyright (C) 2026 UncleJS
-- RACI: one spelling per work item type.
--
-- The API stores data mappings as work_item_type 'data_mapping' and maps the
-- alias 'mapping' to it, but older rows may still say 'mapping'. The unique
-- keys (one active Accountable, one active row per role and user) compare the
-- stored text, so an alias row and a canonical row for the same mapping could
-- both be active. This rewrites the alias rows to the canonical spelling.
--
-- An active alias row that would clash with an active canonical row is
-- archived first (the canonical row wins; archived rows are kept, nothing is
-- deleted). Archived alias rows are renamed as well, so a later restore is
-- checked against the unique keys like any other row.

-- A second Accountable for the same mapping.
UPDATE raci_assignment a
   SET archived_at_UTC = now(), updated_at_UTC = now()
 WHERE a.work_item_type = 'mapping' AND a.role = 'A' AND a.archived_at_UTC IS NULL
   AND EXISTS (SELECT 1 FROM raci_assignment c
                WHERE c.work_item_type = 'data_mapping' AND c.work_item_id = a.work_item_id
                  AND c.role = 'A' AND c.archived_at_UTC IS NULL);

-- The same role and user twice for the same mapping.
UPDATE raci_assignment a
   SET archived_at_UTC = now(), updated_at_UTC = now()
 WHERE a.work_item_type = 'mapping' AND a.archived_at_UTC IS NULL
   AND EXISTS (SELECT 1 FROM raci_assignment c
                WHERE c.work_item_type = 'data_mapping' AND c.work_item_id = a.work_item_id
                  AND c.role = a.role AND c.user_id = a.user_id AND c.archived_at_UTC IS NULL);

UPDATE raci_assignment SET work_item_type = 'data_mapping', updated_at_UTC = now()
 WHERE work_item_type = 'mapping';
