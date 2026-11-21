// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { describe, test, expect, beforeAll } from "bun:test";
import { adminClient, buildProject, q, setupIntegrationFile, TestClient, type BuiltProject } from "./helpers.ts";
import { isHostname, isIp } from "../src/shared/net.ts";

describe("isIp / isHostname", () => {
  test("IPs", () => {
    for (const ok of ["10.0.0.1", "0.0.0.0", "255.255.255.255", "::1", "2001:db8::1", "fe80::1:2:3:4"]) expect({ ok, v: isIp(ok) }).toEqual({ ok, v: true });
    for (const bad of ["999.1.1.1", "10.0.0", "10.0.0.1/24", "[::1]", "abc", "1.2.3.4 ", ""]) expect({ bad, v: isIp(bad) }).toEqual({ bad, v: false });
  });
  test("hostnames", () => {
    for (const ok of ["localhost", "crm.acme.internal", "imp-stub-crm", "a.b.c.", "10.0.0.1", "x".repeat(63)]) expect({ ok, v: isHostname(ok) }).toEqual({ ok, v: true });
    for (const bad of ["not_a_host!", "-lead.example", "trail-.example", "a..b", "x".repeat(64), "host:443", "http://x", ""]) expect({ bad, v: isHostname(bad) }).toEqual({ bad, v: false });
  });
});

let c: TestClient;
let p: BuiltProject;
beforeAll(async () => {
  await setupIntegrationFile();
  c = await adminClient();
  p = await buildProject(c, "Network fields");
});

describe("system hostname / IP", () => {
  test("create, patch, clear; audit snapshot carries the columns", async () => {
    const s = await c.post(`/api/v1/projects/${p.projId}/systems`, { name: "Net sys", hostname: "erp.acme.internal", ipAddress: "10.1.2.3" });
    expect(s.hostname).toBe("erp.acme.internal");
    expect(s.ip_address).toBe("10.1.2.3");

    const v6 = await c.patch(`/api/v1/systems/${s.id}`, { ipAddress: "2001:db8::10" });
    expect(v6.ip_address).toBe("2001:db8::10");
    expect(v6.hostname).toBe("erp.acme.internal");

    const cleared = await c.patch(`/api/v1/systems/${s.id}`, { hostname: null });
    expect(cleared.hostname).toBeNull();

    const audit = await q("SELECT after_json FROM audit_entry WHERE entity_type = 'system' AND entity_id = ? AND action = 'create'", [s.id]);
    const after = typeof audit[0]!.after_json === "string" ? JSON.parse(audit[0]!.after_json) : audit[0]!.after_json;
    expect(after.ip_address).toBe("10.1.2.3");
    expect(after.hostname).toBe("erp.acme.internal");
  });

  test("bad values → 422", async () => {
    const bad = [{ ipAddress: "999.1.1.1" }, { ipAddress: "10.0.0.1/24" }, { hostname: "not_a_host!" }];
    for (const b of bad) {
      const r = await c.call("POST", `/api/v1/projects/${p.projId}/systems`, { name: "Bad", ...b });
      expect({ b, status: r.status }).toEqual({ b, status: 422 });
    }
    expect((await c.call("POST", `/api/v1/projects/${p.projId}/systems`, { name: "Long", ipAddress: "1".repeat(46) })).status).toBe(422);
    expect((await c.call("PATCH", `/api/v1/systems/${p.sysA.id}`, { ipAddress: "nope" })).status).toBe(422);
  });
});

describe("connection source / dest IP", () => {
  test("create + patch round-trip", async () => {
    const conn = await c.post(`/api/v1/projects/${p.projId}/connections`, {
      name: "Net conn", sourceEndpointId: p.epA.id, destEndpointId: p.epB.id, direction: "outbound",
      sourceHost: "crm.acme.internal", sourceIp: "10.0.0.1", sourceCidr: "10.0.0.0/24",
      destHost: "billing.acme.internal", destIp: "fd00::2",
    });
    expect(conn.source_ip).toBe("10.0.0.1");
    expect(conn.dest_ip).toBe("fd00::2");
    expect(conn.source_cidr).toBe("10.0.0.0/24");

    const patched = await c.patch(`/api/v1/connections/${conn.id}`, { destIp: "10.0.0.2", sourceIp: null });
    expect(patched.dest_ip).toBe("10.0.0.2");
    expect(patched.source_ip).toBeNull();
  });

  test("bad values → 422", async () => {
    const base = { name: "Bad conn", sourceEndpointId: p.epA.id, destEndpointId: p.epB.id, direction: "outbound" };
    for (const b of [{ sourceIp: "300.0.0.1" }, { destIp: "x" }, { sourceHost: "bad host" }, { destHost: "a..b" }]) {
      const r = await c.call("POST", `/api/v1/projects/${p.projId}/connections`, { ...base, ...b });
      expect({ b, status: r.status }).toEqual({ b, status: 422 });
    }
    expect((await c.call("PATCH", `/api/v1/connections/${p.conn.id}`, { destIp: "1.2.3" })).status).toBe(422);
  });

  test("env overlay accepts and validates IPs", async () => {
    const envs = await c.get<any[]>(`/api/v1/projects/${p.projId}/environments`);
    const env = envs[0]!;
    const ov = await c.post(`/api/v1/connections/${p.conn.id}/overlays`, { environmentId: env.id, sourceIp: "10.9.9.9", destIp: "::1" });
    expect(ov.source_ip).toBe("10.9.9.9");
    expect(ov.dest_ip).toBe("::1");
    const r = await c.call("POST", `/api/v1/connections/${p.conn.id}/overlays`, { environmentId: env.id, sourceIp: "bad" });
    expect(r.status).toBe(422);
  });
});
