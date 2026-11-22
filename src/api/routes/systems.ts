// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { Elysia, type Static, t } from "elysia";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError } from "../../shared/errors.ts";
import { assertNetFields } from "../../shared/net.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { issueProjectScopedStableId } from "../../repo/ids.ts";
import { assertParentWritable, assertProjectWritable, assertSameProject } from "../../repo/scope.ts";
import { authPlugin, authorizeRow, requireProjectRead, requireProjectWrite } from "../auth.ts";
import { loadRow, patchSchema, pickCols, setArchived, updateRow } from "../crud.ts";
import { literalUnion, numericParams, paginationQuery, parsePagination, pageClause, projectIdParams } from "../pagination.ts";
import { SYSTEM_ROLE, SYSTEM_HOSTING, SYSTEM_AUTH_METHOD, SYSTEM_PERSON_ROLE } from "../../shared/enums.ts";

const systemBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 255 }),
  role: t.Optional(literalUnion(SYSTEM_ROLE)),
  vendor: t.Optional(t.String({ maxLength: 255 })),
  product: t.Optional(t.String({ maxLength: 255 })),
  version: t.Optional(t.String({ maxLength: 64 })),
  hosting: t.Optional(literalUnion(SYSTEM_HOSTING)),
  authMethod: t.Optional(literalUnion(SYSTEM_AUTH_METHOD)),
  baseUrl: t.Optional(t.String({ maxLength: 512 })),
  hostname: t.Optional(t.String({ maxLength: 255 })),
  ipAddress: t.Optional(t.String({ maxLength: 45 })),
  apiDocUrl: t.Optional(t.String({ maxLength: 512 })),
  rateLimitNotes: t.Optional(t.String()),
  sandboxAvailable: t.Optional(t.Boolean()),
  sorFor: t.Optional(t.String()),
  notes: t.Optional(t.String()),
});
type SystemBody = Static<typeof systemBody>;

const systemPersonBody = t.Object({
  personId: t.Integer({ minimum: 1 }),
  responsibility: literalUnion(SYSTEM_PERSON_ROLE),
  notes: t.Optional(t.String()),
});

const systemPersonPatch = t.Object({
  responsibility: t.Optional(literalUnion(SYSTEM_PERSON_ROLE)),
  notes: t.Optional(t.Union([t.String(), t.Null()])),
});

const SYSTEM_PERSON_SCOPE = "system_id IN (SELECT id FROM `system` WHERE project_id = ?)";

const SYSTEM_COLS: Record<string, string> = {
  name: "name", role: "role", vendor: "vendor", product: "product", version: "version",
  hosting: "hosting", authMethod: "auth_method", baseUrl: "base_url", hostname: "hostname", ipAddress: "ip_address", apiDocUrl: "api_doc_url",
  rateLimitNotes: "rate_limit_notes", sandboxAvailable: "sandbox_available", sorFor: "sor_for", notes: "notes",
};

const SYSTEM_NET = { hostKeys: ["hostname"], ipKeys: ["ipAddress"] };

const systemIdParams = numericParams("systemId");
const systemPersonParams = numericParams("systemId", "linkId");

// Resolve a system_person link for a write: the caller must be able to write
// the link's project, and the link must belong to the system in the URL.
async function authorizeSystemPerson(actor: Parameters<typeof authorizeRow>[0], systemId: number, linkId: number): Promise<number> {
  const projectId = await authorizeRow(actor, "system_person", linkId, "write");
  const [rows] = await rawPool.query<RowDataPacket[]>(
    "SELECT system_id FROM system_person WHERE id = ?", [linkId],
  );
  if (!rows[0] || Number(rows[0].system_id) !== systemId) {
    throw new NotFoundError(`system_person #${linkId} not found on system #${systemId}`);
  }
  return projectId;
}

