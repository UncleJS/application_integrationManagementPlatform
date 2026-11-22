// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// GET /projects/:id/export.pdf|.json|.yaml — the full design as a PDF (issue 8)
// and as a stable, id-free data model, plus the load → model / serialize steps
// called directly (archived records are left out).
import { describe, test, expect, beforeAll } from "bun:test";
import {
  API_BASE, adminClient, buildProject, clientFor, createUser, setupIntegrationFile, USER_PASSWORD,
  TestClient, type BuiltProject,
} from "./helpers.ts";
import { loadDesign } from "../src/api/export/load.ts";
import { buildDocument } from "../src/api/export/model.ts";
import { serializeDesign } from "../src/api/export/serialize.ts";
import type { Block } from "../src/api/export/types.ts";

let admin: TestClient;
let p: BuiltProject;

// Raw fetch with the client's session cookie: TestClient.call reads the body as text.
async function fetchExport(c: TestClient, projectId: number, ext: "pdf" | "json" | "yaml"): Promise<Response> {
  return fetch(`${API_BASE}/api/v1/projects/${projectId}/export.${ext}`, {
    headers: c.cookie ? { cookie: c.cookie } : {},
  });
}
const fetchPdf = (c: TestClient, projectId: number) => fetchExport(c, projectId, "pdf");
const DATA_FORMATS = ["json", "yaml"] as const;

/** Paths of keys that look like internal ids: `id`, or `*_id` holding a number (stable_id is a string). */
function idKeys(v: unknown, path = "$"): string[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => idKeys(x, `${path}[${i}]`));
  if (v == null || typeof v !== "object") return [];
  return Object.entries(v as Record<string, unknown>).flatMap(([k, x]) => [
    ...(k === "id" || (/_id$/.test(k) && (typeof x === "number" || k !== "stable_id")) ? [`${path}.${k}`] : []),
    ...idKeys(x, `${path}.${k}`),
  ]);
}

function blockText(b: Block): string {
  switch (b.kind) {
    case "heading":
    case "paragraph": return b.text;
    case "fields": return b.rows.map((r) => `${r.label} ${r.value ?? ""}`).join("\n");
    case "table": return [b.columns.join(" "), ...b.rows.map((r) => r.map((c) => c ?? "").join(" "))].join("\n");
  }
}

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  p = await buildProject(admin, "Design export");
});

