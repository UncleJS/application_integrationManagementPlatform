// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// DB-backed loader for a mapping's transform. Server-only (imports the DB
// client); the pure compiler lives in ./transform.ts.
import { db } from "../db/client.ts";
import { log } from "../shared/log.ts";
import { compileTransform, type BuiltTransform, type FieldRule, type MappingMeta } from "./transform.ts";

export async function buildTransformForMapping(mappingId: number): Promise<BuiltTransform> {
  const mRows = await db.query(
    "SELECT id, entity, unmapped_field_policy, enum_lookups_json FROM data_mapping WHERE id = ?", [mappingId],
  );
  const meta = mRows[0] as MappingMeta | undefined;
  if (!meta) throw new Error(`mapping #${mappingId} not found`);
  const rRows = await db.query(
    `SELECT source_field, source_type, target_field, target_type, transform, transform_args, required, default_if_empty
       FROM field_rule WHERE mapping_id = ? AND archived_at_UTC IS NULL ORDER BY ordinal, id`, [mappingId],
  );
  const built = compileTransform(meta, rRows as unknown as FieldRule[]);
  for (const w of built.warnings) log.warn("transform warning", { mappingId, warning: w });
  return built;
}
