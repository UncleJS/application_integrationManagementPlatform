import { Elysia } from "elysia";
import { SESSION_COOKIE, loadActor } from "../auth/sessions.ts";
import { ForbiddenError, UnauthorizedError } from "../shared/errors.ts";
import type { Actor } from "../repo/context.ts";

// Plugin that decorates every downstream route with an `actor` derived from
// the session cookie. Routes that don't need auth (login, webhooks) are
// mounted BEFORE this plugin.
//   `as: 'global'` so the derive propagates to sibling .use() plugins inside
//   the same group — the alternative (per-route getActor calls) was tried and
//   produced a lot of boilerplate.

export function authPlugin() {
  return new Elysia({ name: "auth" })
    .derive({ as: "global" }, async ({ cookie, request }) => {
      const sid = cookie?.[SESSION_COOKIE]?.value as string | undefined;
      const actor = await loadActor(sid);
      if (!actor) throw new UnauthorizedError();
      return { actor, requestId: request.headers.get("x-request-id") ?? null };
    });
}

export function requireRole(actor: Actor, ...allowed: Array<"admin" | "editor" | "viewer">): void {
  if (actor.kind !== "user") throw new ForbiddenError();
  if (!allowed.includes(actor.role)) throw new ForbiddenError(`role '${actor.role}' is not permitted here`);
}
