// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { Elysia, type TSchema, t } from "elysia";
import { db, type Queryable, type Row } from "../db/client.ts";
import { ConflictError, NotFoundError, ValidationError } from "../shared/errors.ts";
import { withAudit } from "../repo/withAudit.ts";
import { type ScopedTable, assertParentWritable, assertProjectWritable, assertSameProject } from "../repo/scope.ts";
import type { Actor } from "../repo/context.ts";
import { requireProjectRead, requireProjectWrite } from "./auth.ts";
import { paginationQuery, parsePagination, pageClause } from "./pagination.ts";

type TObject = ReturnType<typeof t.Object>;

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
export function safeTable(name: string): string {
  if (!IDENT.test(name)) throw new Error(`unsafe table name: ${name}`);
  return `"${name}"`;
}
export function safeCol(name: string): string {
  if (!IDENT.test(name)) throw new Error(`unsafe column name: ${name}`);
  return `"${name}"`;
}

export type ColumnMap = Record<string, string>;
//  body-key -> db-column-name. Keys present in `cols` are passed through to the
//  INSERT/UPDATE; other body keys are ignored.

export interface AuthedCtx<P = Record<string, unknown>, B = Record<string, unknown>, Q = Record<string, string | undefined>> {
  actor: Actor;
  requestId: string | null;
  params: P;
  body: B;
  query: Q;
}

export interface CrudOptions {
  basePath: string;                    // e.g. "/projects/:projectId/people"
  parentParam: string;                 // e.g. "projectId"
  parentColumn: string;                // e.g. "project_id"
  table: string;
  entityType: string;                  // for audit_entry.entity_type
  bodySchema: TObject;
  cols: ColumnMap;                     // body keys → DB columns (client-settable)
  // body key → table it must reference inside the same project
  fkChecks?: Record<string, ScopedTable | "member">;
  // Extra semantic validation (throw ValidationError → 422). `partial` on PATCH.
  // Runs before the write transaction; `ctx` gives read access to the DB and
  // the parent id for checks against other rows. May be async.
  validate?: (
    body: Record<string, unknown>, partial: boolean, ctx: { conn: Pick<Queryable, "query">; parentId: number },
  ) => void | Promise<void>;
  defaults?: (parentId: number) => Record<string, unknown>;
  beforeCreate?: (params: {
    actor: Actor; conn: Queryable; parentId: number; body: Record<string, unknown>;
  }) => Promise<Record<string, unknown>>;
  // Extra row-level authorisation, run inside the write transaction (after the
  // row is locked) for create / update / archive / restore. `before` is the
  // current row (null on create); `body` the request body (null on archive /
  // restore). Throw ForbiddenError (403) to refuse.
  authorize?: (args: {
    actor: Actor; conn: Queryable; parentId: number; action: "create" | "update" | "archive" | "restore";
    before: Row | null; body: Record<string, unknown> | null;
  }) => Promise<void>;
  readSelect?: string;                 // raw SQL columns expression
  listFilter?: (parentId: number) => { sql: string; params: unknown[] };
  tags?: string[];
}

// PATCH body: every property optional; optional (nullable) properties also
// accept null to clear the column. Required-on-create properties stay
// non-nullable because their columns are NOT NULL.
export function patchSchema(obj: TObject): TObject {
  const required = new Set<string>((obj.required as string[] | undefined) ?? []);
  const props: Record<string, TSchema> = {};
  for (const [k, v] of Object.entries(obj.properties as Record<string, TSchema>)) {
    props[k] = required.has(k) ? t.Optional(v) : t.Optional(t.Union([v, t.Null()]));
  }
  return t.Object(props);
}

export function serializeForDb(v: unknown): unknown {
  if (v == null) return null;
  if (v instanceof Date) return v;
  if (typeof v === "object") return JSON.stringify(v);
  return v;
}

export function pickCols(body: Record<string, unknown>, cols: ColumnMap): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [bodyKey, col] of Object.entries(cols)) {
    if (Object.prototype.hasOwnProperty.call(body, bodyKey)) out[col] = serializeForDb(body[bodyKey]);
  }
  return out;
}

