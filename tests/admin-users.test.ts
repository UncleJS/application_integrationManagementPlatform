// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// User management: onboarding with a temporary password, the forced password
// change, admin password reset, deactivation ending sessions, the last-admin
// guard, and admin-only access.
import { describe, test, expect, beforeAll } from "bun:test";
import {
  ADMIN_EMAIL, ADMIN_PASSWORD, TestClient, adminClient, clientFor, createUser, q, setupIntegrationFile, USER_PASSWORD,
} from "./helpers.ts";

let admin: TestClient;

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
});

describe("admin users", () => {
  test("create → forced password change → normal access", async () => {
    const created = await admin.post("/api/v1/admin/users", {
      email: "New.User@Test.local", displayName: "New User", role: "editor", loginEnabled: true,
    });
    expect(created.user.email).toBe("new.user@test.local");
    expect(created.user.must_change_password).toBe(true);
    expect(created.user.password_hash).toBeUndefined();
    expect(typeof created.tempPassword).toBe("string");
    expect(created.tempPassword.length).toBe(50);
    expect((await admin.call("POST", "/api/v1/admin/users", { email: "new.user@test.local", displayName: "x", role: "viewer" })).status).toBe(409);

    const u = new TestClient();
    const login = await u.login("new.user@test.local", created.tempPassword);
    expect(login.status).toBe(200);
    expect(login.body.mustChangePassword).toBe(true);

    const blocked = await u.call("GET", "/api/v1/projects");
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toBe("password_change_required");
    const me = await u.get("/api/v1/auth/me");
    expect(me.mustChangePassword).toBe(true);
    expect(me.displayName).toBe("New User");

    expect((await u.call("POST", "/api/v1/auth/password", { currentPassword: "wrong-password", newPassword: "a-brand-new-password" })).status).toBe(422);
    expect((await u.call("POST", "/api/v1/auth/password", { currentPassword: created.tempPassword, newPassword: "short" })).status).toBe(422);
    expect((await u.call("POST", "/api/v1/auth/password", { currentPassword: created.tempPassword, newPassword: created.tempPassword })).status).toBe(422);
    expect(await u.post("/api/v1/auth/password", { currentPassword: created.tempPassword, newPassword: "a-brand-new-password" })).toEqual({ ok: true });

    expect((await u.call("GET", "/api/v1/projects")).status).toBe(200);
    expect((await u.get("/api/v1/auth/me")).mustChangePassword).toBe(false);
    const fresh = await clientFor("new.user@test.local", "a-brand-new-password");
    expect((await fresh.call("GET", "/api/v1/projects")).status).toBe(200);

    // The password hash never reaches the audit log.
    const audit = await q("SELECT before_json, after_json FROM audit_entry WHERE entity_type = 'app_user' AND entity_id = ?", [created.user.id]);
    expect(audit.length).toBeGreaterThanOrEqual(2);
    for (const a of audit) expect(JSON.stringify(a)).not.toContain("password_hash");
  });

  test("reset password → old sessions end, temp password forces a change", async () => {
    const id = await createUser("reset@test.local", "viewer");
    const u = await clientFor("reset@test.local", USER_PASSWORD);
    expect((await u.call("GET", "/api/v1/projects")).status).toBe(200);
    const reset = await admin.post(`/api/v1/admin/users/${id}/reset-password`, {});
    expect(typeof reset.tempPassword).toBe("string");
    expect((await u.call("GET", "/api/v1/projects")).status).toBe(401);
    expect((await new TestClient().login("reset@test.local", USER_PASSWORD)).status).toBe(401);
    const again = new TestClient();
    expect((await again.login("reset@test.local", reset.tempPassword)).body.mustChangePassword).toBe(true);
    // Every reset generates a fresh password.
    const second = await admin.post(`/api/v1/admin/users/${id}/reset-password`, {});
    expect(second.tempPassword).toHaveLength(50);
    expect(second.tempPassword).not.toBe(reset.tempPassword);
    const audit = await q("SELECT action FROM audit_entry WHERE entity_type = 'app_user' AND entity_id = ? AND action = 'password_reset'", [id]);
    expect(audit.length).toBe(2);
  });

  test("archive revokes sessions and blocks login; restore re-enables", async () => {
    const id = await createUser("gone@test.local", "editor");
    const u = await clientFor("gone@test.local", USER_PASSWORD);
    const archived = await admin.post(`/api/v1/admin/users/${id}/archive`);
    expect(archived.archived_at_UTC).not.toBeNull();
    expect((await u.call("GET", "/api/v1/projects")).status).toBe(401);
    expect((await new TestClient().login("gone@test.local", USER_PASSWORD)).status).toBe(401);
    expect((await admin.get<any[]>("/api/v1/admin/users")).some((x) => x.id === id)).toBe(false);
    expect((await admin.get<any[]>("/api/v1/admin/users?includeArchived=true")).some((x) => x.id === id)).toBe(true);
    await admin.post(`/api/v1/admin/users/${id}/restore`);
    expect((await new TestClient().login("gone@test.local", USER_PASSWORD)).status).toBe(200);
  });

  test("last-admin guard and self-protection", async () => {
    const [me] = await q("SELECT id FROM app_user WHERE email = ?", [ADMIN_EMAIL]);
    const myId = Number(me!.id);
    expect((await admin.call("PATCH", `/api/v1/admin/users/${myId}`, { role: "editor" })).status).toBe(409);
    expect((await admin.call("POST", `/api/v1/admin/users/${myId}/archive`, {})).status).toBe(409);

    const id2 = await createUser("admin2@test.local", "admin");
    const admin2 = await clientFor("admin2@test.local", USER_PASSWORD);
    // With two admins, one may demote the other...
    expect((await admin2.patch(`/api/v1/admin/users/${myId}`, { role: "editor" })).role).toBe("editor");
    // ...but not the last one left.
    expect((await admin2.call("PATCH", `/api/v1/admin/users/${id2}`, { role: "viewer" })).status).toBe(409);
    await admin2.patch(`/api/v1/admin/users/${myId}`, { role: "admin" });
    const back = await clientFor(ADMIN_EMAIL, ADMIN_PASSWORD);
    expect((await back.call("GET", "/api/v1/admin/users")).status).toBe(200);
  });

  test("non-admins get 403", async () => {
    await createUser("plain@test.local", "editor");
    const u = await clientFor("plain@test.local", USER_PASSWORD);
    expect((await u.call("GET", "/api/v1/admin/users")).status).toBe(403);
    expect((await u.call("POST", "/api/v1/admin/users", { email: "x@test.local", displayName: "x", role: "admin" })).status).toBe(403);
    expect((await u.call("GET", "/api/v1/admin/groups")).status).toBe(403);
    expect((await u.call("GET", "/api/v1/directory/users")).status).toBe(403);
  });

  test("search and access summary", async () => {
    const rows = await admin.get<any[]>("/api/v1/admin/users?q=reset");
    expect(rows.map((r) => r.email)).toEqual(["reset@test.local"]);
    const [r] = await q("SELECT id FROM app_user WHERE email = 'reset@test.local'");
    expect(await admin.get(`/api/v1/admin/users/${r!.id}/access`)).toEqual([]);
    expect((await admin.call("GET", "/api/v1/admin/users/999999")).status).toBe(404);
  });
});
