// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, type Static, t } from "elysia";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { issueProjectScopedStableId } from "../../repo/ids.ts";
import { assertProjectWritable } from "../../repo/scope.ts";
import { authPlugin, authorizeRow, requireProjectRead, requireProjectWrite } from "../auth.ts";
import { linkRow, loadRow, patchSchema, pickCols, setArchived, unlinkRow, updateRow } from "../crud.ts";
import { idParams, literalUnion, numericParams, paginationQuery, parsePagination, pageClause, projectIdParams } from "../pagination.ts";
import { FW_PROTOCOL, FW_STATUS } from "../../shared/enums.ts";

const fwBody = t.Object({
  sourceHost: t.Optional(t.String({ maxLength: 255 })),
  sourceCidr: t.Optional(t.String({ maxLength: 64 })),
  destHost: t.Optional(t.String({ maxLength: 255 })),
  destCidr: t.Optional(t.String({ maxLength: 64 })),
  ports: t.Optional(t.String({ maxLength: 255 })),
  protocol: t.Optional(literalUnion(FW_PROTOCOL)),
  device: t.Optional(t.String({ maxLength: 255 })),
  changeRef: t.Optional(t.String({ maxLength: 255 })),
  status: t.Optional(literalUnion(FW_STATUS)),
  notes: t.Optional(t.String()),
});
type FwBody = Static<typeof fwBody>;

const linkConnBody = t.Object({ connectionId: t.Integer({ minimum: 1 }) });
const linkFlowBody = t.Object({ flowId: t.Integer({ minimum: 1 }) });

const FW_COLS: Record<string, string> = {
  sourceHost: "source_host", sourceCidr: "source_cidr", destHost: "dest_host", destCidr: "dest_cidr",
  ports: "ports", protocol: "protocol", device: "device", changeRef: "change_ref",
  status: "status", notes: "notes",
};

