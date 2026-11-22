// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { Elysia, t } from "elysia";
import { db } from "../../db/client.ts";
import { authPlugin, requireProjectRead } from "../auth.ts";
import { parsePagination, pageClause, projectIdParams } from "../pagination.ts";

export const auditRoutes = new Elysia({ name: "audit" })
  .use(authPlugin())
  .get("/projects/:projectId/audit", async ({ params, query, actor }) => {
    const projectId = params.projectId;
    await requireProjectRead(actor, projectId);
    const args: unknown[] = [projectId];
    let sql = "SELECT a.* FROM audit_entry a WHERE a.project_id = ?";
    if (query.entityType) { sql += " AND a.entity_type = ?"; args.push(query.entityType); }
    sql += ` ORDER BY a.occurred_at_UTC DESC, a.id DESC${pageClause(parsePagination(query))}`;
    const rows = await db.query(sql, args);
    // before_json / after_json are jsonb and come back parsed; the string
    // guard in parseSnapshot is kept for safety. Returned as real JSON objects.
    return rows.map((r) => ({ ...r, before_json: parseSnapshot(r.before_json), after_json: parseSnapshot(r.after_json) }));
  }, {
    params: projectIdParams,
    query: t.Object({
      entityType: t.Optional(t.String({ maxLength: 64 })),
      limit: t.Optional(t.String()),
      offset: t.Optional(t.String()),
    }),
    detail: { tags: ["audit"], summary: "List audit entries for a project" },
  });

function parseSnapshot(v: unknown): unknown {
  if (typeof v !== "string") return v ?? null;
  try { return JSON.parse(v); } catch { return v; }
}
