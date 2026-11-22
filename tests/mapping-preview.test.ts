// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Mapping preview: POST /mappings/:id/preview runs a sample record through the
// mapping's active field rules. It is read-only: viewers may use it, it works
// on locked projects, and it writes nothing (no audit entry).
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, buildProject, clientFor, createUser, q, setupIntegrationFile, USER_PASSWORD,
  type BuiltProject, type TestClient,
} from "./helpers.ts";

const VIEWER = "pv-view@test.local";
const OUTSIDER = "pv-out@test.local";
let admin: TestClient, viewer: TestClient, outsider: TestClient;
let P: BuiltProject;

const previewPath = (id: number) => `/api/v1/mappings/${id}/preview`;
const auditCount = async () => Number((await q<{ n: number }>("SELECT COUNT(*)::int AS n FROM audit_entry"))[0]!.n);
const GOOD = { id: "C-1", email: "  ada@example.test ", fullName: " Ada Lovelace ", status: "A" };

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  P = await buildProject(admin, "Preview");
  await createUser(VIEWER, "viewer");
  await createUser(OUTSIDER, "viewer");
  await admin.post(`/api/v1/projects/${P.projId}/members`, { email: VIEWER, role: "viewer" });
  viewer = await clientFor(VIEWER, USER_PASSWORD);
  outsider = await clientFor(OUTSIDER, USER_PASSWORD);
});

describe("mapping preview", () => {
  test("returns the transformed record", async () => {
    const r = await admin.call("POST", previewPath(P.map.id), { record: GOOD });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.out).toEqual({ externalId: "C-1", email: "ada@example.test", fullName: "Ada Lovelace", status: "active" });
    expect(Array.isArray(r.body.warnings)).toBe(true);
  });

  test("applies the default when a value is empty", async () => {
    const r = await admin.call("POST", previewPath(P.map.id), { record: { id: "C-2" } });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.out.status).toBe("active");
  });

  test("reports errors when a required field is missing", async () => {
    const { id: _omit, ...rest } = GOOD;
    const r = await admin.call("POST", previewPath(P.map.id), { record: rest });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(false);
    expect(r.body.out).toBeUndefined();
    expect(r.body.errors).toContain("required field 'externalId' is empty");
    expect(Array.isArray(r.body.warnings)).toBe(true);
  });

  test("a project viewer may preview", async () => {
    const r = await viewer.call("POST", previewPath(P.map.id), { record: GOOD });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
  });

  test("a non-member gets 404", async () => {
    const r = await outsider.call("POST", previewPath(P.map.id), { record: GOOD });
    expect(r.status).toBe(404);
  });

  test("an unknown mapping gets 404", async () => {
    const r = await admin.call("POST", previewPath(999999), { record: GOOD });
    expect(r.status).toBe(404);
  });

  test("rejects a body that is not { record: object }", async () => {
    expect((await admin.call("POST", previewPath(P.map.id), {})).status).toBe(422);
    expect((await admin.call("POST", previewPath(P.map.id), { record: "x" })).status).toBe(422);
  });

  test("rejects a record over 64 KiB with 413", async () => {
    const r = await admin.call("POST", previewPath(P.map.id), { record: { id: "C-3", blob: "x".repeat(70 * 1024) } });
    expect(r.status).toBe(413);
  });

  test("writes nothing (no audit entry)", async () => {
    const before = await auditCount();
    await admin.call("POST", previewPath(P.map.id), { record: GOOD });
    await viewer.call("POST", previewPath(P.map.id), { record: {} });
    expect(await auditCount()).toBe(before);
  });

  test("works on a locked project", async () => {
    await admin.post(`/api/v1/projects/${P.projId}/lock`, { reason: "preview test" });
    const before = await auditCount();
    const r = await viewer.call("POST", previewPath(P.map.id), { record: GOOD });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(await auditCount()).toBe(before);
  });
});
