// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// GET /projects/:id/export.pdf — the project's full design as a printable PDF
// (issue 8), built server-side: loadDesign → buildDocument → renderPdf.
// Restricted to admins and the project's Product owner / Project manager /
// Integration developer people (issue 9).
import { Elysia } from "elysia";
import type { RowDataPacket } from "mysql2/promise";
import { rawPool } from "../../db/client.ts";
import { authPlugin, requireProjectExport } from "../auth.ts";
import { projectIdParams } from "../pagination.ts";
import { loadDesign } from "../export/load.ts";
import { buildDocument } from "../export/model.ts";
import { renderPdf } from "../export/render.ts";

/** `<stable_id>-design-<yyyy-MM-dd>.pdf`, date in UTC, safe for any filesystem. */
export function exportFileName(stableId: string, now: Date): string {
  const safe = stableId.replace(/[^A-Za-z0-9_-]+/g, "_") || "project";
  return `${safe}-design-${now.toISOString().slice(0, 10)}.pdf`;
}

export const designExportRoutes = new Elysia({ name: "design-export" })
  .use(authPlugin())
  .get("/projects/:projectId/export.pdf", async ({ params, actor }) => {
    await requireProjectExport(actor, params.projectId);
    const now = new Date();
    const [rows] = await rawPool.query<RowDataPacket[]>("SELECT stable_id FROM project WHERE id = ?", [params.projectId]);
    const stableId = String(rows[0]?.stable_id ?? `project-${params.projectId}`);
    const design = await loadDesign(params.projectId);
    const bytes = await renderPdf(buildDocument(design, now));
    return new Response(bytes, {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="${exportFileName(stableId, now)}"`,
        "cache-control": "no-store",
      },
    });
  }, {
    params: projectIdParams,
    detail: { tags: ["projects"], summary: "Full project design as a printable PDF (admins and Product owner / Project manager / Integration developer only)" },
  });
