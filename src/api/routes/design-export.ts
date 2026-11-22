// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// The project's full design as a download, built server-side from the
// current, active records:
//   GET /projects/:id/export.pdf   printable PDF (issue 8): loadDesign → buildDocument → renderPdf
//   GET /projects/:id/export.json  stable, id-free data model: loadDesign → serializeDesign
//   GET /projects/:id/export.yaml  the same model as YAML (Bun.YAML)
// Restricted to admins and the project's Product owner / Project manager /
// Integration developer people (issue 9).
import { Elysia } from "elysia";
import { db } from "../../db/client.ts";
import { authPlugin, requireProjectExport } from "../auth.ts";
import { projectIdParams } from "../pagination.ts";
import { loadDesign } from "../export/load.ts";
import { buildDocument } from "../export/model.ts";
import { renderPdf } from "../export/render.ts";
import { serializeDesign, toJson, toYaml } from "../export/serialize.ts";
import type { Actor } from "../../repo/context.ts";

/** `<stable_id>-design-<yyyy-MM-dd>.<ext>`, date in UTC, safe for any filesystem. */
export function exportFileName(stableId: string, now: Date, ext = "pdf"): string {
  const safe = stableId.replace(/[^A-Za-z0-9_-]+/g, "_") || "project";
  return `${safe}-design-${now.toISOString().slice(0, 10)}.${ext}`;
}

const ACCESS = "admins and Product owner / Project manager / Integration developer only";

/** Checks export access, then builds the body and returns it as an attachment. */
async function exportResponse(
  actor: Actor, projectId: number, ext: string, contentType: string,
  build: (projectId: number, now: Date) => Promise<BodyInit>,
): Promise<Response> {
  await requireProjectExport(actor, projectId);
  const now = new Date();
  const rows = await db.query("SELECT stable_id FROM project WHERE id = ?", [projectId]);
  const stableId = String(rows[0]?.stable_id ?? `project-${projectId}`);
  const body = await build(projectId, now);
  return new Response(body, {
    headers: {
      "content-type": contentType,
      "content-disposition": `attachment; filename="${exportFileName(stableId, now, ext)}"`,
      "cache-control": "no-store",
    },
  });
}

export const designExportRoutes = new Elysia({ name: "design-export" })
  .use(authPlugin())
  .get("/projects/:projectId/export.pdf", ({ params, actor }) =>
    exportResponse(actor, params.projectId, "pdf", "application/pdf",
      async (id, now) => renderPdf(buildDocument(await loadDesign(id), now))), {
    params: projectIdParams,
    detail: { tags: ["projects"], summary: `Full project design as a printable PDF (${ACCESS})` },
  })
  .get("/projects/:projectId/export.json", ({ params, actor }) =>
    exportResponse(actor, params.projectId, "json", "application/json; charset=utf-8",
      async (id, now) => toJson(serializeDesign(await loadDesign(id), now))), {
    params: projectIdParams,
    detail: { tags: ["projects"], summary: `Full project design as a stable, id-free JSON model (${ACCESS})` },
  })
  .get("/projects/:projectId/export.yaml", ({ params, actor }) =>
    exportResponse(actor, params.projectId, "yaml", "application/yaml; charset=utf-8",
      async (id, now) => toYaml(serializeDesign(await loadDesign(id), now))), {
    params: projectIdParams,
    detail: { tags: ["projects"], summary: `Full project design as YAML (same model as export.json; ${ACCESS})` },
  });
