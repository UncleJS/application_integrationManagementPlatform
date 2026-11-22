// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Person role options: extra allowed values for project_person.role, defined
// on a client (inherited by its projects) or on a single project. Built-in
// roles live in code and can't be hidden; options can only be added,
// relabelled, reordered, archived and restored (the code is immutable).
//   client scope  -> read: anyone who can see the client; write: client_admin
//   project scope -> read: project viewer; write: integration_manager, and
//                    the project must be writable (not archived or locked)
import { Elysia, t } from "elysia";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { rawPool } from "../../db/client.ts";
import type { Actor } from "../../repo/context.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { assertProjectWritable } from "../../repo/scope.ts";
import {
  PERSON_ROLE_CODE_RE, activeClientOptions, effectivePersonRoles, isBuiltinPersonRole,
} from "../../repo/personRoles.ts";
import { ConflictError, NotFoundError, ValidationError } from "../../shared/errors.ts";
import { authPlugin, requireClientAdmin, requireClientRead, requireProjectManage, requireProjectRead } from "../auth.ts";
import { numericParams, pageClause, paginationQuery, parsePagination } from "../pagination.ts";

type Q = Pick<PoolConnection, "query">;
type ScopeType = "client" | "project";

const ENTITY = "person_role_option";
const COLS = `id, scope_type, client_id, project_id, code, label, sort_order,
              created_at_UTC, updated_at_UTC, archived_at_UTC`;

interface ScopeDef {
  type: ScopeType;
  col: "client_id" | "project_id";
  read: (actor: Actor, id: number) => Promise<unknown>;
  write: (actor: Actor, id: number) => Promise<unknown>;
  assertWritable: (conn: Q, id: number) => Promise<void>;
  // Active codes this scope inherits (besides the built-ins).
  inheritedCode: (conn: Q, id: number, code: string) => Promise<boolean>;
}

const CLIENT: ScopeDef = {
  type: "client",
  col: "client_id",
  read: requireClientRead,
  write: requireClientAdmin,
  assertWritable: async (conn, clientId) => {
    const [rows] = await conn.query<RowDataPacket[]>("SELECT archived_at_UTC FROM client WHERE id = ?", [clientId]);
    if (!rows[0]) throw new NotFoundError(`client #${clientId} not found`);
    if (rows[0].archived_at_UTC != null) throw new ConflictError("client is archived");
  },
  inheritedCode: async () => false,
};

const PROJECT: ScopeDef = {
  type: "project",
  col: "project_id",
  read: requireProjectRead,
  write: requireProjectManage,
  assertWritable: (conn, projectId) => assertProjectWritable(conn, projectId),
  inheritedCode: async (conn, projectId, code) =>
    (await activeClientOptions(conn, projectId)).some((r) => String(r.code) === code),
};

