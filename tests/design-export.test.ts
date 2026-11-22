// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// GET /projects/:id/export.pdf — the full design as a PDF (issue 8), plus the
// load → model steps called directly (archived records are left out).
import { describe, test, expect, beforeAll } from "bun:test";
import {
  API_BASE, adminClient, buildProject, clientFor, createUser, setupIntegrationFile, USER_PASSWORD,
  TestClient, type BuiltProject,
} from "./helpers.ts";
import { loadDesign } from "../src/api/export/load.ts";
import { buildDocument } from "../src/api/export/model.ts";
import type { Block } from "../src/api/export/types.ts";

let admin: TestClient;
let p: BuiltProject;

// Raw fetch with the client's session cookie: TestClient.call reads the body as text.
async function fetchPdf(c: TestClient, projectId: number): Promise<Response> {
  return fetch(`${API_BASE}/api/v1/projects/${projectId}/export.pdf`, {
    headers: c.cookie ? { cookie: c.cookie } : {},
  });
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
    expect(Number((await viewer.get(`/api/v1/projects/${p.projId}`)).can_export_pdf)).toBe(0);
    expect(Number((await admin.get(`/api/v1/projects/${p.projId}`)).can_export_pdf)).toBe(1);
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
      expect(Number((await c.get(`/api/v1/projects/${p.projId}`)).can_export_pdf)).toBe(allowed ? 1 : 0);
      if (allowed) {
        // Archiving the role takes the right away again.
        await admin.post(`/api/v1/projects/${p.projId}/project-people/${pp.id}/archive`);
        expect((await fetchPdf(c, p.projId)).status).toBe(403);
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
  });

  test("unauthenticated request is refused", async () => {
    expect((await fetchPdf(new TestClient(), p.projId)).status).toBe(401);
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
