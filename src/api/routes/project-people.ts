// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// /projects/:projectId/people — the people a project uses: its own
// project-scoped rows plus central people (global / client contacts) that
// have an active membership. Own rows are created and edited here; central
// rows are read-only here (409 central_person) and edited in the directory
// (/people, /clients/:clientId/people). Membership, search and promotion live
// in people-directory.ts.
import { Elysia, t } from "elysia";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { rawPool } from "../../db/client.ts";
import type { Actor } from "../../repo/context.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { assertProjectWritable } from "../../repo/scope.ts";
import { PEOPLE_COLS, centralPersonError, loadPersonOnProject, projectPeopleListSql } from "../../repo/people.ts";
import { ConflictError, NotFoundError, ValidationError } from "../../shared/errors.ts";
import { authPlugin, requireProjectRead, requireProjectWrite } from "../auth.ts";
import { patchSchema, pickCols, safeCol } from "../crud.ts";
import { numericParams, pageClause, paginationQuery, parsePagination } from "../pagination.ts";

export const peopleBody = t.Object({
  fullName: t.String({ minLength: 1, maxLength: 255 }),
  email: t.Optional(t.String({ maxLength: 255 })),
  phone: t.Optional(t.String({ maxLength: 64 })),
  channel: t.Optional(t.String({ maxLength: 255 })),
  org: t.Optional(t.String({ maxLength: 255 })),
  department: t.Optional(t.String({ maxLength: 255 })),
  notes: t.Optional(t.String()),
});
export const peoplePatchBody = patchSchema(peopleBody);

type Ctx = { params: Record<string, number>; body: Record<string, unknown>; actor: Actor; requestId: string | null };

const tags = ["people"];
const listParams = numericParams("projectId");
const itemParams = numericParams("projectId", "id");
const ENTITY = "person";

// Loads a person for a write through the project route: 404 when it isn't
// on the project, 409 central_person when it is a central contact.
async function ownForWrite(conn: Parameters<typeof loadPersonOnProject>[0], projectId: number, id: number): Promise<RowDataPacket> {
  const cur = await loadPersonOnProject(conn, projectId, id);
  if (!cur) throw new NotFoundError(`person #${id} not found`);
  if (cur.scope_type !== "project") throw centralPersonError(id, String(cur.scope_type));
  return cur;
}

const setArchived = (archive: boolean) => async (ctx: unknown) => {
  const { params, actor, requestId } = ctx as Ctx;
  const projectId = params.projectId!;
  const id = params.id!;
  await requireProjectWrite(actor, projectId);
  return withAudit({
    actor, entityType: ENTITY, entityId: id, action: archive ? "archive" : "restore", table: "person", projectId, requestId,
    run: async (conn) => {
      const cur = await ownForWrite(conn, projectId, id);
      if (archive && cur.archived_at_UTC != null) throw new ConflictError(`person #${id} is already archived`);
      if (!archive && cur.archived_at_UTC == null) throw new ConflictError(`person #${id} is not archived`);
      await assertProjectWritable(conn, projectId);
      await conn.query<ResultSetHeader>(
        `UPDATE person SET archived_at_UTC = ${archive ? "UTC_TIMESTAMP(6)" : "NULL"}, updated_at_UTC = UTC_TIMESTAMP(6)
          WHERE id = ? AND scope_type = 'project' AND project_id = ?`,
        [id, projectId],
      );
      return (await loadPersonOnProject(conn, projectId, id))!;
    },
  });
};

export const projectPeopleRoutes = new Elysia({ name: "project-people" })
  .use(authPlugin())
  .get("/projects/:projectId/people", async (ctx) => {
    const { params, actor } = ctx as unknown as Ctx;
    const query = (ctx as unknown as { query: { limit?: string; offset?: string } }).query;
    await requireProjectRead(actor, params.projectId!);
    const s = projectPeopleListSql(params.projectId!);
    const [rows] = await rawPool.query<RowDataPacket[]>(`${s.sql}${pageClause(parsePagination(query))}`, s.params);
    return rows;
  }, {
    params: listParams, query: paginationQuery,
    detail: { tags, summary: "List the project's people: own rows (archived included) and active central members" },
  })
  .get("/projects/:projectId/people/:id", async (ctx) => {
    const { params, actor } = ctx as unknown as Ctx;
    await requireProjectRead(actor, params.projectId!);
    const r = await loadPersonOnProject(rawPool, params.projectId!, params.id!);
    if (!r) throw new NotFoundError(`person #${params.id} not found`);
    return r;
  }, { params: itemParams, detail: { tags, summary: "Get one person (own row, or a central person that is or was a member)" } })
  .post("/projects/:projectId/people", async (ctx) => {
    const { params, body, actor, requestId } = ctx as unknown as Ctx;
    const projectId = params.projectId!;
    await requireProjectWrite(actor, projectId);
    return withAudit({
      actor, entityType: ENTITY, action: "create", table: "person", projectId, requestId,
      run: async (conn) => {
        await assertProjectWritable(conn, projectId);
        const row: Record<string, unknown> = { ...pickCols(body, PEOPLE_COLS), scope_type: "project", project_id: projectId };
        const cols = Object.keys(row);
        const [res] = await conn.query<ResultSetHeader>(
          `INSERT INTO person (${cols.map(safeCol).join(",")}, created_at_UTC, updated_at_UTC)
           VALUES (${cols.map(() => "?").join(",")}, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
          cols.map((c) => row[c]),
        );
        return (await loadPersonOnProject(conn, projectId, res.insertId))!;
      },
    });
  }, { params: listParams, body: peopleBody, detail: { tags, summary: "Create a project-scoped person" } })
  .patch("/projects/:projectId/people/:id", async (ctx) => {
    const { params, body, actor, requestId } = ctx as unknown as Ctx;
    const projectId = params.projectId!;
    const id = params.id!;
    await requireProjectWrite(actor, projectId);
    const set = pickCols(body, PEOPLE_COLS);
    if (set.full_name === null) throw new ValidationError("fullName must not be null", { field: "fullName" });
    return withAudit({
      actor, entityType: ENTITY, entityId: id, action: "update", table: "person", projectId, requestId,
      run: async (conn) => {
        await ownForWrite(conn, projectId, id);
        await assertProjectWritable(conn, projectId);
        const cols = Object.keys(set);
        if (cols.length > 0) {
          await conn.query<ResultSetHeader>(
            `UPDATE person SET ${cols.map((c) => `${safeCol(c)} = ?`).join(",")}, updated_at_UTC = UTC_TIMESTAMP(6)
              WHERE id = ? AND scope_type = 'project' AND project_id = ?`,
            [...cols.map((c) => set[c]), id, projectId],
          );
        }
        return (await loadPersonOnProject(conn, projectId, id))!;
      },
    });
  }, { params: itemParams, body: peoplePatchBody, detail: { tags, summary: "Update a project-scoped person (central -> 409 central_person)" } })
  .post("/projects/:projectId/people/:id/archive", setArchived(true), {
    params: itemParams, detail: { tags, summary: "Archive a project-scoped person (central -> 409 central_person)" },
  })
  .post("/projects/:projectId/people/:id/restore", setArchived(false), {
    params: itemParams, detail: { tags, summary: "Restore a project-scoped person (central -> 409 central_person)" },
  });