export const systemRoutes = new Elysia({ name: "systems" })
  .use(authPlugin())
  .get("/projects/:projectId/systems", async ({ params, query, actor }) => {
    await requireProjectRead(actor, params.projectId);
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT * FROM \`system\` WHERE project_id = ? ORDER BY created_at_UTC DESC, id DESC${pageClause(parsePagination(query))}`,
      [params.projectId],
    );
    return rows;
  }, { params: projectIdParams, query: paginationQuery, detail: { tags: ["systems"], summary: "List systems in project" } })
  .get("/systems/:systemId", async ({ params, actor }) => {
    await authorizeRow(actor, "system", params.systemId, "read");
    const r = await loadRow(rawPool, "system", params.systemId);
    if (!r) throw new NotFoundError(`system #${params.systemId} not found`);
    return r;
  }, { params: systemIdParams, detail: { tags: ["systems"], summary: "Get system" } })
  .post("/projects/:projectId/systems", async ({ params, body, actor, requestId }) => {
    const projectId = params.projectId;
    await requireProjectWrite(actor, projectId);
    const b = body as SystemBody;
    assertNetFields(b, SYSTEM_NET);
    return withAudit({
      actor, entityType: "system", action: "create", table: "system", projectId, requestId,
      run: async (conn) => {
        await assertProjectWritable(conn, projectId);
        const stableId = await issueProjectScopedStableId(conn, projectId, "system");
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO \`system\` (project_id, stable_id, name, role, vendor, product, version, hosting, auth_method, base_url, hostname, ip_address, api_doc_url, rate_limit_notes, sandbox_available, sor_for, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [
            projectId, stableId, b.name, b.role ?? "both", b.vendor ?? null, b.product ?? null, b.version ?? null,
            b.hosting ?? null, b.authMethod ?? null, b.baseUrl ?? null, b.hostname ?? null, b.ipAddress ?? null, b.apiDocUrl ?? null,
            b.rateLimitNotes ?? null, !!b.sandboxAvailable, b.sorFor ?? null, b.notes ?? null,
          ],
        );
        return (await loadRow(conn, "system", res.insertId)) as RowDataPacket;
      },
    });
  }, { params: projectIdParams, body: systemBody, detail: { tags: ["systems"], summary: "Create system (auto-issues SYS-A/B/C…)" } })
  .patch("/systems/:systemId", async ({ params, body, actor, requestId }) => {
    const id = params.systemId;
    const projectId = await authorizeRow(actor, "system", id, "write");
    assertNetFields(body as Record<string, unknown>, SYSTEM_NET);
    const set = pickCols(body as Record<string, unknown>, SYSTEM_COLS);
    if (set.sandbox_available === null) set.sandbox_available = false;
    return updateRow({ actor, requestId, table: "system", entityType: "system", id, projectId, set });
  }, { params: systemIdParams, body: patchSchema(systemBody), detail: { tags: ["systems"], summary: "Update system" } })
  .post("/systems/:systemId/archive", async ({ params, actor, requestId }) => {
    const id = params.systemId;
    const projectId = await authorizeRow(actor, "system", id, "write");
    return setArchived({ actor, requestId, table: "system", entityType: "system", id, projectId, archive: true });
  }, { params: systemIdParams, detail: { tags: ["systems"], summary: "Archive system" } })
  .post("/systems/:systemId/restore", async ({ params, actor, requestId }) => {
    const id = params.systemId;
    const projectId = await authorizeRow(actor, "system", id, "write");
    return setArchived({ actor, requestId, table: "system", entityType: "system", id, projectId, archive: false });
  }, { params: systemIdParams, detail: { tags: ["systems"], summary: "Restore system" } })
  .get("/systems/:systemId/people", async ({ params, query, actor }) => {
    await authorizeRow(actor, "system", params.systemId, "read");
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT sp.*, p.full_name, p.email, p.phone FROM system_person sp JOIN person p ON p.id = sp.person_id
        WHERE sp.system_id = ? AND sp.archived_at_UTC IS NULL ORDER BY sp.created_at_UTC DESC, sp.id DESC${pageClause(parsePagination(query))}`,
      [params.systemId],
    );
    return rows;
  }, { params: systemIdParams, query: paginationQuery, detail: { tags: ["systems"], summary: "List people attached to a system" } })
  .post("/systems/:systemId/people", async ({ params, body, actor, requestId }) => {
    const systemId = params.systemId;
    const projectId = await authorizeRow(actor, "system", systemId, "write");
    const b = body as Static<typeof systemPersonBody>;
    return withAudit({
      actor, entityType: "system_person", action: "create", table: "system_person", projectId, requestId,
      run: async (conn) => {
        await assertParentWritable(conn, "system", systemId);
        await assertSameProject(conn, "person", b.personId, projectId, { field: "personId" });
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO system_person (system_id, person_id, responsibility, notes, created_at_UTC, updated_at_UTC)
           VALUES (?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          [systemId, b.personId, b.responsibility, b.notes ?? null],
        );
        return (await loadRow(conn, "system_person", res.insertId)) as RowDataPacket;
      },
    });
  }, { params: systemIdParams, body: systemPersonBody, detail: { tags: ["systems"], summary: "Attach a person to a system with a role (manager, sme, backup_sme)" } })
  .patch("/systems/:systemId/people/:linkId", async ({ params, body, actor, requestId }) => {
    const projectId = await authorizeSystemPerson(actor, params.systemId, params.linkId);
    const set = pickCols(body as Record<string, unknown>, { responsibility: "responsibility", notes: "notes" });
    if (set.responsibility === null) delete set.responsibility;
    return updateRow({
      actor, requestId, table: "system_person", entityType: "system_person", id: params.linkId, projectId, set,
      scopeSql: SYSTEM_PERSON_SCOPE,
      beforeWrite: async (conn) => { await assertParentWritable(conn, "system", params.systemId); },
    });
  }, { params: systemPersonParams, body: systemPersonPatch, detail: { tags: ["systems"], summary: "Change a person's role on a system" } })
  .post("/systems/:systemId/people/:linkId/archive", async ({ params, actor, requestId }) => {
    const projectId = await authorizeSystemPerson(actor, params.systemId, params.linkId);
    return setArchived({
      actor, requestId, table: "system_person", entityType: "system_person", id: params.linkId, projectId,
      archive: true, scopeSql: SYSTEM_PERSON_SCOPE,
    });
  }, { params: systemPersonParams, detail: { tags: ["systems"], summary: "Remove (archive) a person from a system" } });