describe("design export PDF", () => {
  test("returns a PDF download named after the project", async () => {
    const r = await fetchPdf(admin, p.projId);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("application/pdf");
    const project = await admin.get(`/api/v1/projects/${p.projId}`);
    const disposition = r.headers.get("content-disposition") ?? "";
    expect(disposition).toMatch(/^attachment; filename="[A-Za-z0-9_-]+-design-\d{4}-\d{2}-\d{2}\.pdf"$/);
    expect(disposition).toContain(`${String(project.stable_id).replace(/[^A-Za-z0-9_-]+/g, "_")}-design-`);
    const bytes = new Uint8Array(await r.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(1000);
  });

  test("a member without an export role gets 403; a non-member gets 404", async () => {
    await createUser("export-viewer@test.local", "viewer");
    await createUser("export-editor@test.local", "editor");
    await createUser("export-outsider@test.local", "viewer");
    await admin.post(`/api/v1/projects/${p.projId}/members`, { email: "export-viewer@test.local", role: "viewer" });
    await admin.post(`/api/v1/projects/${p.projId}/members`, { email: "export-editor@test.local", role: "editor" });
    const viewer = await clientFor("export-viewer@test.local", USER_PASSWORD);
    const editor = await clientFor("export-editor@test.local", USER_PASSWORD);
    const outsider = await clientFor("export-outsider@test.local", USER_PASSWORD);
    expect((await fetchPdf(viewer, p.projId)).status).toBe(403);
    expect((await fetchPdf(editor, p.projId)).status).toBe(403);
    expect((await fetchPdf(outsider, p.projId)).status).toBe(404);
    for (const ext of DATA_FORMATS) {
      expect((await fetchExport(viewer, p.projId, ext)).status).toBe(403);
      expect((await fetchExport(editor, p.projId, ext)).status).toBe(403);
      expect((await fetchExport(outsider, p.projId, ext)).status).toBe(404);
    }
    expect((await viewer.get(`/api/v1/projects/${p.projId}`)).can_export).toBe(false);
    expect((await admin.get(`/api/v1/projects/${p.projId}`)).can_export).toBe(true);
  });

  test("Product owner, Project manager and Integration developer may export; other person roles may not", async () => {
    for (const role of ["product_owner", "project_manager", "integration_developer", "tester"]) {
      const email = `export-${role}@test.local`;
      const userId = await createUser(email, "viewer");
      await admin.post(`/api/v1/projects/${p.projId}/members`, { email, role: "viewer" });
      const { personId } = await admin.post(`/api/v1/projects/${p.projId}/people/members`, { userId });
      const pp = await admin.post(`/api/v1/projects/${p.projId}/project-people`, { personId, role });
      const c = await clientFor(email, USER_PASSWORD);
      const allowed = role !== "tester";
      expect((await fetchPdf(c, p.projId)).status).toBe(allowed ? 200 : 403);
      for (const ext of DATA_FORMATS) expect((await fetchExport(c, p.projId, ext)).status).toBe(allowed ? 200 : 403);
      expect((await c.get(`/api/v1/projects/${p.projId}`)).can_export).toBe(allowed);
      if (allowed) {
        // Archiving the role takes the right away again.
        await admin.post(`/api/v1/projects/${p.projId}/project-people/${pp.id}/archive`);
        expect((await fetchPdf(c, p.projId)).status).toBe(403);
        expect((await fetchExport(c, p.projId, "json")).status).toBe(403);
      }
    }
  });

  test("the role must be on this project", async () => {
    const other = await buildProject(admin, "Design export other");
    const email = "export-elsewhere@test.local";
    const userId = await createUser(email, "viewer");
    await admin.post(`/api/v1/projects/${p.projId}/members`, { email, role: "viewer" });
    const { personId } = await admin.post(`/api/v1/projects/${other.projId}/people/members`, { userId });
    await admin.post(`/api/v1/projects/${other.projId}/project-people`, { personId, role: "project_manager" });
    const c = await clientFor(email, USER_PASSWORD);
    expect((await fetchPdf(c, p.projId)).status).toBe(403);
    for (const ext of DATA_FORMATS) expect((await fetchExport(c, p.projId, ext)).status).toBe(403);
  });

  test("unauthenticated request is refused", async () => {
    expect((await fetchPdf(new TestClient(), p.projId)).status).toBe(401);
    for (const ext of DATA_FORMATS) expect((await fetchExport(new TestClient(), p.projId, ext)).status).toBe(401);
  });

  test("archived records are left out of the document", async () => {
    const kept = await admin.post(`/api/v1/projects/${p.projId}/systems`, { name: "Kept Export Zebra", baseUrl: "http://kept.invalid" });
    const gone = await admin.post(`/api/v1/projects/${p.projId}/systems`, { name: "Archived Export Yak", baseUrl: "http://gone.invalid" });
    await admin.post(`/api/v1/systems/${gone.id}/archive`);
    expect(kept.id).toBeGreaterThan(0);

    const model = buildDocument(await loadDesign(p.projId), new Date("2026-11-08T14:05:09Z"));
    const text = model.blocks.map(blockText).join("\n");
    expect(text).toContain("Kept Export Zebra");
    expect(text).toContain("CRM");
    expect(text).not.toContain("Archived Export Yak");
    expect(text).not.toContain("gone.invalid");

    // The rendered PDF still builds after the archive.
    expect((await fetchPdf(admin, p.projId)).status).toBe(200);
  });
});

describe("design export JSON / YAML", () => {
  test.each([
    ["json", "application/json"],
    ["yaml", "application/yaml"],
  ] as const)("export.%s is a %s download named after the project", async (ext, type) => {
    const r = await fetchExport(admin, p.projId, ext);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe(`${type}; charset=utf-8`);
    const project = await admin.get(`/api/v1/projects/${p.projId}`);
    const disposition = r.headers.get("content-disposition") ?? "";
    expect(disposition).toMatch(new RegExp(`^attachment; filename="[A-Za-z0-9_-]+-design-\\d{4}-\\d{2}-\\d{2}\\.${ext}"$`));
    expect(disposition).toContain(`${String(project.stable_id).replace(/[^A-Za-z0-9_-]+/g, "_")}-design-`);
    const body = await r.text();
    const model = ext === "json" ? JSON.parse(body) : Bun.YAML.parse(body);
    expect(model.formatVersion).toBe(1);
    expect(model.exportedAt_UTC).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(model.project.stable_id).toBe(project.stable_id);
    expect(model.project.name).toBe(project.name);
  });

  test("the model has no internal ids, nests children and uses ISO-8601 Z timestamps", async () => {
    const model = serializeDesign(await loadDesign(p.projId), new Date("2026-11-08T14:05:09Z"));
    expect(model.exportedAt_UTC).toBe("2026-11-08T14:05:09.000Z");
    expect(idKeys(model)).toEqual([]);
    expect(String(model.project.created_at_UTC)).toMatch(/Z$/);
    const systems = model.systems as Record<string, any>[];
    expect(systems.length).toBeGreaterThan(0);
    for (const s of systems) {
      expect(Array.isArray(s.endpoints)).toBe(true);
      expect(Array.isArray(s.people)).toBe(true);
      expect(s.sandbox_available === null || typeof s.sandbox_available === "boolean").toBe(true);
    }
    for (const m of model.mappings as Record<string, any>[]) expect(Array.isArray(m.field_rules)).toBe(true);
    // Every timestamp-like value is ISO-8601 with Z (no Date objects, no local formats).
    const stamps: unknown[] = [];
    const walk = (v: unknown) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
        if (/_UTC$/.test(k) && x != null) stamps.push(x);
        walk(x);
      }
    };
    walk(model);
    for (const t of stamps) expect(String(t)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
  });

  test("the HTTP JSON has no internal ids, and the YAML parses back to the same object", async () => {
    const json = await (await fetchExport(admin, p.projId, "json")).json();
    expect(idKeys(json)).toEqual([]);
    const yaml = Bun.YAML.parse(await (await fetchExport(admin, p.projId, "yaml")).text()) as Record<string, unknown>;
    // The two requests have their own export time; everything else must match.
    expect({ ...yaml, exportedAt_UTC: null }).toEqual({ ...json, exportedAt_UTC: null });
  });

  test("the same design serializes to the same text (fixed key and row order)", async () => {
    const now = new Date("2026-11-08T14:05:09Z");
    const a = JSON.stringify(serializeDesign(await loadDesign(p.projId), now));
    const b = JSON.stringify(serializeDesign(await loadDesign(p.projId), now));
    expect(a).toBe(b);
  });

  test("archived records are left out of the JSON and YAML", async () => {
    await admin.post(`/api/v1/projects/${p.projId}/systems`, { name: "Kept Data Export Zebra", baseUrl: "http://kept-data.invalid" });
    const gone = await admin.post(`/api/v1/projects/${p.projId}/systems`, { name: "Archived Data Export Yak", baseUrl: "http://gone-data.invalid" });
    await admin.post(`/api/v1/systems/${gone.id}/archive`);
    for (const ext of DATA_FORMATS) {
      const body = await (await fetchExport(admin, p.projId, ext)).text();
      expect(body).toContain("Kept Data Export Zebra");
      expect(body).not.toContain("Archived Data Export Yak");
      expect(body).not.toContain("gone-data.invalid");
    }
  });
});
