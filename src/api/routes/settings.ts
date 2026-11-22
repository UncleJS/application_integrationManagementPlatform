// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Platform settings.
//   GET   /settings   any signed-in user
//   PATCH /settings   platform admin
// Setting the owning company's name also makes it the organisation of every
// global person (person.org); clearing it leaves their org as it is.
import { Elysia, t } from "elysia";
import { rawPool } from "../../db/client.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { loadPlatformSettings, syncGlobalPeopleOrg } from "../../repo/platformSettings.ts";
import { ValidationError } from "../../shared/errors.ts";
import { authPlugin, requireAdmin } from "../auth.ts";

const tags = ["settings"];

// "" or whitespace-only clears a value (stored as NULL).
const clean = (v: string | null | undefined): string | null | undefined =>
  v === undefined ? undefined : v === null ? null : v.trim() || null;

export const settingsRoutes = new Elysia({ name: "settings" })
  .use(authPlugin())
  .get("/settings", async () => loadPlatformSettings(rawPool),
    { detail: { tags, summary: "Platform settings (owning company)" } })
  .patch("/settings", async ({ body, actor, requestId }) => {
    requireAdmin(actor);
    const name = clean(body.ownerCompanyName);
    const code = clean(body.ownerCompanyCode);
    if (code && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(code)) {
      throw new ValidationError("ownerCompanyCode may only contain letters, digits, '-' and '_'", { field: "ownerCompanyCode" });
    }
    return withAudit({
      actor, entityType: "platform_setting", entityId: 1, action: "update", table: "platform_setting",
      projectId: null, requestId,
      run: async (conn) => {
        // The row is seeded by migration 0011; recreate it if it is missing.
        await conn.query(
          `INSERT IGNORE INTO platform_setting (id, created_at_UTC, updated_at_UTC) VALUES (1, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6))`,
        );
        await loadPlatformSettings(conn, true);
        const set: string[] = [];
        const args: unknown[] = [];
        if (name !== undefined) { set.push("owner_company_name = ?"); args.push(name); }
        if (code !== undefined) { set.push("owner_company_code = ?"); args.push(code); }
        if (set.length) {
          await conn.query(
            `UPDATE platform_setting SET ${set.join(", ")}, updated_by = ?, updated_at_UTC = UTC_TIMESTAMP(6) WHERE id = 1`,
            [...args, actor.kind === "user" ? actor.userId : null],
          );
        }
        const s = await loadPlatformSettings(conn);
        if (s.ownerCompanyName) await syncGlobalPeopleOrg(conn, s.ownerCompanyName);
        return s;
      },
    });
  }, {
    body: t.Object({
      ownerCompanyName: t.Optional(t.Union([t.String({ maxLength: 255 }), t.Null()])),
      ownerCompanyCode: t.Optional(t.Union([t.String({ maxLength: 32 }), t.Null()])),
    }),
    detail: { tags, summary: "Update platform settings (platform admin); the owner becomes every global person's organisation" },
  });
