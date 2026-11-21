// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, type Static, t } from "elysia";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { issueProjectScopedStableId } from "../../repo/ids.ts";
import { assertParentWritable, assertProjectWritable, assertSameProject } from "../../repo/scope.ts";
import { authPlugin, authorizeRow, requireProjectRead, requireProjectWrite } from "../auth.ts";
import { loadRow, patchSchema, pickCols, setArchived, updateRow, upsertOverlay } from "../crud.ts";
import { idParams, literalUnion, paginationQuery, parsePagination, pageClause, projectIdParams } from "../pagination.ts";
import { CONNECTION_PROTOCOL, CONNECTION_DIRECTION } from "../../shared/enums.ts";

const connBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 255 }),
  sourceEndpointId: t.Integer({ minimum: 1 }),
  destEndpointId: t.Integer({ minimum: 1 }),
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
  environmentId: t.Integer({ minimum: 1 }),
  sourceHost: t.Optional(t.String({ maxLength: 255 })),
  sourceCidr: t.Optional(t.String({ maxLength: 64 })),
  destHost: t.Optional(t.String({ maxLength: 255 })),
  destCidr: t.Optional(t.String({ maxLength: 64 })),
  ports: t.Optional(t.String({ maxLength: 255 })),
  notes: t.Optional(t.String()),
});

const connectionPersonBody = t.Object({
  personId: t.Integer({ minimum: 1 }),
  responsibility: t.String({ minLength: 1, maxLength: 64 }),
  side: t.Union([t.Literal("source"), t.Literal("destination"), t.Literal("network"), t.Literal("both")]),
  notes: t.Optional(t.String()),
});

const CONN_COLS: Record<string, string> = {
  name: "name", sourceEndpointId: "source_endpoint_id", destEndpointId: "dest_endpoint_id",
  sourceHost: "source_host", sourceCidr: "source_cidr", destHost: "dest_host", destCidr: "dest_cidr",
  ports: "ports", protocol: "protocol", direction: "direction", notes: "notes",
};

