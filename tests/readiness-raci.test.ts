// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Readiness rules raci.<type>.accountable.required: every active open question,
// assumption and risk needs an active Accountable, or the project is blocked.
import { describe, test, expect, beforeAll } from "bun:test";
import { adminClient, buildProject, setupIntegrationFile, type BuiltProject, type TestClient } from "./helpers.ts";

let c: TestClient;
let p: BuiltProject;
let personId: number;

const validate = () => c.post(`/api/v1/projects/${p.projId}/validate`);
const raciFindings = (r: any) =>
  (r.findings as any[]).filter((f) => /^raci\.(open_question|assumption|risk)\.accountable\.required$/.test(f.rule));

beforeAll(async () => {
  await setupIntegrationFile();
  c = await adminClient();
  p = await buildProject(c, "RACI readiness");
  personId = (await c.post(`/api/v1/projects/${p.projId}/people`, { fullName: "Olga Owner" })).id;
});

describe("readiness: Accountable on open questions, assumptions and risks", () => {
  test("each item without an Accountable is an error until one is assigned; archived items are ignored", async () => {
    const oq = await c.post(`/api/v1/projects/${p.projId}/open-questions`, { question: "Who owns the CRM sandbox?" });
    const as = await c.post(`/api/v1/projects/${p.projId}/assumptions`, { statement: "Billing API stays on v2" });
    const rk = await c.post(`/api/v1/projects/${p.projId}/risks`, { description: "Vendor rate limit too low", likelihood: "high" });
    const gone = await c.post(`/api/v1/projects/${p.projId}/risks`, { description: "Archived risk" });
    await c.post(`/api/v1/projects/${p.projId}/risks/${gone.id}/archive`);

    let r = await validate();
    expect(r.status).toBe("blocked");
    const found = raciFindings(r).map((f) => `${f.rule}:${f.entityId}:${f.severity}`).sort();
    expect(found).toEqual([
      `raci.assumption.accountable.required:${as.id}:error`,
      `raci.open_question.accountable.required:${oq.id}:error`,
      `raci.risk.accountable.required:${rk.id}:error`,
    ].sort());
    expect(raciFindings(r).find((f) => f.entityId === oq.id).message).toBe("open question has no Accountable person: Who owns the CRM sandbox?");

    // A Responsible is not enough; an Accountable clears the finding.
    await c.post(`/api/v1/projects/${p.projId}/raci`, { workItemType: "risk", workItemId: rk.id, role: "R", personId });
    expect(raciFindings(await validate()).some((f) => f.entityId === rk.id && f.entityType === "risk")).toBe(true);
    for (const [type, id] of [["open_question", oq.id], ["assumption", as.id], ["risk", rk.id]] as const) {
      await c.post(`/api/v1/projects/${p.projId}/raci`, { workItemType: type, workItemId: id, role: "A", personId });
    }
    r = await validate();
    expect(raciFindings(r)).toEqual([]);
    // The project-level rules do not affect flow readiness.
    expect(r.flows.every((f: any) => f.reasons.every((x: string) => !x.includes("Accountable")))).toBe(true);
  });
});
