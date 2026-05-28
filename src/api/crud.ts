import { Elysia, type Static, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../db/client.ts";
import { NotFoundError } from "../shared/errors.ts";
import { withAudit } from "../repo/withAudit.ts";
import { requireRole } from "./auth.ts";
import type { Actor } from "../repo/context.ts";
import { paginationQuery, parsePagination, pageClause } from "./pagination.ts";

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
function safeTable(name: string): string {
  if (!IDENT.test(name)) throw new Error(`unsafe table name: ${name}`);
  return `\`${name}\``;
}
function safeCol(name: string): string {
  if (!IDENT.test(name)) throw new Error(`unsafe column name: ${name}`);
  return `\`${name}\``;
}

export type ColumnMap = Record<string, string>;
//  body-key -> db-column-name. Keys present in `cols` are passed through to the
//  INSERT/UPDATE; other body keys are ignored.

export interface CrudOptions<TBody> {
  basePath: string;                    // e.g. "/projects/:projectId/people"
  parentParam?: string;                // e.g. "projectId"
  parentColumn?: string;               // e.g. "project_id"
  table: string;
  entityType: string;                  // for audit_entry.entity_type
  bodySchema: TBody;
  cols: ColumnMap;                     // body keys → DB columns
  defaults?: (parentId: number | null) => Record<string, unknown>;
  beforeCreate?: (params: {
    actor: Actor; conn: any; parentId: number | null; body: any;
  }) => Promise<Record<string, unknown>>;
  // What roles can write
  writeRoles?: Array<"admin" | "editor" | "viewer">;
  // Visible columns on read (sortable + selectable)
  readSelect?: string;                 // raw SQL columns expression
  // Extra filter when listing (e.g. parent FK)
  listFilter?: (parentId: number | null) => { sql: string; params: unknown[] };
  tags?: string[];
}

export function crudRoutes<TBody>(o: CrudOptions<TBody>): Elysia {
  const TABLE = safeTable(o.table);
  const SELECT = o.readSelect ?? "*";
  const writeRoles = o.writeRoles ?? ["admin", "editor"];
  const parentParam = o.parentParam;
  const parentColumn = o.parentColumn;
  const path = o.basePath;
  const tags = o.tags ?? [o.entityType];

  function resolveParentId(params: Record<string, unknown>): number | null {
    if (!parentParam) return null;
    const raw = params[parentParam];
    if (raw == null) return null;
    const n = Number(raw);
    if (Number.isNaN(n)) throw new NotFoundError(`invalid ${parentParam}`);
    return n;
  }

  function listSql(parentId: number | null, q: { limit?: string; offset?: string } | undefined): { sql: string; params: unknown[] } {
    let sql = `SELECT ${SELECT} FROM ${TABLE} WHERE 1=1`;
    const params: unknown[] = [];
    if (parentColumn && parentId != null) {
      sql += ` AND ${safeCol(parentColumn)} = ?`;
      params.push(parentId);
    }
    if (o.listFilter) {
      const f = o.listFilter(parentId);
      sql += ` AND (${f.sql})`;
      params.push(...f.params);
    }
    sql += ` ORDER BY id DESC${pageClause(parsePagination(q))}`;
    return { sql, params };
  }

  async function buildInsertCols(params: { actor: Actor; conn: any; parentId: number | null; body: Record<string, unknown> }): Promise<Record<string, unknown>> {
    const row: Record<string, unknown> = {};
    for (const [bodyKey, col] of Object.entries(o.cols)) {
      if (Object.prototype.hasOwnProperty.call(params.body, bodyKey)) row[col] = serializeForDb(params.body[bodyKey]);
    }
    if (parentColumn && params.parentId != null) row[parentColumn] = params.parentId;
    if (o.defaults) Object.assign(row, o.defaults(params.parentId));
    if (o.beforeCreate) Object.assign(row, await o.beforeCreate(params));
    return row;
  }

  return new Elysia({ name: `crud:${o.entityType}` })
    .get(
      path,
      async ({ params, query }) => {
        const parentId = resolveParentId(params as Record<string, unknown>);
        const { sql, params: bind } = listSql(parentId, query as { limit?: string; offset?: string });
        const [rows] = await rawPool.query<RowDataPacket[]>(sql, bind);
        return rows;
      },
      { query: paginationQuery, detail: { tags, summary: `List ${o.entityType}` } },
    )
    .get(
      `${path}/:id`,
      async ({ params }) => {
        const id = Number((params as any).id);
        const [rows] = await rawPool.query<RowDataPacket[]>(`SELECT ${SELECT} FROM ${TABLE} WHERE id = ?`, [id]);
        const r = rows[0];
        if (!r) throw new NotFoundError(`${o.entityType} #${id} not found`);
        return r;
      },
      { detail: { tags, summary: `Get one ${o.entityType}` } },
    )
    .post(
      path,
      async ({ params, body, actor }: any) => {
        requireRole(actor, ...writeRoles);
        const parentId = resolveParentId(params as Record<string, unknown>);
        return withAudit({
          actor, entityType: o.entityType, action: "create", table: o.table,
          run: async (conn) => {
            const row = await buildInsertCols({ actor, conn, parentId, body });
            const cols = Object.keys(row);
            if (cols.length === 0) throw new NotFoundError("nothing to insert");
            const placeholders = cols.map(() => "?").join(",");
            const colList = cols.map(safeCol).join(",");
            const [res] = await conn.query(
              `INSERT INTO ${TABLE} (${colList}, created_at_UTC, updated_at_UTC)
               VALUES (${placeholders}, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
              cols.map((c) => row[c]),
            ) as any;
            const id = res.insertId as number;
            const [out] = await conn.query<RowDataPacket[]>(`SELECT ${SELECT} FROM ${TABLE} WHERE id = ?`, [id]);
            return out[0];
          },
        });
      },
      { body: o.bodySchema as any, detail: { tags, summary: `Create ${o.entityType}` } },
    )
    .patch(
      `${path}/:id`,
      async ({ params, body, actor }: any) => {
        requireRole(actor, ...writeRoles);
        const id = Number(params.id);
        return withAudit({
          actor, entityType: o.entityType, entityId: id, action: "update", table: o.table,
          run: async (conn) => {
            const set: Record<string, unknown> = {};
            const b = body as Record<string, unknown>;
            for (const [bodyKey, col] of Object.entries(o.cols)) {
              if (Object.prototype.hasOwnProperty.call(b, bodyKey)) set[col] = serializeForDb(b[bodyKey]);
            }
            const cols = Object.keys(set);
            if (cols.length === 0) {
              const [out] = await conn.query<RowDataPacket[]>(`SELECT ${SELECT} FROM ${TABLE} WHERE id = ?`, [id]);
              return out[0];
            }
            const assigns = cols.map((c) => `${safeCol(c)} = ?`).join(",");
            const [res] = await conn.query(
              `UPDATE ${TABLE} SET ${assigns}, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?`,
              [...cols.map((c) => set[c]), id],
            ) as any;
            if (res.affectedRows === 0) throw new NotFoundError(`${o.entityType} #${id} not found`);
            const [out] = await conn.query<RowDataPacket[]>(`SELECT ${SELECT} FROM ${TABLE} WHERE id = ?`, [id]);
            return out[0];
          },
        });
      },
      { body: t.Partial(o.bodySchema as any) as any, detail: { tags, summary: `Update ${o.entityType}` } },
    )
    .post(
      `${path}/:id/archive`,
      async ({ params, actor }: any) => {
        requireRole(actor, ...writeRoles);
        const id = Number(params.id);
        return withAudit({
          actor, entityType: o.entityType, entityId: id, action: "archive", table: o.table,
          run: async (conn) => {
            const [res] = await conn.query(
              `UPDATE ${TABLE} SET archived_at_UTC = UTC_TIMESTAMP(6) WHERE id = ? AND archived_at_UTC IS NULL`,
              [id],
            ) as any;
            if (res.affectedRows === 0) throw new NotFoundError(`${o.entityType} #${id} not found or already archived`);
            const [out] = await conn.query<RowDataPacket[]>(`SELECT ${SELECT} FROM ${TABLE} WHERE id = ?`, [id]);
            return out[0];
          },
        });
      },
      { detail: { tags, summary: `Archive ${o.entityType}` } },
    )
    .post(
      `${path}/:id/restore`,
      async ({ params, actor }: any) => {
        requireRole(actor, ...writeRoles);
        const id = Number(params.id);
        return withAudit({
          actor, entityType: o.entityType, entityId: id, action: "restore", table: o.table,
          run: async (conn) => {
            const [res] = await conn.query(
              `UPDATE ${TABLE} SET archived_at_UTC = NULL WHERE id = ? AND archived_at_UTC IS NOT NULL`,
              [id],
            ) as any;
            if (res.affectedRows === 0) throw new NotFoundError(`${o.entityType} #${id} not found or not archived`);
            const [out] = await conn.query<RowDataPacket[]>(`SELECT ${SELECT} FROM ${TABLE} WHERE id = ?`, [id]);
            return out[0];
          },
        });
      },
      { detail: { tags, summary: `Restore ${o.entityType}` } },
    );
}

function serializeForDb(v: unknown): unknown {
  if (v == null) return v;
  if (v instanceof Date) return v;
  if (typeof v === "object") return JSON.stringify(v);
  return v;
}
