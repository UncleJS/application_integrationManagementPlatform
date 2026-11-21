// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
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
    const [rows] = await rawPool.query<RowDataPacket[]>(sql, args);
    // MariaDB stores JSON as LONGTEXT, so the driver hands back strings.
    // Return the before/after snapshots as real JSON objects.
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
