import { Elysia, type Static, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { ensureSingleAccountable } from "../../repo/raci.ts";
import { authPlugin, requireRole } from "../auth.ts";
import { parsePagination, pageClause } from "../pagination.ts";

const raciBody = t.Object({
  workItemType: t.String({ minLength: 1, maxLength: 64 }),
  workItemId: t.Number(),
  role: t.Union([t.Literal("R"), t.Literal("A"), t.Literal("C"), t.Literal("I")]),
  personId: t.Number(),
  notes: t.Optional(t.String()),
});
type RaciBody = Static<typeof raciBody>;

export const raciRoutes = new Elysia({ name: "raci" })
  .use(authPlugin())
  .get("/projects/:projectId/raci", async ({ params, query }) => {
    const projectId = Number(params.projectId);
    const args: unknown[] = [projectId];
    let sql = "SELECT * FROM raci_assignment WHERE project_id = ?";
    if (query.workItemType) { sql += " AND work_item_type = ?"; args.push(String(query.workItemType)); }
    if (query.workItemId) { sql += " AND work_item_id = ?"; args.push(Number(query.workItemId)); }
    sql += ` ORDER BY work_item_type, work_item_id, role${pageClause(parsePagination(query))}`;
    const [rows] = await rawPool.query<RowDataPacket[]>(sql, args);
    return rows;
  }, {
    query: t.Object({
      workItemType: t.Optional(t.String()),
      workItemId: t.Optional(t.String()),
      limit: t.Optional(t.String()),
      offset: t.Optional(t.String()),
    }),
    detail: { tags: ["raci"], summary: "List RACI assignments (optionally filtered)" },
  })
  .post("/projects/:projectId/raci", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const projectId = Number(params.projectId);
    return withAudit({
      actor, entityType: "raci_assignment", action: "create", table: "raci_assignment",
      run: async (conn) => {
        const b = body as RaciBody;
        await ensureSingleAccountable(conn, b.workItemType, b.workItemId, b.role);
        const [res] = await conn.query(
          `INSERT INTO raci_assignment (project_id, work_item_type, work_item_id, role, person_id, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [projectId, b.workItemType, b.workItemId, b.role, b.personId, b.notes ?? null],
        ) as any;
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM raci_assignment WHERE id = ?", [res.insertId]);
        return out[0];
      },
    });
  }, { body: raciBody, detail: { tags: ["raci"], summary: "Assign RACI (Accountable enforced unique by DB)" } })
  .post("/raci/:id/archive", async ({ params, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "raci_assignment", entityId: id, action: "archive", table: "raci_assignment",
      run: async (conn) => {
        await conn.query("UPDATE raci_assignment SET archived_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM raci_assignment WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["raci"], summary: "Archive RACI assignment" } })
  .post("/raci/:id/restore", async ({ params, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.id);
    return withAudit({
      actor, entityType: "raci_assignment", entityId: id, action: "restore", table: "raci_assignment",
      run: async (conn) => {
        await conn.query("UPDATE raci_assignment SET archived_at_UTC = NULL WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM raci_assignment WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["raci"], summary: "Restore RACI assignment" } });
