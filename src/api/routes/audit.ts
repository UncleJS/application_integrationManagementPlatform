import { Elysia, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { parsePagination, pageClause } from "../pagination.ts";

export const auditRoutes = new Elysia({ name: "audit" })
  .get("/projects/:projectId/audit", async ({ params, query }) => {
    // Audit is global; we filter to entities that reference this project where possible.
    // For simplicity we join via entity_id present in tables that carry project_id.
    const projectId = Number(params.projectId);
    const args: unknown[] = [projectId];
    let sql = `
      SELECT a.* FROM audit_entry a
      WHERE
        (a.entity_type = 'project'   AND a.entity_id = ?)
        OR a.entity_id IN (
          SELECT id FROM person          WHERE project_id = ?
          UNION ALL SELECT id FROM \`system\` WHERE project_id = ?
          UNION ALL SELECT id FROM connection    WHERE project_id = ?
          UNION ALL SELECT id FROM data_mapping  WHERE project_id = ?
          UNION ALL SELECT id FROM flow          WHERE project_id = ?
          UNION ALL SELECT id FROM firewall_rule WHERE project_id = ?
          UNION ALL SELECT id FROM credential_location WHERE project_id = ?
          UNION ALL SELECT id FROM raci_assignment     WHERE project_id = ?
        )`;
    for (let i = 0; i < 8; i++) args.push(projectId);
    if (query.entityType) { sql += " AND a.entity_type = ?"; args.push(String(query.entityType)); }
    sql += ` ORDER BY a.occurred_at_UTC DESC${pageClause(parsePagination(query, { default: 500, max: 5000 }))}`;
    const [rows] = await rawPool.query<RowDataPacket[]>(sql, args);
    return rows;
  }, {
    query: t.Object({
      entityType: t.Optional(t.String()),
      limit: t.Optional(t.String()),
      offset: t.Optional(t.String()),
    }),
    detail: { tags: ["audit"], summary: "List audit entries for a project" },
  });