export function crudRoutes(o: CrudOptions) {
  const TABLE = safeTable(o.table);
  const SELECT = o.readSelect ?? "*";
  const PARENT = safeCol(o.parentColumn);
  const path = o.basePath;
  const tags = o.tags ?? [o.entityType];
  const listParams = t.Object({ [o.parentParam]: t.Numeric() });
  const itemParams = t.Object({ [o.parentParam]: t.Numeric(), id: t.Numeric() });

  const parentOf = (params: Record<string, unknown>): number => Number(params[o.parentParam]);

  async function loadScoped(conn: Pick<Queryable, "query">, id: number, parentId: number): Promise<Row | undefined> {
    const rows = await conn.query(
      `SELECT ${SELECT} FROM ${TABLE} WHERE id = ? AND ${PARENT} = ?`,
      [id, parentId],
    );
    return rows[0];
  }

  async function checkFks(conn: Queryable, body: Record<string, unknown>, parentId: number): Promise<void> {
    for (const [key, table] of Object.entries(o.fkChecks ?? {})) {
      const v = body[key];
      if (v != null) await assertSameProject(conn, table, Number(v), parentId, { field: key });
    }
  }

  // The full row (SELECT *, so every mapped column is present) mapped back to
  // body keys, for re-validating a row that is being restored.
  async function rowAsBody(conn: Queryable, id: number, parentId: number): Promise<Record<string, unknown>> {
    const rows = await conn.query(`SELECT * FROM ${TABLE} WHERE id = ? AND ${PARENT} = ?`, [id, parentId]);
    const out: Record<string, unknown> = {};
    const r = rows[0];
    if (!r) return out;
    for (const [bodyKey, col] of Object.entries(o.cols)) {
      if (Object.prototype.hasOwnProperty.call(r, col)) out[bodyKey] = r[col];
    }
    return out;
  }

  return new Elysia({ name: `crud:${o.entityType}:${path}` })
    .get(
      path,
      async (ctx) => {
        const { actor, params, query } = ctx as unknown as AuthedCtx<Record<string, number>, never, { limit?: string; offset?: string }>;
        const parentId = parentOf(params);
        await requireProjectRead(actor, parentId);
        let sql = `SELECT ${SELECT} FROM ${TABLE} WHERE ${PARENT} = ?`;
        const bind: unknown[] = [parentId];
        if (o.listFilter) {
          const f = o.listFilter(parentId);
          sql += ` AND (${f.sql})`;
          bind.push(...f.params);
        }
        sql += ` ORDER BY created_at_UTC DESC, id DESC${pageClause(parsePagination(query))}`;
        return await db.query(sql, bind);
      },
      { params: listParams, query: paginationQuery, detail: { tags, summary: `List ${o.entityType}` } },
    )
    .get(
      `${path}/:id`,
      async (ctx) => {
        const { actor, params } = ctx as unknown as AuthedCtx<Record<string, number>>;
        const parentId = parentOf(params);
        await requireProjectRead(actor, parentId);
        const r = await loadScoped(db, params.id!, parentId);
        if (!r) throw new NotFoundError(`${o.entityType} #${params.id} not found`);
        return r;
      },
      { params: itemParams, detail: { tags, summary: `Get one ${o.entityType}` } },
    )
    .post(
      path,
      async (ctx) => {
        const { actor, params, body, requestId } = ctx as unknown as AuthedCtx<Record<string, number>>;
        const parentId = parentOf(params);
        await requireProjectWrite(actor, parentId);
        await o.validate?.(body, false, { conn: db, parentId });
        return withAudit({
          actor, entityType: o.entityType, action: "create", table: o.table, projectId: parentId, requestId,
          run: async (conn) => {
            await assertProjectWritable(conn, parentId);
            await o.authorize?.({ actor, conn, parentId, action: "create", before: null, body });
            await checkFks(conn, body, parentId);
            const row = pickCols(body, o.cols);
            row[o.parentColumn] = parentId;
            if (o.defaults) Object.assign(row, o.defaults(parentId));
            if (o.beforeCreate) Object.assign(row, await o.beforeCreate({ actor, conn, parentId, body }));
            const cols = Object.keys(row);
            if (cols.length === 0) throw new ValidationError("nothing to insert");
            const placeholders = cols.map(() => "?").join(",");
            const colList = cols.map(safeCol).join(",");
            const newId = await conn.insertReturningId(
              `INSERT INTO ${TABLE} (${colList}, created_at_UTC, updated_at_UTC)
               VALUES (${placeholders}, now(), now())`,
              cols.map((c) => row[c]),
            );
            return (await loadScoped(conn, newId, parentId)) as Row;
          },
        });
      },
      { params: listParams, body: o.bodySchema, detail: { tags, summary: `Create ${o.entityType}` } },
    )
    .patch(
      `${path}/:id`,
      async (ctx) => {
        const { actor, params, body, requestId } = ctx as unknown as AuthedCtx<Record<string, number>>;
        const parentId = parentOf(params);
        const id = params.id!;
        await requireProjectWrite(actor, parentId);
        await o.validate?.(body, true, { conn: db, parentId });
        return withAudit({
          actor, entityType: o.entityType, entityId: id, action: "update", table: o.table, projectId: parentId, requestId,
          run: async (conn) => {
            const cur = await loadScoped(conn, id, parentId);
            if (!cur) throw new NotFoundError(`${o.entityType} #${id} not found`);
            if (cur.archived_at_UTC != null) {
              throw new ConflictError(`${o.entityType} #${id} is archived; restore it first`);
            }
            await assertProjectWritable(conn, parentId);
            await o.authorize?.({ actor, conn, parentId, action: "update", before: cur, body });
            await checkFks(conn, body, parentId);
            const set = pickCols(body, o.cols);
            const cols = Object.keys(set);
            if (cols.length > 0) {
              const assigns = cols.map((c) => `${safeCol(c)} = ?`).join(",");
              await conn.exec(
                `UPDATE ${TABLE} SET ${assigns}, updated_at_UTC = now() WHERE id = ? AND ${PARENT} = ?`,
                [...cols.map((c) => set[c]), id, parentId],
              );
            }
            return (await loadScoped(conn, id, parentId)) as Row;
          },
        });
      },
      { params: itemParams, body: patchSchema(o.bodySchema), detail: { tags, summary: `Update ${o.entityType}` } },
    )
    .post(
      `${path}/:id/archive`,
      async (ctx) => {
        const { actor, params, requestId } = ctx as unknown as AuthedCtx<Record<string, number>>;
        const parentId = parentOf(params);
        const id = params.id!;
        await requireProjectWrite(actor, parentId);
        return withAudit({
          actor, entityType: o.entityType, entityId: id, action: "archive", table: o.table, projectId: parentId, requestId,
          run: async (conn) => {
            const cur = await loadScoped(conn, id, parentId);
            if (!cur) throw new NotFoundError(`${o.entityType} #${id} not found`);
            if (cur.archived_at_UTC != null) throw new ConflictError(`${o.entityType} #${id} is already archived`);
            await assertProjectWritable(conn, parentId);
            await o.authorize?.({ actor, conn, parentId, action: "archive", before: cur, body: null });
            await conn.exec(
              `UPDATE ${TABLE} SET archived_at_UTC = now(), updated_at_UTC = now()
                WHERE id = ? AND ${PARENT} = ? AND archived_at_UTC IS NULL`,
              [id, parentId],
            );
            return (await loadScoped(conn, id, parentId)) as Row;
          },
        });
      },
      { params: itemParams, detail: { tags, summary: `Archive ${o.entityType}` } },
    )
    .post(
      `${path}/:id/restore`,
      async (ctx) => {
        const { actor, params, requestId } = ctx as unknown as AuthedCtx<Record<string, number>>;
        const parentId = parentOf(params);
        const id = params.id!;
        await requireProjectWrite(actor, parentId);
        return withAudit({
          actor, entityType: o.entityType, entityId: id, action: "restore", table: o.table, projectId: parentId, requestId,
          run: async (conn) => {
            const cur = await loadScoped(conn, id, parentId);
            if (!cur) throw new NotFoundError(`${o.entityType} #${id} not found`);
            if (cur.archived_at_UTC == null) throw new ConflictError(`${o.entityType} #${id} is not archived`);
            await assertProjectWritable(conn, parentId);
            await o.authorize?.({ actor, conn, parentId, action: "restore", before: cur, body: null });
            // A restored row must pass the same checks as a new one: no
            // references to archived (or foreign) rows, valid values.
            const asBody = await rowAsBody(conn, id, parentId);
            await o.validate?.(asBody, false, { conn, parentId });
            await checkFks(conn, asBody, parentId);
            await conn.exec(
              `UPDATE ${TABLE} SET archived_at_UTC = NULL, updated_at_UTC = now()
                WHERE id = ? AND ${PARENT} = ? AND archived_at_UTC IS NOT NULL`,
              [id, parentId],
            );
            return (await loadScoped(conn, id, parentId)) as Row;
          },
        });
      },
      { params: itemParams, detail: { tags, summary: `Restore ${o.entityType}` } },
    );
}

