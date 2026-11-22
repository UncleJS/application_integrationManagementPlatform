// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Allowed values for project_person.role in one project: the built-in roles
// (code), then the active options of the project's client, then the active
// options of the project itself. A code appears once (the first layer wins).
import type { Connection, Pool, RowDataPacket } from "mysql2/promise";
import { PROJECT_PERSON_ROLE, PROJECT_PERSON_ROLE_LABEL } from "../shared/enums.ts";

type Queryable = Pick<Connection, "query"> | Pick<Pool, "query">;

export type PersonRoleSource = "builtin" | "client" | "project";
export interface EffectivePersonRole { code: string; label: string; source: PersonRoleSource }

export const PERSON_ROLE_CODE_RE = /^[a-z][a-z0-9_]{0,63}$/;

export function isBuiltinPersonRole(code: string): boolean {
  return (PROJECT_PERSON_ROLE as readonly string[]).includes(code);
}

// Active options of a project's client (none when the project has no client).
export async function activeClientOptions(conn: Queryable, projectId: number): Promise<RowDataPacket[]> {
  const [rows] = await (conn as Pool).query<RowDataPacket[]>(
    `SELECT o.code, o.label FROM person_role_option o JOIN project p ON p.client_id = o.client_id
      WHERE p.id = ? AND o.scope_type = 'client' AND o.archived_at_UTC IS NULL
      ORDER BY o.sort_order, o.label, o.id`,
    [projectId],
  );
  return rows;
}

export async function effectivePersonRoles(conn: Queryable, projectId: number): Promise<EffectivePersonRole[]> {
  const out: EffectivePersonRole[] = PROJECT_PERSON_ROLE.map((code) => ({
    code, label: PROJECT_PERSON_ROLE_LABEL[code], source: "builtin" as const,
  }));
  const seen = new Set<string>(PROJECT_PERSON_ROLE);
  const [projectRows] = await (conn as Pool).query<RowDataPacket[]>(
    `SELECT code, label FROM person_role_option
      WHERE scope_type = 'project' AND project_id = ? AND archived_at_UTC IS NULL
      ORDER BY sort_order, label, id`,
    [projectId],
  );
  const layers: [PersonRoleSource, RowDataPacket[]][] = [
    ["client", await activeClientOptions(conn, projectId)],
    ["project", projectRows],
  ];
  for (const [source, rows] of layers) {
    for (const r of rows) {
      const code = String(r.code);
      if (seen.has(code)) continue;
      seen.add(code);
      out.push({ code, label: String(r.label), source });
    }
  }
  return out;
}

export async function isAllowedPersonRole(conn: Queryable, projectId: number, code: string): Promise<boolean> {
  if (isBuiltinPersonRole(code)) return true;
  const [rows] = await (conn as Pool).query<RowDataPacket[]>(
    `SELECT 1 FROM person_role_option o
      WHERE o.code = ? AND o.archived_at_UTC IS NULL
        AND ((o.scope_type = 'project' AND o.project_id = ?)
          OR (o.scope_type = 'client' AND o.client_id = (SELECT p.client_id FROM project p WHERE p.id = ?)))
      LIMIT 1`,
    [code, projectId, projectId],
  );
  return rows.length > 0;
}
