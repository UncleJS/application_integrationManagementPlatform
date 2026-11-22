// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, t } from "elysia";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { rawPool } from "../../db/client.ts";
import type { Actor } from "../../repo/context.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { effectiveClientRoleSql } from "../../repo/rbac.ts";
import { ConflictError, NotFoundError } from "../../shared/errors.ts";
import { authPlugin, requireAdmin, requireClientAdmin, requireClientRead, visibleClientsFilter } from "../auth.ts";
import { numericParams, pageClause, parsePagination } from "../pagination.ts";
import { listProjects } from "./projects.ts";

// Clients ("Client / System" in the UI) group projects. Everyone sees the
// clients they hold a client role on or have a visible project in.

type Q = Pick<PoolConnection, "query">;

// SELECT for client rows with project_count and the actor's my_role
// (client_admin / editor / viewer from a client grant, else null).
function clientSelect(actor: Actor): { sql: string; params: unknown[] } {
  const base = `c.id, c.code, c.name, c.description, c.created_at_UTC, c.updated_at_UTC, c.archived_at_UTC,
                (SELECT COUNT(*) FROM project p WHERE p.client_id = c.id AND p.archived_at_UTC IS NULL) AS project_count`;
  if (actor.kind === "system" || actor.role === "admin") {
    return { sql: `SELECT ${base}, 'client_admin' AS my_role FROM client c`, params: [] };
  }
  const r = effectiveClientRoleSql(actor.userId);
  return {
    sql: `SELECT ${base},
                 CASE cr.rnk WHEN 3 THEN 'client_admin' WHEN 2 THEN 'editor' WHEN 1 THEN 'viewer' ELSE NULL END AS my_role
            FROM client c LEFT JOIN (${r.sql}) cr ON cr.client_id = c.id`,
    params: r.params,
  };
}

function normalize(r: RowDataPacket): RowDataPacket {
  return { ...r, project_count: Number(r.project_count) } as RowDataPacket;
}

async function loadClient(conn: Q, actor: Actor, id: number): Promise<RowDataPacket> {
  const s = clientSelect(actor);
  const [rows] = await conn.query<RowDataPacket[]>(`${s.sql} WHERE c.id = ?`, [...s.params, id]);
  if (!rows[0]) throw new NotFoundError(`client #${id} not found`);
  return normalize(rows[0]);
}

const clientParams = numericParams("clientId");
const CODE = { minLength: 1, maxLength: 32, pattern: "^[A-Za-z0-9][A-Za-z0-9_.-]*$" };