// ─────────────── Shared helpers for hand-written by-id routes ───────────────
// Callers authorize first (authorizeRow) and pass the owning projectId; every
// statement is still scoped by project so an id from another project can never
// be touched even if a caller forgets.

type Q = Pick<Queryable, "query">;

export async function loadRow(conn: Q, table: string, id: number): Promise<Row | undefined> {
  const rows = await conn.query(`SELECT * FROM ${safeTable(table)} WHERE id = ?`, [id]);
  return rows[0];
}

export interface RowWriteArgs {
  actor: Actor;
  requestId: string | null;
  table: ScopedTable;
  entityType: string;
  id: number;
  projectId: number;
  // Owning-project check for tables without a project_id column.
  scopeSql?: string;          // e.g. 'system_id IN (SELECT id FROM "system" WHERE project_id = ?)'
}

function scopeWhere(a: RowWriteArgs): string {
  return a.scopeSql ?? "project_id = ?";
}

// Update a row with an already-mapped column set (from pickCols). Empty set =
// no-op that still returns the row. 404 when the row isn't in the project.
export async function updateRow(
  a: RowWriteArgs & { set: Record<string, unknown>; beforeWrite?: (conn: Queryable, current: Row) => Promise<void> },
): Promise<Row> {
  return withAudit({
    actor: a.actor, entityType: a.entityType, entityId: a.id, action: "update", table: a.table,
    projectId: a.projectId, requestId: a.requestId,
    run: async (conn) => {
      const cur = await conn.query(
        `SELECT * FROM ${safeTable(a.table)} WHERE id = ? AND ${scopeWhere(a)}`,
        [a.id, a.projectId],
      );
      if (!cur[0]) throw new NotFoundError(`${a.entityType} #${a.id} not found`);
      if (cur[0].archived_at_UTC != null) {
        throw new ConflictError(`${a.entityType} #${a.id} is archived; restore it first`);
      }
      await assertProjectWritable(conn, a.projectId);
      if (a.beforeWrite) await a.beforeWrite(conn, cur[0]);
      const cols = Object.keys(a.set);
      if (cols.length > 0) {
        const assigns = cols.map((c) => `${safeCol(c)} = ?`).join(",");
        await conn.exec(
          `UPDATE ${safeTable(a.table)} SET ${assigns}, updated_at_UTC = now() WHERE id = ? AND ${scopeWhere(a)}`,
          [...cols.map((c) => a.set[c]), a.id, a.projectId],
        );
      }
      return (await loadRow(conn, a.table, a.id)) as Row;
    },
  });
}

