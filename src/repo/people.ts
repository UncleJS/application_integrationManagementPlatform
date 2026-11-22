// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// People: project-scoped contacts plus central ones (global, or shared by one
// client's projects). A project uses a central person through an active
// project_person_member row.
import type { Queryable, Row } from "../db/client.ts";
import type { Actor } from "./context.ts";
import { auditSideEffect } from "./withAudit.ts";
import { ConflictError, ValidationError } from "../shared/errors.ts";
import { ownerOrg } from "./platformSettings.ts";

type Q = Pick<Queryable, "query">;

// Body keys of the people form → person columns (same for project and
// directory routes).
export const PEOPLE_COLS = {
  fullName: "full_name", email: "email", phone: "phone", channel: "channel",
  org: "org", department: "department", notes: "notes",
} as const;

// Active membership id of a central person on a project (NULL for own rows).
const MEMBERSHIP_SQL = `(SELECT m.id FROM project_person_member m
                          WHERE m.project_id = ? AND m.person_id = p.id AND m.archived_at_UTC IS NULL
                          ORDER BY m.id DESC LIMIT 1)`;

// A person as seen from one project: an own row, or a central person that
// has (or had) a membership on the project — historic links keep resolving.
// Adds `membership_id` (active membership, else NULL). Undefined otherwise.
export async function loadPersonOnProject(q: Q, projectId: number, id: number): Promise<Row | undefined> {
  const rows = await q.query(
    `SELECT p.*, ${MEMBERSHIP_SQL} AS membership_id FROM person p
      WHERE p.id = ? AND ((p.scope_type = 'project' AND p.project_id = ?)
         OR (p.scope_type <> 'project' AND EXISTS
              (SELECT 1 FROM project_person_member x WHERE x.project_id = ? AND x.person_id = p.id)))`,
    [projectId, id, projectId, projectId],
  );
  return rows[0];
}

// Own rows (archived included, as before) and central people with an active
// membership, newest first.
export function projectPeopleListSql(projectId: number): { sql: string; params: unknown[] } {
  return {
    sql: `SELECT * FROM (
            SELECT p.*, CAST(NULL AS integer) AS membership_id FROM person p
             WHERE p.scope_type = 'project' AND p.project_id = ?
            UNION ALL
            SELECT p.*, m.id AS membership_id FROM person p
              JOIN project_person_member m ON m.person_id = p.id
             WHERE m.project_id = ? AND m.archived_at_UTC IS NULL AND p.scope_type <> 'project'
          ) x ORDER BY x.created_at_UTC DESC, x.id DESC`,
    params: [projectId, projectId],
  };
}

export async function activeMembershipId(q: Q, projectId: number, personId: number, lock = false): Promise<number | null> {
  const rows = await q.query(
    `SELECT id FROM project_person_member WHERE project_id = ? AND person_id = ? AND archived_at_UTC IS NULL
      ORDER BY id DESC LIMIT 1${lock ? " FOR UPDATE" : ""}`,
    [projectId, personId],
  );
  return rows[0] ? Number(rows[0].id) : null;
}

export interface AuditCtx { actor: Actor; requestId?: string | null }

// Adds an active membership (audited as a side effect when `audit` is given).
export async function insertMembership(
  conn: Queryable, projectId: number, personId: number, audit?: AuditCtx,
): Promise<number> {
  const id = await conn.insertReturningId(
    `INSERT INTO project_person_member (project_id, person_id, created_at_UTC, updated_at_UTC)
     VALUES (?, ?, now(), now())`,
    [projectId, personId],
  );
  if (audit) {
    await auditSideEffect(conn, {
      ...audit, entityType: "project_person_member", table: "project_person_member",
      entityId: id, action: "create", projectId,
    });
  }
  return id;
}

// The user's active global person, created from the user's display name and
// email when there is none. 422 for a missing, archived or redacted user.
export async function findOrCreateGlobalPersonForUser(
  conn: Queryable, userId: number, audit?: AuditCtx & { projectId: number | null },
): Promise<{ personId: number; created: boolean }> {
  const cur = await conn.query(
    `SELECT id FROM person WHERE user_id = ? AND scope_type = 'global' AND archived_at_UTC IS NULL
      ORDER BY id LIMIT 1 FOR UPDATE`, [userId],
  );
  if (cur[0]) return { personId: Number(cur[0].id), created: false };
  const u = await conn.query(
    "SELECT email, display_name FROM app_user WHERE id = ? AND archived_at_UTC IS NULL AND redacted_at_UTC IS NULL",
    [userId],
  );
  if (!u[0]) throw new ValidationError("userId must reference an active user", { field: "userId", id: userId });
  const personId = await conn.insertReturningId(
    `INSERT INTO person (scope_type, user_id, full_name, email, org, created_at_UTC, updated_at_UTC)
     VALUES ('global', ?, ?, ?, ?, now(), now())`,
    [userId, u[0].display_name, u[0].email, await ownerOrg(conn)],
  );
  if (audit) {
    await auditSideEffect(conn, {
      actor: audit.actor, requestId: audit.requestId, entityType: "person", table: "person",
      entityId: personId, action: "create", projectId: audit.projectId,
    });
  }
  return { personId, created: true };
}

export function centralPersonError(personId: number, scopeType: string): ConflictError {
  return new ConflictError("central_person", {
    personId, scopeType,
    message: `This is a ${scopeType} contact shared with other projects; edit, archive or restore it in the people directory.`,
  });
}