export const clientRoutes = new Elysia({ name: "clients" })
  .use(authPlugin())
  .get("/clients", async ({ query, actor }) => {
    const s = clientSelect(actor);
    const f = visibleClientsFilter(actor, "c.id");
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `${s.sql} WHERE ${f.sql}${query.includeArchived === "true" ? "" : " AND c.archived_at_UTC IS NULL"}
        ORDER BY c.name ASC, c.id DESC${pageClause(parsePagination(query))}`,
      [...s.params, ...f.params],
    );
    return rows.map(normalize);
  }, {
    query: t.Object({ includeArchived: t.Optional(t.String()), limit: t.Optional(t.String()), offset: t.Optional(t.String()) }),
    detail: { tags: ["clients"], summary: "List visible clients" },
  })
  .post("/clients", async ({ body, actor, requestId }) => {
    requireAdmin(actor);
    const created = await withAudit({
      actor, entityType: "client", action: "create", table: "client", requestId,
      run: async (conn) => {
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO client (code, name, description, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [body.code.trim(), body.name.trim(), body.description ?? null],
        );
        return { id: res.insertId };
      },
    });
    return loadClient(rawPool, actor, created.id);
  }, {
    body: t.Object({
      code: t.String(CODE),
      name: t.String({ minLength: 1, maxLength: 255 }),
      description: t.Optional(t.Union([t.String(), t.Null()])),
    }),
    detail: { tags: ["clients"], summary: "Create a client (admin)" },
  })
  .get("/clients/:clientId", async ({ params, actor }) => {
    await requireClientRead(actor, params.clientId);
    return loadClient(rawPool, actor, params.clientId);
  }, { params: clientParams, detail: { tags: ["clients"], summary: "Get a client" } })
  .patch("/clients/:clientId", async ({ params, body, actor, requestId }) => {
    const id = params.clientId;
    await requireClientAdmin(actor, id);
    await withAudit({
      actor, entityType: "client", entityId: id, action: "update", table: "client", requestId,
      run: async (conn) => {
        const [cur] = await conn.query<RowDataPacket[]>("SELECT archived_at_UTC FROM client WHERE id = ?", [id]);
        if (!cur[0]) throw new NotFoundError(`client #${id} not found`);
        if (cur[0].archived_at_UTC != null) throw new ConflictError("client is archived");
        const set: string[] = [];
        const args: unknown[] = [];
        if (body.code !== undefined) { set.push("code = ?"); args.push(body.code.trim()); }
        if (body.name !== undefined) { set.push("name = ?"); args.push(body.name.trim()); }
        if (body.description !== undefined) { set.push("description = ?"); args.push(body.description); }
        if (set.length) {
          await conn.query(`UPDATE client SET ${set.join(", ")}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`, [...args, id]);
        }
      },
    });
    return loadClient(rawPool, actor, id);
  }, {
    params: clientParams,
    body: t.Object({
      code: t.Optional(t.String(CODE)),
      name: t.Optional(t.String({ minLength: 1, maxLength: 255 })),
      description: t.Optional(t.Union([t.String(), t.Null()])),
    }),
    detail: { tags: ["clients"], summary: "Update a client (admin / client_admin)" },
  })
  .post("/clients/:clientId/archive", async ({ params, actor, requestId }) => {
    requireAdmin(actor);
    const id = params.clientId;
    await withAudit({
      actor, entityType: "client", entityId: id, action: "archive", table: "client", requestId,
      run: async (conn) => {
        const [cur] = await conn.query<RowDataPacket[]>("SELECT archived_at_UTC FROM client WHERE id = ? FOR UPDATE", [id]);
        if (!cur[0]) throw new NotFoundError(`client #${id} not found`);
        if (cur[0].archived_at_UTC != null) throw new ConflictError(`client #${id} is already archived`);
        const [active] = await conn.query<RowDataPacket[]>(
          "SELECT COUNT(*) AS n FROM project WHERE client_id = ? AND archived_at_UTC IS NULL", [id],
        );
        if (Number(active[0]?.n ?? 0) > 0) {
          throw new ConflictError("client still has active projects; archive or move them first");
        }
        await conn.query("UPDATE client SET archived_at_UTC = UTC_TIMESTAMP(6), updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [id]);
      },
    });
    return loadClient(rawPool, actor, id);
  }, { params: clientParams, detail: { tags: ["clients"], summary: "Archive a client without active projects (admin)" } })
  .post("/clients/:clientId/restore", async ({ params, actor, requestId }) => {
    requireAdmin(actor);
    const id = params.clientId;
    await withAudit({
      actor, entityType: "client", entityId: id, action: "restore", table: "client", requestId,
      run: async (conn) => {
        const [cur] = await conn.query<RowDataPacket[]>("SELECT archived_at_UTC FROM client WHERE id = ?", [id]);
        if (!cur[0]) throw new NotFoundError(`client #${id} not found`);
        if (cur[0].archived_at_UTC == null) throw new ConflictError(`client #${id} is not archived`);
        await conn.query("UPDATE client SET archived_at_UTC = NULL, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [id]);
      },
    });
    return loadClient(rawPool, actor, id);
  }, { params: clientParams, detail: { tags: ["clients"], summary: "Restore an archived client (admin)" } })
  .get("/clients/:clientId/projects", async ({ params, query, actor }) => {
    await requireClientRead(actor, params.clientId);
    return listProjects(actor, { clientId: params.clientId, page: parsePagination(query) });
  }, {
    params: clientParams,
    query: t.Object({ limit: t.Optional(t.String()), offset: t.Optional(t.String()) }),
    detail: { tags: ["clients"], summary: "Visible projects of a client" },
  });