// Archive / restore with proper status codes: 404 missing, 409 when already in
// the requested state (archived_at_UTC is never overwritten).
export async function setArchived(
  a: RowWriteArgs & {
    archive: boolean; hasUpdatedAt?: boolean;
    // Rows this one points at (column -> table). A restore is refused (422)
    // while any of them is archived, so a restored row never hangs off an
    // archived parent. Restore the parent first.
    parents?: Record<string, ScopedTable>;
  },
): Promise<Row> {
  const action = a.archive ? "archive" : "restore";
  return withAudit({
    actor: a.actor, entityType: a.entityType, entityId: a.id, action, table: a.table,
    projectId: a.projectId, requestId: a.requestId,
    run: async (conn) => {
      const cur = await conn.query(
        `SELECT archived_at_UTC FROM ${safeTable(a.table)} WHERE id = ? AND ${scopeWhere(a)}`,
        [a.id, a.projectId],
      );
      if (!cur[0]) throw new NotFoundError(`${a.entityType} #${a.id} not found`);
      const isArchived = cur[0].archived_at_UTC != null;
      if (a.archive && isArchived) throw new ConflictError(`${a.entityType} #${a.id} is already archived`);
      if (!a.archive && !isArchived) throw new ConflictError(`${a.entityType} #${a.id} is not archived`);
      await assertProjectWritable(conn, a.projectId);
      if (!a.archive) {
        for (const [col, parent] of Object.entries(a.parents ?? {})) {
          // Lock the parent (active or not), so archiving it waits for this restore.
          const r = await conn.query(
            `SELECT p.id, p.archived_at_UTC FROM ${safeTable(a.table)} t JOIN ${safeTable(parent)} p ON p.id = t.${safeCol(col)}
              WHERE t.id = ? FOR SHARE OF p`,
            [a.id],
          );
          if (r[0] && r[0].archived_at_UTC != null) {
            throw new ValidationError(`${parent} #${r[0].id} is archived; restore it first`, { field: col, id: Number(r[0].id) });
          }
        }
      }
      const touch = a.hasUpdatedAt === false ? "" : ", updated_at_UTC = now()";
      await conn.exec(
        `UPDATE ${safeTable(a.table)} SET archived_at_UTC = ${a.archive ? "now()" : "NULL"}${touch}
          WHERE id = ? AND ${scopeWhere(a)} AND archived_at_UTC IS ${a.archive ? "NULL" : "NOT NULL"}`,
        [a.id, a.projectId],
      );
      return (await loadRow(conn, a.table, a.id)) as Row;
    },
  });
}

