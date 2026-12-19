-- SPDX-License-Identifier: AGPL-3.0-or-later
-- Copyright (C) 2026 UncleJS
-- flow_implementation.linked_via: how a link was made.
--
--   'manual' : linked by hand on the Implementation tab (any workflow, maybe
--              one IMP never deployed).
--   'deploy' : linked by an IMP deploy to the workflow that deploy created
--              or updated.
--
-- A deploy only overwrites a linked workflow that IMP owns: a link made by a
-- deploy, or a workflow an earlier successful deploy of the same flow,
-- environment and target recorded. Before this column, a deploy that failed
-- or stopped after linking (and before recording success) left a link that
-- every later deploy refused. Existing links are 'manual', the safe reading:
-- they stay deployable when a successful deploy recorded their workflow.
ALTER TABLE flow_implementation
  ADD COLUMN linked_via varchar(16) NOT NULL DEFAULT 'manual'
    CONSTRAINT ck_flow_implementation_linked_via CHECK (linked_via IN ('manual', 'deploy'));
