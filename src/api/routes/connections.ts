import { Elysia, type Static, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { issueProjectScopedStableId } from "../../repo/ids.ts";
import { authPlugin, requireRole } from "../auth.ts";
import { literalUnion, paginationQuery, parsePagination, pageClause } from "../pagination.ts";
import { CONNECTION_PROTOCOL, CONNECTION_DIRECTION } from "../../shared/enums.ts";

const connBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 255 }),
  sourceEndpointId: t.Number(),
  destEndpointId: t.Number(),
  sourceHost: t.Optional(t.String({ maxLength: 255 })),
  sourceCidr: t.Optional(t.String({ maxLength: 64 })),
  destHost: t.Optional(t.String({ maxLength: 255 })),
  destCidr: t.Optional(t.String({ maxLength: 64 })),
  ports: t.Optional(t.String({ maxLength: 255 })),
  protocol: t.Optional(literalUnion(CONNECTION_PROTOCOL)),
  direction: literalUnion(CONNECTION_DIRECTION),
  notes: t.Optional(t.String()),
});
type ConnBody = Static<typeof connBody>;

const overlayBody = t.Object({
  environmentId: t.Number(),
  sourceHost: t.Optional(t.String({ maxLength: 255 })),
  sourceCidr: t.Optional(t.String({ maxLength: 64 })),
  destHost: t.Optional(t.String({ maxLength: 255 })),
  destCidr: t.Optional(t.String({ maxLength: 64 })),
  ports: t.Optional(t.String({ maxLength: 255 })),
  notes: t.Optional(t.String()),
});

const connectionPersonBody = t.Object({
  personId: t.Number(),
  responsibility: t.String({ minLength: 1, maxLength: 64 }),
  side: t.Union([t.Literal("source"), t.Literal("destination"), t.Literal("network"), t.Literal("both")]),
  notes: t.Optional(t.String()),
});

export const connectionRoutes = new Elysia({ name: "connections" })
  .use(authPlugin())
  .get("/projects/:projectId/connections", async ({ params, query }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM connection WHERE project_id = ? ORDER BY id${pageClause(parsePagination(query))}`,
      [Number(params.projectId)],
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["connections"], summary: "List connections" } })
  .get("/connections/:id", async ({ params }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>("SELECT * FROM connection WHERE id = ?", [Number(params.id)]);
    if (!rows[0]) throw new NotFoundError(`connection #${params.id}`);
    return rows[0];
  }, { detail: { tags: ["connections"], summary: "Get connection" } })
  .post("/projects/:projectId/connections", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const projectId = Number(params.projectId);
    return withAudit({
      actor, entityType: "connection", action: "create", table: "connection",
      run: async (conn) => {
        const stableId = await issueProjectScopedStableId(conn, projectId, "connection");
        const b = body as ConnBody;
        const [res] = await conn.query(
          `INSERT INTO connection (project_id, stable_id, name, source_endpoint_id, dest_endpoint_id, source_host, source_cidr, dest_host, dest_cidr, ports, protocol, direction, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [
            projectId, stableId, b.name, b.sourceEndpointId, b.destEndpointId,
            b.sourceHost ?? null, b.sourceCidr ?? null, b.destHost ?? null, b.destCidr ?? null,
            b.ports ?? null, b.protocol ?? "https", b.direction, b.notes ?? null,
          ],
        ) as any;
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM connection WHERE id = ?", [res.insertId]);
        return out[0];
      },
    });
  }, { body: connBody, detail: { tags: ["connections"], summary: "Create connection (auto-issues CONN-NN)" } })
  .patch("/connections/:id", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "connection", entityId: id, action: "update", table: "connection",
      run: async (conn) => {
        const map: Record<string, string> = {
          name: "name", sourceEndpointId: "source_endpoint_id", destEndpointId: "dest_endpoint_id",
          sourceHost: "source_host", sourceCidr: "source_cidr", destHost: "dest_host", destCidr: "dest_cidr",
          ports: "ports", protocol: "protocol", direction: "direction", notes: "notes",
        };
        const sets: string[] = []; const vals: unknown[] = [];
        const b = body as Partial<ConnBody>;
        for (const [k, col] of Object.entries(map)) {
          if (Object.prototype.hasOwnProperty.call(b, k)) { sets.push(`\`${col}\` = ?`); vals.push((b as Record<string, unknown>)[k]); }
        }
        if (sets.length) await conn.query(`UPDATE connection SET ${sets.join(",")}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`, [...vals, id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM connection WHERE id = ?", [id]);
        if (!out[0]) throw new NotFoundError(`connection #${id}`);
        return out[0];
      },
    });
  }, { body: t.Partial(connBody), detail: { tags: ["connections"], summary: "Update connection" } })
  .post("/connections/:id/archive", async ({ params, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "connection", entityId: id, action: "archive", table: "connection",
      run: async (conn) => {
        await conn.query("UPDATE connection SET archived_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM connection WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["connections"], summary: "Archive connection" } })
  .post("/connections/:id/restore", async ({ params, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "connection", entityId: id, action: "restore", table: "connection",
      run: async (conn) => {
        await conn.query("UPDATE connection SET archived_at_UTC = NULL WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM connection WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["connections"], summary: "Restore connection" } })
  .post("/connections/:id/overlays", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const connectionId = Number(params.id);
    return withAudit({
      actor, entityType: "connection_env_overlay", action: "create", table: "connection_env_overlay",
      run: async (conn) => {
        const b = body as Static<typeof overlayBody>;
        await conn.query(
          `INSERT INTO connection_env_overlay (connection_id, environment_id, source_host, source_cidr, dest_host, dest_cidr, ports, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))
           ON DUPLICATE KEY UPDATE source_host=VALUES(source_host), source_cidr=VALUES(source_cidr),
             dest_host=VALUES(dest_host), dest_cidr=VALUES(dest_cidr), ports=VALUES(ports), notes=VALUES(notes), updated_at_UTC=UTC_TIMESTAMP(6)`,
          [connectionId, b.environmentId, b.sourceHost ?? null, b.sourceCidr ?? null,
            b.destHost ?? null, b.destCidr ?? null, b.ports ?? null, b.notes ?? null],
        );
        const [out] = await conn.query<RowDataPacket[]>(
          "SELECT * FROM connection_env_overlay WHERE connection_id = ? AND environment_id = ?",
          [connectionId, b.environmentId],
        );
        return out[0];
      },
    });
  }, { body: overlayBody, detail: { tags: ["connections"], summary: "Upsert env overlay for connection" } })
  .post("/connections/:id/people", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const connectionId = Number(params.id);
    return withAudit({
      actor, entityType: "connection_person", action: "create", table: "connection_person",
      run: async (conn) => {
        const b = body as Static<typeof connectionPersonBody>;
        const [res] = await conn.query(
          `INSERT INTO connection_person (connection_id, person_id, responsibility, side, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [connectionId, b.personId, b.responsibility, b.side, b.notes ?? null],
        ) as any;
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM connection_person WHERE id = ?", [res.insertId]);
        return out[0];
      },
    });
  }, { body: connectionPersonBody, detail: { tags: ["connections"], summary: "Attach a person to a connection" } })
  .get("/connections/:id/people", async ({ params, query }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT cp.*, p.full_name, p.email FROM connection_person cp JOIN person p ON p.id = cp.person_id WHERE cp.connection_id = ?${pageClause(parsePagination(query))}`,
      [Number(params.id)],
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["connections"], summary: "List people attached to a connection" } });