// Per-environment overlay upsert (endpoint_env_overlay, connection_env_overlay).
// Audited as "update" when an active overlay for (parent, environment) already
// exists, otherwise as "create". The environment must belong to the project.
export async function upsertOverlay(a: {
  actor: Actor;
  requestId: string | null;
  table: "endpoint_env_overlay" | "connection_env_overlay";
  entityType: string;
  parentCol: "endpoint_id" | "connection_id";
  parentTable: "endpoint" | "connection";
  parentId: number;
  projectId: number;
  environmentId: number;
  values: Record<string, unknown>;
}): Promise<Row> {
  const T = safeTable(a.table);
  const P = safeCol(a.parentCol);
  const findSql = `SELECT id FROM ${T} WHERE ${P} = ? AND environment_id = ? AND archived_at_UTC IS NULL ORDER BY id DESC LIMIT 1`;
  const pre = await db.query(findSql, [a.parentId, a.environmentId]);
  const existingId = pre[0]?.id as number | undefined;
  const cols = Object.keys(a.values);
  return withAudit({
    actor: a.actor, entityType: a.entityType, entityId: existingId ?? null,
    action: existingId != null ? "update" : "create", table: a.table,
    projectId: a.projectId, requestId: a.requestId,
    run: async (conn) => {
      await assertParentWritable(conn, a.parentTable, a.parentId);
      await assertSameProject(conn, "environment", a.environmentId, a.projectId, { field: "environmentId" });
      if (existingId != null) {
        const assigns = cols.map((c) => `${safeCol(c)} = ?`).join(", ");
        const res = await conn.exec(
          `UPDATE ${T} SET ${assigns}${cols.length ? ", " : ""}updated_at_UTC = now()
            WHERE id = ? AND archived_at_UTC IS NULL`,
          [...cols.map((c) => a.values[c]), existingId],
        );
        if (res.count === 0) throw new ConflictError("overlay changed concurrently; retry");
        return (await loadRow(conn, a.table, existingId)) as Row;
      }
      const colList = [a.parentCol, "environment_id", ...cols].map(safeCol).join(", ");
      const newId = await conn.insertReturningId(
        `INSERT INTO ${T} (${colList}, created_at_UTC, updated_at_UTC)
         VALUES (${[a.parentCol, "environment_id", ...cols].map(() => "?").join(", ")}, now(), now())`,
        [a.parentId, a.environmentId, ...cols.map((c) => a.values[c])],
      );
      return (await loadRow(conn, a.table, newId)) as Row;
    },
  });
}