export const firewallRoutes = new Elysia({ name: "firewall" })
  .use(authPlugin())
  .get("/projects/:projectId/firewall-rules", async ({ params, query, actor }) => {
    await requireProjectRead(actor, params.projectId);
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM firewall_rule WHERE project_id = ? ORDER BY created_at_UTC DESC, id DESC${pageClause(parsePagination(query))}`,
      [params.projectId],
    );
    return rows;
  }, { params: projectIdParams, query: paginationQuery, detail: { tags: ["firewall"], summary: "List firewall rules" } })
  .get("/firewall-rules/:id", async ({ params, actor }) => {
    await authorizeRow(actor, "firewall_rule", params.id, "read");
    const r = await loadRow(rawPool, "firewall_rule", params.id);
    if (!r) throw new NotFoundError(`firewall_rule #${params.id} not found`);
    return r;
  }, { params: idParams, detail: { tags: ["firewall"], summary: "Get firewall rule" } })
  .post("/projects/:projectId/firewall-rules", async ({ params, body, actor, requestId }) => {
    const projectId = params.projectId;
    await requireProjectWrite(actor, projectId);
    const b = body as FwBody;
    return withAudit({
      actor, entityType: "firewall_rule", action: "create", table: "firewall_rule", projectId, requestId,
      run: async (conn) => {
        await assertProjectWritable(conn, projectId);
        const stableId = await issueProjectScopedStableId(conn, projectId, "firewall_rule");
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO firewall_rule (project_id, stable_id, source_host, source_cidr, dest_host, dest_cidr, ports, protocol, device, change_ref, status, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [projectId, stableId, b.sourceHost ?? null, b.sourceCidr ?? null,
            b.destHost ?? null, b.destCidr ?? null, b.ports ?? null, b.protocol ?? "tcp",
            b.device ?? null, b.changeRef ?? null, b.status ?? "requested", b.notes ?? null],
        );
        return (await loadRow(conn, "firewall_rule", res.insertId)) as RowDataPacket;
      },
    });
  }, { params: projectIdParams, body: fwBody, detail: { tags: ["firewall"], summary: "Create firewall rule (auto-issues FW-NN)" } })
  .patch("/firewall-rules/:id", async ({ params, body, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "firewall_rule", id, "write");
    const set = pickCols(body as Record<string, unknown>, FW_COLS);
    if (set.protocol === null) set.protocol = "tcp";
    if (set.status === null) set.status = "requested";
    return updateRow({ actor, requestId, table: "firewall_rule", entityType: "firewall_rule", id, projectId, set });
  }, { params: idParams, body: patchSchema(fwBody), detail: { tags: ["firewall"], summary: "Update firewall rule" } })
  .post("/firewall-rules/:id/archive", async ({ params, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "firewall_rule", id, "write");
    return setArchived({ actor, requestId, table: "firewall_rule", entityType: "firewall_rule", id, projectId, archive: true });
  }, { params: idParams, detail: { tags: ["firewall"], summary: "Archive firewall rule" } })
  .post("/firewall-rules/:id/restore", async ({ params, actor, requestId }) => {
    const id = params.id;
    const projectId = await authorizeRow(actor, "firewall_rule", id, "write");
    return setArchived({ actor, requestId, table: "firewall_rule", entityType: "firewall_rule", id, projectId, archive: false });
  }, { params: idParams, detail: { tags: ["firewall"], summary: "Restore firewall rule" } })
  .get("/firewall-rules/:id/connections", async ({ params, query, actor }) => {
    await authorizeRow(actor, "firewall_rule", params.id, "read");
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT l.*, c.stable_id, c.name FROM firewall_rule_connection l JOIN connection c ON c.id = l.connection_id
        WHERE l.firewall_rule_id = ? AND l.archived_at_UTC IS NULL ORDER BY l.created_at_UTC DESC, l.id DESC${pageClause(parsePagination(query))}`,
      [params.id],
    );
    return rows;
  }, { params: idParams, query: paginationQuery, detail: { tags: ["firewall"], summary: "List connections linked to a firewall rule" } })
  .post("/firewall-rules/:id/connections", async ({ params, body, actor, requestId }) => {
    const fwId = params.id;
    const projectId = await authorizeRow(actor, "firewall_rule", fwId, "write");
    return linkRow({
      actor, requestId, table: "firewall_rule_connection", parentCol: "firewall_rule_id", parentTable: "firewall_rule",
      parentId: fwId, childCol: "connection_id", childTable: "connection", childId: body.connectionId,
      childField: "connectionId", projectId,
    });
  }, { params: idParams, body: linkConnBody, detail: { tags: ["firewall"], summary: "Link firewall rule to connection" } })
  .post("/firewall-rules/:id/connections/:connectionId/archive", async ({ params, actor, requestId }) => {
    const fwId = params.id;
    const projectId = await authorizeRow(actor, "firewall_rule", fwId, "write");
    return unlinkRow({
      actor, requestId, table: "firewall_rule_connection", parentCol: "firewall_rule_id", parentTable: "firewall_rule",
      parentId: fwId, childCol: "connection_id", childTable: "connection", childId: params.connectionId, projectId,
    });
  }, { params: numericParams("id", "connectionId"), detail: { tags: ["firewall"], summary: "Unlink (archive) a connection from a firewall rule" } })
  .get("/firewall-rules/:id/flows", async ({ params, query, actor }) => {
    await authorizeRow(actor, "firewall_rule", params.id, "read");
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT l.*, f.stable_id, f.name FROM firewall_rule_flow l JOIN flow f ON f.id = l.flow_id
        WHERE l.firewall_rule_id = ? AND l.archived_at_UTC IS NULL ORDER BY l.created_at_UTC DESC, l.id DESC${pageClause(parsePagination(query))}`,
      [params.id],
    );
    return rows;
  }, { params: idParams, query: paginationQuery, detail: { tags: ["firewall"], summary: "List flows linked to a firewall rule" } })
  .post("/firewall-rules/:id/flows", async ({ params, body, actor, requestId }) => {
    const fwId = params.id;
    const projectId = await authorizeRow(actor, "firewall_rule", fwId, "write");
    return linkRow({
      actor, requestId, table: "firewall_rule_flow", parentCol: "firewall_rule_id", parentTable: "firewall_rule",
      parentId: fwId, childCol: "flow_id", childTable: "flow", childId: body.flowId, childField: "flowId", projectId,
    });
  }, { params: idParams, body: linkFlowBody, detail: { tags: ["firewall"], summary: "Link firewall rule to flow" } })
  .post("/firewall-rules/:id/flows/:flowId/archive", async ({ params, actor, requestId }) => {
    const fwId = params.id;
    const projectId = await authorizeRow(actor, "firewall_rule", fwId, "write");
    return unlinkRow({
      actor, requestId, table: "firewall_rule_flow", parentCol: "firewall_rule_id", parentTable: "firewall_rule",
      parentId: fwId, childCol: "flow_id", childTable: "flow", childId: params.flowId, projectId,
    });
  }, { params: numericParams("id", "flowId"), detail: { tags: ["firewall"], summary: "Unlink (archive) a flow from a firewall rule" } });
