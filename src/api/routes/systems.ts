import { Elysia, type Static, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { issueProjectScopedStableId } from "../../repo/ids.ts";
import { authPlugin, requireRole } from "../auth.ts";
import { literalUnion, paginationQuery, parsePagination, pageClause } from "../pagination.ts";
import { SYSTEM_ROLE, SYSTEM_HOSTING, SYSTEM_AUTH_METHOD } from "../../shared/enums.ts";

const systemBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 255 }),
  role: t.Optional(literalUnion(SYSTEM_ROLE)),
  vendor: t.Optional(t.String({ maxLength: 255 })),
  product: t.Optional(t.String({ maxLength: 255 })),
  version: t.Optional(t.String({ maxLength: 64 })),
  hosting: t.Optional(literalUnion(SYSTEM_HOSTING)),
  authMethod: t.Optional(literalUnion(SYSTEM_AUTH_METHOD)),
  baseUrl: t.Optional(t.String({ maxLength: 512 })),
  apiDocUrl: t.Optional(t.String({ maxLength: 512 })),
  rateLimitNotes: t.Optional(t.String()),
  sandboxAvailable: t.Optional(t.Boolean()),
  sorFor: t.Optional(t.String()),
  notes: t.Optional(t.String()),
});
type SystemBody = Static<typeof systemBody>;

const systemPersonBody = t.Object({
  personId: t.Number(),
  responsibility: t.String({ minLength: 1, maxLength: 64 }),
  notes: t.Optional(t.String()),
});

export const systemRoutes = new Elysia({ name: "systems" })
  .use(authPlugin())
  .get("/projects/:projectId/systems", async ({ params, query }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM \`system\` WHERE project_id = ? ORDER BY id${pageClause(parsePagination(query))}`,
      [Number(params.projectId)],
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["systems"], summary: "List systems in project" } })
  .get("/systems/:systemId", async ({ params }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>("SELECT * FROM `system` WHERE id = ?", [Number(params.systemId)]);
    if (!rows[0]) throw new NotFoundError(`system #${params.systemId}`);
    return rows[0];
  }, { detail: { tags: ["systems"], summary: "Get system" } })
  .post("/projects/:projectId/systems", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const projectId = Number(params.projectId);
    return withAudit({
      actor, entityType: "system", action: "create", table: "system",
      run: async (conn) => {
        const stableId = await issueProjectScopedStableId(conn, projectId, "system");
        const b = body as SystemBody;
        const [res] = await conn.query(
          `INSERT INTO \`system\` (project_id, stable_id, name, role, vendor, product, version, hosting, auth_method, base_url, api_doc_url, rate_limit_notes, sandbox_available, sor_for, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [
            projectId, stableId, b.name, b.role ?? "both", b.vendor ?? null, b.product ?? null, b.version ?? null,
            b.hosting ?? null, b.authMethod ?? null, b.baseUrl ?? null, b.apiDocUrl ?? null,
            b.rateLimitNotes ?? null, !!b.sandboxAvailable, b.sorFor ?? null, b.notes ?? null,
          ],
        ) as any;
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM `system` WHERE id = ?", [res.insertId]);
        return out[0];
      },
    });
  }, { body: systemBody, detail: { tags: ["systems"], summary: "Create system (auto-issues SYS-A/B/C…)" } })
  .patch("/systems/:systemId", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.systemId);
    return withAudit({
      actor, entityType: "system", entityId: id, action: "update", table: "system",
      run: async (conn) => {
        const map: Record<string, string> = {
          name: "name", role: "role", vendor: "vendor", product: "product", version: "version",
          hosting: "hosting", authMethod: "auth_method", baseUrl: "base_url", apiDocUrl: "api_doc_url",
          rateLimitNotes: "rate_limit_notes", sandboxAvailable: "sandbox_available", sorFor: "sor_for", notes: "notes",
        };
        const sets: string[] = []; const vals: unknown[] = [];
        const b = body as Partial<SystemBody>;
        for (const [k, col] of Object.entries(map)) {
          if (Object.prototype.hasOwnProperty.call(b, k)) { sets.push(`\`${col}\` = ?`); vals.push((b as Record<string, unknown>)[k]); }
        }
        if (sets.length === 0) { const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM `system` WHERE id = ?", [id]); return out[0]; }
        await conn.query(`UPDATE \`system\` SET ${sets.join(",")}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`, [...vals, id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM `system` WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { body: t.Partial(systemBody), detail: { tags: ["systems"], summary: "Update system" } })
  .post("/systems/:systemId/archive", async ({ params, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.systemId);
    return withAudit({
      actor, entityType: "system", entityId: id, action: "archive", table: "system",
      run: async (conn) => {
        await conn.query("UPDATE `system` SET archived_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM `system` WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["systems"], summary: "Archive system" } })
  .post("/systems/:systemId/restore", async ({ params, actor }) => {
    requireRole(actor, "admin", "editor");
    const id = Number(params.systemId);
    return withAudit({
      actor, entityType: "system", entityId: id, action: "restore", table: "system",
      run: async (conn) => {
        await conn.query("UPDATE `system` SET archived_at_UTC = NULL WHERE id = ?", [id]);
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM `system` WHERE id = ?", [id]);
        return out[0];
      },
    });
  }, { detail: { tags: ["systems"], summary: "Restore system" } })
  .get("/systems/:systemId/people", async ({ params, query }) => {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT sp.*, p.full_name, p.email FROM system_person sp JOIN person p ON p.id = sp.person_id WHERE sp.system_id = ?${pageClause(parsePagination(query))}`,
      [Number(params.systemId)],
    );
    return rows;
  }, { query: paginationQuery, detail: { tags: ["systems"], summary: "List people attached to a system" } })
  .post("/systems/:systemId/people", async ({ params, body, actor }) => {
    requireRole(actor, "admin", "editor");
    const systemId = Number(params.systemId);
    return withAudit({
      actor, entityType: "system_person", action: "create", table: "system_person",
      run: async (conn) => {
        const b = body as Static<typeof systemPersonBody>;
        const [res] = await conn.query(
          `INSERT INTO system_person (system_id, person_id, responsibility, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [systemId, b.personId, b.responsibility, b.notes ?? null],
        ) as any;
        const [out] = await conn.query<RowDataPacket[]>("SELECT * FROM system_person WHERE id = ?", [res.insertId]);
        return out[0];
      },
    });
  }, { body: systemPersonBody, detail: { tags: ["systems"], summary: "Attach a person to a system with a responsibility" } });
