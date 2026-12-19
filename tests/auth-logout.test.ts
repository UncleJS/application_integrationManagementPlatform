// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// POST /api/v1/auth/logout revokes the session server-side (not only the
// cookie), so a copied cookie stops working. Logging out again is harmless.
import { describe, test, expect, beforeAll } from "bun:test";
import { createHash } from "node:crypto";
import { createUser, q, setupIntegrationFile, TestClient, USER_PASSWORD } from "./helpers.ts";

const EMAIL = "logout@test.local";

beforeAll(async () => {
  await setupIntegrationFile();
  await createUser(EMAIL, "viewer");
});

const sessionId = (cookie: string): string =>
  createHash("sha256").update(cookie.replace(/^imp_session=/, "")).digest("hex");

describe("auth: logout", () => {
  test("logout revokes the session; the old cookie gets 401 afterwards", async () => {
    const c = new TestClient();
    expect((await c.login(EMAIL, USER_PASSWORD)).status).toBe(200);
    const cookie = c.cookie!;
    expect((await c.call("GET", "/api/v1/auth/me")).status).toBe(200);

    expect((await c.call("POST", "/api/v1/auth/logout")).status).toBe(204);

    const rows = await q("SELECT revoked_at_UTC FROM app_session WHERE id = ?", [sessionId(cookie)]);
    expect(rows.length).toBe(1);
    expect(rows[0]!.revoked_at_UTC).not.toBeNull();

    // The client still sends the old cookie: it must no longer authenticate.
    c.cookie = cookie;
    expect((await c.call("GET", "/api/v1/auth/me")).status).toBe(401);
  });

  test("a second logout with the same (revoked) cookie is a no-op 204", async () => {
    const c = new TestClient();
    expect((await c.login(EMAIL, USER_PASSWORD)).status).toBe(200);
    const cookie = c.cookie!;
    expect((await c.call("POST", "/api/v1/auth/logout")).status).toBe(204);
    const first = (await q("SELECT revoked_at_UTC FROM app_session WHERE id = ?", [sessionId(cookie)]))[0]!.revoked_at_UTC;

    c.cookie = cookie;
    expect((await c.call("POST", "/api/v1/auth/logout")).status).toBe(204);
    const second = (await q("SELECT revoked_at_UTC FROM app_session WHERE id = ?", [sessionId(cookie)]))[0]!.revoked_at_UTC;
    expect(new Date(second as string | Date).getTime()).toBe(new Date(first as string | Date).getTime());
  });

  test("logout without any cookie is 204", async () => {
    expect((await new TestClient().call("POST", "/api/v1/auth/logout")).status).toBe(204);
  });

  test("logging out one session leaves the user's other sessions working", async () => {
    const a = new TestClient();
    const b = new TestClient();
    expect((await a.login(EMAIL, USER_PASSWORD)).status).toBe(200);
    expect((await b.login(EMAIL, USER_PASSWORD)).status).toBe(200);
    expect((await a.call("POST", "/api/v1/auth/logout")).status).toBe(204);
    expect((await b.call("GET", "/api/v1/auth/me")).status).toBe(200);
  });
});