async function loadOption(conn: Q, s: ScopeDef, parentId: number, id: number): Promise<RowDataPacket | undefined> {
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT ${COLS} FROM person_role_option WHERE id = ? AND scope_type = ? AND ${s.col} = ?`,
    [id, s.type, parentId],
  );
  return rows[0];
}

function cleanLabel(v: string): string {
  const label = v.trim();
  if (label.length === 0) throw new ValidationError("label must not be empty", { field: "label" });
  return label;
}

const projectOf = (s: ScopeDef, parentId: number) => (s.type === "project" ? parentId : null);

function scopeRoutes(s: ScopeDef) {
  const parent = s.type === "client" ? "clientId" : "projectId";
  const base = `/${s.type === "client" ? "clients" : "projects"}/:${parent}/person-role-options`;
  const listParams = numericParams(parent);
  const itemParams = numericParams(parent, "optionId");
  const tags = ["people"];
  const who = s.type === "client" ? "admin / client_admin" : "integration_manager or higher";

  const setArchived = (archive: boolean) => async (ctx: unknown) => {
    const { params, actor, requestId } = ctx as { params: Record<string, number>; actor: Actor; requestId: string | null };
    const parentId = params[parent]!;
    const id = params.optionId!;
    await s.write(actor, parentId);
    return withAudit({
      actor, entityType: ENTITY, entityId: id, action: archive ? "archive" : "restore", table: "person_role_option",
      projectId: projectOf(s, parentId), requestId,
      run: async (conn) => {
        const cur = await loadOption(conn, s, parentId, id);
        if (!cur) throw new NotFoundError(`${ENTITY} #${id} not found`);
        if (archive && cur.archived_at_UTC != null) throw new ConflictError(`${ENTITY} #${id} is already archived`);
        if (!archive && cur.archived_at_UTC == null) throw new ConflictError(`${ENTITY} #${id} is not archived`);
        await s.assertWritable(conn, parentId);
        if (!archive) {
          const code = String(cur.code);
          // Restoring next to an active option with the same code in this
          // scope trips the active-unique key (-> 409); an inherited layer
          // that gained the code meanwhile is checked here.
          if (isBuiltinPersonRole(code) || (await s.inheritedCode(conn, parentId, code))) {
            throw new ConflictError("role_code_inherited", { field: "code", code });
          }
        }
        await conn.query<ResultSetHeader>(
          `UPDATE person_role_option SET archived_at_UTC = ${archive ? "UTC_TIMESTAMP(6)" : "NULL"},
                  updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`,
          [id],
        );
        return (await loadOption(conn, s, parentId, id))!;
      },
    });
  };

  return new Elysia({ name: `person-role-options:${s.type}` })
    .use(authPlugin())
    .get(base, async (ctx) => {
      const { params, query, actor } = ctx as unknown as {
        params: Record<string, number>; query: { limit?: string; offset?: string }; actor: Actor;
      };
      const parentId = params[parent]!;
      await s.read(actor, parentId);
      const [rows] = await rawPool.query<RowDataPacket[]>(
        `SELECT ${COLS} FROM person_role_option WHERE scope_type = ? AND ${s.col} = ?
          ORDER BY archived_at_UTC IS NOT NULL, sort_order, label, id${pageClause(parsePagination(query))}`,
        [s.type, parentId],
      );
      return rows;
    }, {
      params: listParams, query: paginationQuery,
      detail: { tags, summary: `List person role options of a ${s.type} (archived included)` },
    })
    .post(base, async (ctx) => {
      const { params, body, actor, requestId } = ctx as unknown as {
        params: Record<string, number>; body: { code: string; label: string; sortOrder?: number };
        actor: Actor; requestId: string | null;
      };
      const parentId = params[parent]!;
      await s.write(actor, parentId);
      const code = body.code;
      if (!PERSON_ROLE_CODE_RE.test(code)) {
        throw new ValidationError("invalid_role_code", { field: "code", pattern: PERSON_ROLE_CODE_RE.source });
      }
      const label = cleanLabel(body.label);
      return withAudit({
        actor, entityType: ENTITY, action: "create", table: "person_role_option", projectId: projectOf(s, parentId), requestId,
        run: async (conn) => {
          await s.assertWritable(conn, parentId);
          if (isBuiltinPersonRole(code)) {
            throw new ValidationError("role_code_inherited", { field: "code", code, source: "builtin" });
          }
          if (await s.inheritedCode(conn, parentId, code)) {
            throw new ValidationError("role_code_inherited", { field: "code", code, source: "client" });
          }
          const [res] = await conn.query<ResultSetHeader>(
            `INSERT INTO person_role_option (scope_type, ${s.col}, code, label, sort_order, created_at_UTC, updated_at_UTC)
             VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
            [s.type, parentId, code, label, body.sortOrder ?? 0],
          );
          return (await loadOption(conn, s, parentId, res.insertId))!;
        },
      });
    }, {
      params: listParams,
      body: t.Object({
        code: t.String({ minLength: 1, maxLength: 64 }),
        label: t.String({ minLength: 1, maxLength: 128 }),
        sortOrder: t.Optional(t.Integer()),
      }),
      detail: { tags, summary: `Add a person role option to a ${s.type} (${who})` },
    })
    .patch(`${base}/:optionId`, async (ctx) => {
      const { params, body, actor, requestId } = ctx as unknown as {
        params: Record<string, number>; body: { label?: string; sortOrder?: number };
        actor: Actor; requestId: string | null;
      };
      const parentId = params[parent]!;
      const id = params.optionId!;
      await s.write(actor, parentId);
      const set: string[] = [];
      const args: unknown[] = [];
      if (body.label !== undefined) { set.push("label = ?"); args.push(cleanLabel(body.label)); }
      if (body.sortOrder !== undefined) { set.push("sort_order = ?"); args.push(body.sortOrder); }
      return withAudit({
        actor, entityType: ENTITY, entityId: id, action: "update", table: "person_role_option",
        projectId: projectOf(s, parentId), requestId,
        run: async (conn) => {
          if (!(await loadOption(conn, s, parentId, id))) throw new NotFoundError(`${ENTITY} #${id} not found`);
          await s.assertWritable(conn, parentId);
          if (set.length > 0) {
            await conn.query<ResultSetHeader>(
              `UPDATE person_role_option SET ${set.join(", ")}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`,
              [...args, id],
            );
          }
          return (await loadOption(conn, s, parentId, id))!;
        },
      });
    }, {
      params: itemParams,
      body: t.Object({
        label: t.Optional(t.String({ minLength: 1, maxLength: 128 })),
        sortOrder: t.Optional(t.Integer()),
      }),
      detail: { tags, summary: `Relabel / reorder a ${s.type} person role option (code is immutable)` },
    })
    .post(`${base}/:optionId/archive`, setArchived(true), {
      params: itemParams, detail: { tags, summary: `Archive a ${s.type} person role option` },
    })
    .post(`${base}/:optionId/restore`, setArchived(false), {
      params: itemParams, detail: { tags, summary: `Restore a ${s.type} person role option` },
    });
}

export const personRoleOptionRoutes = new Elysia({ name: "person-role-options" })
  .use(authPlugin())
  // Registered before the project-scope :optionId routes; GET has no
  // /:optionId route, so "effective" never collides with an id.
  .get("/projects/:projectId/person-role-options/effective", async ({ params, actor }) => {
    await requireProjectRead(actor, params.projectId);
    return effectivePersonRoles(rawPool, params.projectId);
  }, {
    params: numericParams("projectId"),
    detail: { tags: ["people"], summary: "Allowed project_person roles: built-ins, then client options, then project options" },
  })
  .use(scopeRoutes(CLIENT))
  .use(scopeRoutes(PROJECT));
