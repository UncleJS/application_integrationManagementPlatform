import { Elysia, type Static, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { issueProjectScopedStableId } from "../../repo/ids.ts";
import { authPlugin, requireRole } from "../auth.ts";
import { literalUnion, paginationQuery, parsePagination, pageClause } from "../pagination.ts";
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

const linkConnBody = t.Object({ connectionId: t.Number() });
const linkFlowBody = t.Object({ flowId: t.Number() });

export const firewallRoutes = new Elysia({ name: "firewall" })
  .use(authPlugin())
  .get("/projects/:projectId/firewall-rules", async ({ params, query }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM firewall_rule WHERE project_id = ? ORDER BY id${pageClause(parsePagination(query))}`,
      [Number(params.projectId)],
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["firewall"], summary: "List firewall rules" } })
  .post("/projects/:projectId/firewall-rules", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const projectId = Number(params.projectId);
    return withAudit({
      actor, entityType: "firewall_rule", action: "create", table: "firewall_rule",
      run: async (conn) => {
        const stableId = await issueProjectScopedStableId(conn, projectId, "firewall_rule");
        const b = body as FwBody;
        const [res] = await conn.query(
          `INSERT INTO firewall_rule (project_id, stable_id, source_host, source_cidr, dest_host, dest_cidr, ports, protocol, device, change_ref, status, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [projectId, stableId, b.sourceHost ?? null, b.sourceCidr ?? null,
            b.destHost ?? null, b.destCidr ?? null, b.ports ?? null, b.protocol ?? "tcp",
            b.device ?? null, b.changeRef ?? null, b.status ?? "requested", b.notes ?? null],
        ) as any;
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM firewall_rule WHERE id = ?", [res.insertId]);
        return out[0];
      },
    });
  }, { body: fwBody, detail: { tags: ["firewall"], summary: "Create firewall rule (auto-issues FW-NN)" } })
  .patch("/firewall-rules/:id", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "firewall_rule", entityId: id, action: "update", table: "firewall_rule",
      run: async (conn) => {
        const map: Record<string, string> = {
          sourceHost: "source_host", sourceCidr: "source_cidr", destHost: "dest_host", destCidr: "dest_cidr",
          ports: "ports", protocol: "protocol", device: "device", changeRef: "change_ref",
          status: "status", notes: "notes",
        };
        const sets: string[] = []; const vals: unknown[] = [];
        const b = body as Partial<FwBody>;
        for (const [k, col] of Object.entries(map)) {
          if (Object.prototype.hasOwnProperty.call(b, k)) { sets.push(`\`${col}\` = ?`); vals.push((b as Record<string, unknown>)[k]); }
        }
        if (sets.length) await conn.query(`UPDATE firewall_rule SET ${sets.join(",")}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`, [...vals, id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM firewall_rule WHERE id = ?", [id]);
        if (!out[0]) throw new NotFoundError(`firewall_rule #${id}`);
        return out[0];
      },
    });
  }, { body: t.Partial(fwBody), detail: { tags: ["firewall"], summary: "Update firewall rule" } })
  .post("/firewall-rules/:id/archive", async ({ params, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "firewall_rule", entityId: id, action: "archive", table: "firewall_rule",
      run: async (conn) => {
        await conn.query("UPDATE firewall_rule SET archived_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM firewall_rule WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["firewall"], summary: "Archive firewall rule" } })
  .post("/firewall-rules/:id/restore", async ({ params, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "firewall_rule", entityId: id, action: "restore", table: "firewall_rule",
      run: async (conn) => {
        await conn.query("UPDATE firewall_rule SET archived_at_UTC = NULL WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM firewall_rule WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["firewall"], summary: "Restore firewall rule" } })
  .post("/firewall-rules/:id/connections", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const fwId = Number(params.id);
    return withAudit({
      actor, entityType: "firewall_rule_connection", action: "create", table: "firewall_rule_connection",
      run: async (conn) => {
        const b = body as Static<typeof linkConnBody>;
        await conn.query(
          `INSERT INTO firewall_rule_connection (firewall_rule_id, connection_id, created_at_UTC)
           VALUES (?, ?, UTC_TIMESTAMP(6)) ON DUPLICATE KEY UPDATE archived_at_UTC = NULL`,
          [fwId, b.connectionId],
        );
        const [out] = await conn.query<RowDataPacket[]>(
          "SELECT * FROM firewall_rule_connection WHERE firewall_rule_id = ? AND connection_id = ?", [fwId, b.connectionId],
        );
        return out[0];
      },
    });
  }, { body: linkConnBody, detail: { tags: ["firewall"], summary: "Link firewall rule to connection" } })
  .post("/firewall-rules/:id/flows", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const fwId = Number(params.id);
    return withAudit({
      actor, entityType: "firewall_rule_flow", action: "create", table: "firewall_rule_flow",
      run: async (conn) => {
        const b = body as Static<typeof linkFlowBody>;
        await conn.query(
          `INSERT INTO firewall_rule_flow (firewall_rule_id, flow_id, created_at_UTC)
           VALUES (?, ?, UTC_TIMESTAMP(6)) ON DUPLICATE KEY UPDATE archived_at_UTC = NULL`,
          [fwId, b.flowId],
        );
        const [out] = await conn.query<RowDataPacket[]>(
          "SELECT * FROM firewall_rule_flow WHERE firewall_rule_id = ? AND flow_id = ?", [fwId, b.flowId],
        );
        return out[0];
      },
    });
  }, { body: linkFlowBody, detail: { tags: ["firewall"], summary: "Link firewall rule to flow" } });