// ─────────────── Link tables (flow_connection, flow_mapping, firewall_rule_*) ───────────────
// Both ends must be active rows of the same project. Re-linking an already
// active pair updates it (audited as "update"); otherwise a new link row is
// inserted (archived links are history and never resurrected).

export interface LinkArgs {
  actor: Actor;
  requestId: string | null;
  table: "flow_connection" | "flow_mapping" | "firewall_rule_connection" | "firewall_rule_flow";
  parentCol: "flow_id" | "firewall_rule_id";
  parentTable: "flow" | "firewall_rule";
  parentId: number;
  childCol: "connection_id" | "mapping_id" | "flow_id";
  childTable: "connection" | "data_mapping" | "flow";
  childId: number;
  childField?: string;   // body field name, for 422 messages
  projectId: number;
}

function activeLinkSql(a: LinkArgs, lock: boolean): string {
  return `SELECT id FROM ${safeTable(a.table)} WHERE ${safeCol(a.parentCol)} = ? AND ${safeCol(a.childCol)} = ?
           AND archived_at_UTC IS NULL ORDER BY id DESC LIMIT 1${lock ? " FOR UPDATE" : ""}`;
}

export async function linkRow(a: LinkArgs & { ordinal?: number }): Promise<Row> {
  const pre = await db.query(activeLinkSql(a, false), [a.parentId, a.childId]);
  const existingId = pre[0]?.id as number | undefined;
  const hasOrdinal = a.table === "flow_connection" || a.table === "flow_mapping";
  return withAudit({
    actor: a.actor, entityType: a.table, entityId: existingId ?? null,
    action: existingId != null ? "update" : "create", table: a.table,
    projectId: a.projectId, requestId: a.requestId,
    run: async (conn) => {
      await assertParentWritable(conn, a.parentTable, a.parentId);
      await assertSameProject(conn, a.childTable, a.childId, a.projectId, { field: a.childField ?? "id" });
      const cur = await conn.query(activeLinkSql(a, true), [a.parentId, a.childId]);
      const curId = cur[0]?.id as number | undefined;
      if (curId != null) {
        if (curId !== existingId) throw new ConflictError("link changed concurrently; retry");
        if (hasOrdinal && a.ordinal !== undefined) {
          await conn.exec(`UPDATE ${safeTable(a.table)} SET ordinal = ? WHERE id = ?`, [a.ordinal, curId]);
        }
        return (await loadRow(conn, a.table, curId)) as Row;
      }
      if (existingId != null) throw new ConflictError("link changed concurrently; retry");
      const newId = hasOrdinal
        ? await conn.insertReturningId(
            `INSERT INTO ${safeTable(a.table)} (${safeCol(a.parentCol)}, ${safeCol(a.childCol)}, ordinal, created_at_UTC)
             VALUES (?, ?, ?, now())`,
            [a.parentId, a.childId, a.ordinal ?? 0],
          )
        : await conn.insertReturningId(
            `INSERT INTO ${safeTable(a.table)} (${safeCol(a.parentCol)}, ${safeCol(a.childCol)}, created_at_UTC)
             VALUES (?, ?, now())`,
            [a.parentId, a.childId],
          );
      return (await loadRow(conn, a.table, newId)) as Row;
    },
  });
}

// Unlink = archive the active link row for (parent, child). 404 when none.
export async function unlinkRow(a: LinkArgs): Promise<Row> {
  const pre = await db.query(activeLinkSql(a, false), [a.parentId, a.childId]);
  const linkId = pre[0]?.id as number | undefined;
  if (linkId == null) throw new NotFoundError(`no active ${a.table} link for ${a.childTable} #${a.childId}`);
  return withAudit({
    actor: a.actor, entityType: a.table, entityId: linkId, action: "archive", table: a.table,
    projectId: a.projectId, requestId: a.requestId,
    run: async (conn) => {
      await assertParentWritable(conn, a.parentTable, a.parentId);
      const res = await conn.exec(
        `UPDATE ${safeTable(a.table)} SET archived_at_UTC = now() WHERE id = ? AND archived_at_UTC IS NULL`,
        [linkId],
      );
      if (res.count === 0) throw new ConflictError(`${a.table} #${linkId} is already archived`);
      return (await loadRow(conn, a.table, linkId)) as Row;
    },
  });
}
