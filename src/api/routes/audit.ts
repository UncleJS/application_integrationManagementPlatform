// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { Elysia, t } from "elysia";
import { db } from "../../db/client.ts";
import { authPlugin, projectRoleOf, requireProjectRead } from "../auth.ts";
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
    // Contact details of people are for the project's integration manager (and
    // platform admins); everyone else sees them masked in the history too.
    const seeContacts = (await projectRoleOf(actor, projectId)) === "integration_manager";
    // before_json / after_json are jsonb and come back parsed; the string
    // guard in parseSnapshot is kept for safety. Returned as real JSON objects.
    return rows.map((r) => {
      const mask = !seeContacts && CONTACT_ENTITIES.has(String(r.entity_type));
      const snap = (v: unknown) => (mask ? maskContacts(parseSnapshot(v)) : parseSnapshot(v));
      return { ...r, before_json: snap(r.before_json), after_json: snap(r.after_json) };
    });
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

// Entity types whose snapshots carry a person's contact details, and the keys
// holding them (at any depth, e.g. inside a `channels` array).
const CONTACT_ENTITIES = new Set(["app_user", "user_channel", "project_member"]);
const CONTACT_KEYS = new Set(["email", "phone", "notes", "handle"]);
export const MASKED = "•••";

// Same shape, contact values replaced by MASKED (null / absent stay as they are).
export function maskContacts(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(maskContacts);
  if (v == null || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    out[k] = CONTACT_KEYS.has(k) && val != null && typeof val !== "object" ? MASKED : maskContacts(val);
  }
  return out;
}