export const connectionRoutes = new Elysia({ name: "connections" })
  .use(authPlugin())
  .get("/projects/:projectId/connections", async ({ params, query, actor }) => {
    await requireProjectRead(actor, params.projectId);
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM connection WHERE project_id = ? ORDER BY created_at_UTC DESC, id DESC${pageClause(parsePagination(query))}`,
      [params.projectId],
    );
    return rows;
  }, { params: projectIdParams, query: paginationQuery, detail: { tags: ["connections"], summary: "List connections" } })
  .get("/connections/:id", async ({ params, actor }) => {
    await authorizeRow(actor, "connection", params.id, "read");
    const r = await loadRow(rawPool, "connection", params.id);
    if (!r) throw new NotFoundError(`connection #${params.id} not found`);
    return r;
  }, { params: idParams, detail: { tags: ["connections"], summary: "Get connection" } })
  .post("/projects/:projectId/connections", async ({ params, body, actor, requestId }) => {
    const projectId = params.projectId;
    await requireProjectWrite(actor, projectId);
    const b = body as ConnBody;
    return withAudit({
      actor, entityType: "connection", action: "create", table: "connection", projectId, requestId,
      run: async (conn) => {
        await assertProjectWritable(conn, projectId);
        await assertSameProject(conn, "endpoint", b.sourceEndpointId, projectId, { field: "sourceEndpointId" });
        await assertSameProject(conn, "endpoint", b.destEndpointId, projectId, { field: "destEndpointId" });
        const stableId = await issueProjectScopedStableId(conn, projectId, "connection");
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO connection (project_id, stable_id, name, source_endpoint_id, dest_endpoint_id, source_host, source_cidr, dest_host, dest_cidr, ports, protocol, direction, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [
            projectId, stableId, b.name, b.sourceEndpointId, b.destEndpointId,
            b.sourceHost ?? null, b.sourceCidr ?? null, b.destHost ?? null, b.destCidr ?? null,
            b.ports ?? null, b.protocol ?? "https", b.direction, b.notes ?? null,
          ],
        );
        return (await loadRow(conn, "connection", res.insertId)) as RowDataPacket;
      },
    });
  }, { params: projectIdParams, body: connBody, detail: { tags: ["connections"], summary: "Create connection (auto-issues CONN-NN)" } })
  .patch("/connections/:id", async ({ params, body, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "connection", id, "write");
    const b = body as Partial<ConnBody>;
    const set = pickCols(b as Record<string, unknown>, CONN_COLS);
    return updateRow({
      actor, requestId, table: "connection", entityType: "connection", id, projectId, set,
      beforeWrite: async (conn) => {
        await assertSameProject(conn, "endpoint", b.sourceEndpointId, projectId, { field: "sourceEndpointId" });
        await assertSameProject(conn, "endpoint", b.destEndpointId, projectId, { field: "destEndpointId" });
      },
    });
  }, { params: idParams, body: patchSchema(connBody), detail: { tags: ["connections"], summary: "Update connection" } })
  .post("/connections/:id/archive", async ({ params, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "connection", id, "write");
    return setArchived({ actor, requestId, table: "connection", entityType: "connection", id, projectId, archive: true });
  }, { params: idParams, detail: { tags: ["connections"], summary: "Archive connection" } })
  .post("/connections/:id/restore", async ({ params, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "connection", id, "write");
    return setArchived({ actor, requestId, table: "connection", entityType: "connection", id, projectId, archive: false });
  }, { params: idParams, detail: { tags: ["connections"], summary: "Restore connection" } })
  .get("/connections/:id/overlays", async ({ params, query, actor }) => {
    await authorizeRow(actor, "connection", params.id, "read");
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM connection_env_overlay WHERE connection_id = ? ORDER BY created_at_UTC DESC, id DESC${pageClause(parsePagination(query))}`,
      [params.id],
    );
    return rows;
  }, { params: idParams, query: paginationQuery, detail: { tags: ["connections"], summary: "List env overlays for a connection" } })
  .post("/connections/:id/overlays", async ({ params, body, actor, requestId }) => {
    const connectionId = params.id;
    const projectId = await authorizeRow(actor, "connection", connectionId, "write");
    const b = body as Static<typeof overlayBody>;
    return upsertOverlay({
      actor, requestId, table: "connection_env_overlay", entityType: "connection_env_overlay",
      parentCol: "connection_id", parentTable: "connection", parentId: connectionId, projectId,
      environmentId: b.environmentId,
      values: {
        source_host: b.sourceHost ?? null, source_cidr: b.sourceCidr ?? null,
        dest_host: b.destHost ?? null, dest_cidr: b.destCidr ?? null,
        ports: b.ports ?? null, notes: b.notes ?? null,
      },
    });
  }, { params: idParams, body: overlayBody, detail: { tags: ["connections"], summary: "Upsert env overlay for connection" } })
  .post("/connections/:id/people", async ({ params, body, actor, requestId }) => {
    const connectionId = params.id;
    const projectId = await authorizeRow(actor, "connection", connectionId, "write");
    const b = body as Static<typeof connectionPersonBody>;
    return withAudit({
      actor, entityType: "connection_person", action: "create", table: "connection_person", projectId, requestId,
      run: async (conn) => {
        await assertParentWritable(conn, "connection", connectionId);
        await assertSameProject(conn, "person", b.personId, projectId, { field: "personId" });
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO connection_person (connection_id, person_id, responsibility, side, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [connectionId, b.personId, b.responsibility, b.side, b.notes ?? null],
        );
        return (await loadRow(conn, "connection_person", res.insertId)) as RowDataPacket;
      },
    });
  }, { params: idParams, body: connectionPersonBody, detail: { tags: ["connections"], summary: "Attach a person to a connection" } })
  .get("/connections/:id/people", async ({ params, query, actor }) => {
    await authorizeRow(actor, "connection", params.id, "read");
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT cp.*, p.full_name, p.email FROM connection_person cp JOIN person p ON p.id = cp.person_id
        WHERE cp.connection_id = ? ORDER BY cp.created_at_UTC DESC, cp.id DESC${pageClause(parsePagination(query))}`,
      [params.id],
    );
    return rows;
  }, { params: idParams, query: paginationQuery, detail: { tags: ["connections"], summary: "List people attached to a connection" } });
