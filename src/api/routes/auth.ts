import { Elysia, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { verifyPassword } from "../../auth/passwords.ts";
import { SESSION_COOKIE, createSession, loadActor, revokeSession } from "../../auth/sessions.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { UnauthorizedError } from "../../shared/errors.ts";

const IS_PROD = process.env.IMP_NODE_ENV === "production";

interface UserRow extends RowDataPacket {
  id: number;
  email: string;
  display_name: string;
  password_hash: string;
  role: "admin" | "editor" | "viewer";
}

export const authRoutes = new Elysia({ name: "auth-routes" })
  .post(
    "/auth/login",
    async ({ body, cookie, set }) => {
      const [rows] = await rawPool.query<UserRow[]>(
        "SELECT id, email, display_name, password_hash, role FROM app_user WHERE email = ? AND archived_at_UTC IS NULL",
        [body.email],
      );
      const u = rows[0];
      if (!u || !(await verifyPassword(body.password, u.password_hash))) {
        throw new UnauthorizedError("invalid credentials");
      }
      const { id, expiresAtUTC } = await createSession(u.id);
      await rawPool.query("UPDATE app_user SET last_login_at_UTC = UTC_TIMESTAMP(6) WHERE id = ?", [u.id]);
      await withAudit({
        actor: { kind: "user", userId: u.id, email: u.email, role: u.role },
        entityType: "app_user",
        entityId: u.id,
        action: "login",
        run: async () => undefined,
      });
      cookie[SESSION_COOKIE]?.set({
        value: id,
        httpOnly: true,
        path: "/",
        sameSite: "lax",
        secure: IS_PROD,
        expires: expiresAtUTC,
      });
      set.status = 200;
      return { id: u.id, email: u.email, displayName: u.display_name, role: u.role };
    },
    {
      body: t.Object({ email: t.String({ format: "email" }), password: t.String({ minLength: 1 }) }),
      detail: { tags: ["auth"], summary: "Log in with email + password" },
    },
  )
  .post(
    "/auth/logout",
    async ({ cookie, set }) => {
      const sid = cookie[SESSION_COOKIE]?.value as string | undefined;
      if (sid) await revokeSession(sid);
      cookie[SESSION_COOKIE]?.remove();
      set.status = 204;
    },
    { detail: { tags: ["auth"], summary: "Log out / revoke session" } },
  )
  .get(
    "/auth/me",
    async ({ cookie, set }) => {
      const sid = cookie[SESSION_COOKIE]?.value as string | undefined;
      const actor = await loadActor(sid);
      if (!actor) { set.status = 401; return { error: "unauthorized" }; }
      return actor;
    },
    { detail: { tags: ["auth"], summary: "Inspect the current session" } },
  );
