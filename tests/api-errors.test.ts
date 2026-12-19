// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import { describe, test, expect, beforeAll } from "bun:test";
import {
  adminClient, ALLOWED_ORIGIN, API_BASE, createUser, q, setupIntegrationFile, TestClient, USER_PASSWORD,
} from "./helpers.ts";

let c: TestClient;
beforeAll(async () => {
  await setupIntegrationFile();
  c = await adminClient();
});

describe("error shapes", () => {
  test("non-numeric id → 422 validation_failed", async () => {
    for (const path of ["/api/v1/flows/abc", "/api/v1/projects/1x/flows", "/api/v1/mappings/NaN", "/api/v1/mappings/x/field-rules"]) {
      const r = await c.call("GET", path);
      expect({ path, status: r.status }).toEqual({ path, status: 422 });
      expect(r.body.error).toBe("validation_failed");
    }
  });
  test("unknown route → 404 not_found", async () => {
    const r = await c.call("GET", "/api/v1/definitely-not-a-route");
    expect(r.status).toBe(404);
    expect(r.body.error).toBe("not_found");
  });
  test("unauthenticated → 401", async () => {
    expect((await new TestClient().call("GET", "/api/v1/projects")).status).toBe(401);
  });
  test("invalid body → 422", async () => {
    expect((await c.call("POST", "/api/v1/projects", { name: 42 })).status).toBe(422);
  });
});

describe("Origin allow-list", () => {
  test("unsafe method with a foreign Origin → 403 and no write", async () => {
    const before = await q("SELECT COUNT(*)::int AS n FROM project");
    const r = await c.call("POST", "/api/v1/projects", { name: "CSRF" }, { origin: "https://evil.example" });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("origin_not_allowed");
    const after = await q("SELECT COUNT(*)::int AS n FROM project");
    expect(Number(after[0]!.n)).toBe(Number(before[0]!.n));
  });
  test("allowed Origin passes; a cookie write with no Origin → 403 origin_required", async () => {
    expect((await c.call("POST", "/api/v1/projects", { name: "Same origin" }, { origin: ALLOWED_ORIGIN })).status).toBe(200);
    const r = await c.call("POST", "/api/v1/projects", { name: "No origin" }, { origin: "" });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe("origin_required");
  });
  test("safe methods are not blocked by Origin", async () => {
    expect((await c.call("GET", "/api/v1/projects", undefined, { origin: "https://evil.example" })).status).toBe(200);
  });
});

describe("login rate limit", () => {
  test(`429 after IMP_LOGIN_MAX_ATTEMPTS failures, per email`, async () => {
    const max = Number(process.env.IMP_LOGIN_MAX_ATTEMPTS ?? "10");
    const email = `ratelimit-${Date.now()}@test.local`;
    await createUser(email, "viewer");
    const anon = new TestClient();
    for (let i = 0; i < max; i++) {
      expect((await anon.login(email, "wrong-password")).status).toBe(401);
    }
    expect((await anon.login(email, "wrong-password")).status).toBe(429);
    // Even the right password is refused while blocked.
    expect((await anon.login(email, USER_PASSWORD)).status).toBe(429);
    // Case variants share the bucket.
    expect((await anon.login(email.toUpperCase(), USER_PASSWORD)).status).toBe(429);
    // Other accounts are unaffected.
    const other = `other-${Date.now()}@test.local`;
    await createUser(other, "viewer");
    expect((await new TestClient().login(other, USER_PASSWORD)).status).toBe(200);
  });
});

describe("audit scoping", () => {
  test("a project's audit lists only its own entries even when entity ids collide", async () => {
    const pa = await c.post("/api/v1/projects", { name: "Audit A" });
    const pb = await c.post("/api/v1/projects", { name: "Audit B" });
    const person = await c.post(`/api/v1/projects/${pa.id}/open-questions`, { question: "Who is Alice?" });
    const sys = await c.post(`/api/v1/projects/${pb.id}/systems`, { name: "Bob's system", baseUrl: "http://b" });
    // Fresh DB in this file: the first open question and the first system share id 1.
    expect(person.id).toBe(sys.id);
    const auditA = await c.get<any[]>(`/api/v1/projects/${pa.id}/audit`);
    expect(auditA.length).toBeGreaterThan(0);
    expect(auditA.every((a) => Number(a.project_id) === pa.id)).toBe(true);
    expect(auditA.some((a) => a.entity_type === "open_question" && Number(a.entity_id) === person.id)).toBe(true);
    expect(auditA.some((a) => a.entity_type === "system")).toBe(false);
    const auditB = await c.get<any[]>(`/api/v1/projects/${pb.id}/audit?entityType=system`);
    expect(auditB.map((a) => Number(a.entity_id))).toEqual([sys.id]);
    expect(auditB.every((a) => Number(a.project_id) === pb.id)).toBe(true);
  });

  test("audit entries carry before/after snapshots as JSON objects", async () => {
    const p = await c.post("/api/v1/projects", { name: "Audit diff" });
    const sys = await c.post(`/api/v1/projects/${p.id}/systems`, { name: "Before", baseUrl: "http://a" });
    await c.patch(`/api/v1/systems/${sys.id}`, { name: "After" });
    const audit = await c.get<any[]>(`/api/v1/projects/${p.id}/audit?entityType=system`);
    const create = audit.find((a) => a.action === "create");
    const update = audit.find((a) => a.action === "update");
    expect(create.before_json).toBeNull();
    expect(create.after_json.name).toBe("Before");
    expect(update.before_json.name).toBe("Before");
    expect(update.after_json.name).toBe("After");
  });
});

describe("health", () => {
  test("/health is public", async () => {
    expect((await fetch(`${API_BASE}/health`)).status).toBe(200);
  });
});
