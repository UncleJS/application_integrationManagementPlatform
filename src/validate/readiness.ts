// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../db/client.ts";
import { NotFoundError, ValidationError } from "../shared/errors.ts";

export type Finding = {
  severity: "error" | "warning";
  entityType: string;
  entityId?: number;
  entityRef?: string;          // human-friendly e.g. "SYS-A.E1"
  rule: string;
  message: string;
};

export interface ReadinessReport {
  projectId: number;
  status: "ready" | "warnings" | "blocked";
  findings: Finding[];
  counts: { errors: number; warnings: number };
  flows: Array<{ flowId: number; flowStableId: string; ready: boolean; reasons: string[] }>;
}

interface ProjectRow extends RowDataPacket { id: number; stable_id: string; name: string; status: string; }

export async function runReadinessCheck(projectId: number): Promise<ReadinessReport> {
  const [pRows] = await rawPool.query<ProjectRow[]>(
    "SELECT id, stable_id, name, status FROM project WHERE id = ?", [projectId],
  );
  if (!pRows[0]) throw new NotFoundError(`project #${projectId}`);

  const findings: Finding[] = [];

  // ── systems: at least 2 active systems per project ────────────────────
  const [sysRows] = await rawPool.query<RowDataPacket[]>(
    "SELECT id, stable_id, name, role, base_url, auth_method FROM `system` WHERE project_id = ? AND archived_at_UTC IS NULL", [projectId],
  );
  if (sysRows.length < 2) {
    findings.push({
      severity: "error", entityType: "project", entityId: projectId,
      rule: "project.systems.min2",
      message: `project ${pRows[0].stable_id} needs ≥2 active systems; has ${sysRows.length}`,
    });
  }
  for (const s of sysRows) {
    if (!s.base_url) findings.push({
      severity: "warning", entityType: "system", entityId: s.id as number, entityRef: String(s.stable_id),
      rule: "system.base_url.recommended",
      message: `system ${s.stable_id} has no base_url`,
    });
    if (!s.auth_method) findings.push({
      severity: "warning", entityType: "system", entityId: s.id as number, entityRef: String(s.stable_id),
      rule: "system.auth_method.recommended",
      message: `system ${s.stable_id} has no auth_method`,
    });
  }

  // ── endpoints: every system should have ≥1 endpoint ───────────────────
  const sysIds = sysRows.map((r) => r.id as number);
  if (sysIds.length > 0) {
    const [epRows] = await rawPool.query<RowDataPacket[]>(
      `SELECT system_id, COUNT(*) AS n FROM endpoint WHERE system_id IN (${sysIds.map(() => "?").join(",")}) AND archived_at_UTC IS NULL GROUP BY system_id`,
      sysIds,
    );
    const countBySys = new Map<number, number>(epRows.map((r) => [Number(r.system_id), Number(r.n)]));
    for (const s of sysRows) {
      if ((countBySys.get(s.id as number) ?? 0) === 0) {
        findings.push({
          severity: "error", entityType: "system", entityId: s.id as number, entityRef: String(s.stable_id),
          rule: "system.endpoints.min1",
          message: `system ${s.stable_id} has no endpoints`,
        });
      }
    }
  }

  // ── connections: source & dest endpoints exist + active ───────────────
  const [connRows] = await rawPool.query<RowDataPacket[]>(
    `SELECT c.id, c.stable_id, c.source_endpoint_id, c.dest_endpoint_id, c.direction,
            se.archived_at_UTC AS se_arch, de.archived_at_UTC AS de_arch
       FROM connection c
       LEFT JOIN endpoint se ON se.id = c.source_endpoint_id
       LEFT JOIN endpoint de ON de.id = c.dest_endpoint_id
      WHERE c.project_id = ? AND c.archived_at_UTC IS NULL`, [projectId],
  );
  for (const c of connRows) {
    if (c.se_arch != null) findings.push({
      severity: "error", entityType: "connection", entityId: c.id as number, entityRef: String(c.stable_id),
      rule: "connection.source_endpoint.active",
      message: `connection ${c.stable_id} references archived source endpoint`,
    });
    if (c.de_arch != null) findings.push({
      severity: "error", entityType: "connection", entityId: c.id as number, entityRef: String(c.stable_id),
      rule: "connection.dest_endpoint.active",
      message: `connection ${c.stable_id} references archived destination endpoint`,
    });
  }

  // ── mappings: endpoints exist; field rules cover required fields ──────
  const [mapRows] = await rawPool.query<RowDataPacket[]>(
    `SELECT m.id, m.stable_id, m.entity, m.source_endpoint_id, m.target_endpoint_id, m.unique_key_strategy, m.source_unique_field
       FROM data_mapping m WHERE m.project_id = ? AND m.archived_at_UTC IS NULL`, [projectId],
  );
  for (const m of mapRows) {
    if (m.unique_key_strategy === "source_field" && !m.source_unique_field) {
      findings.push({
        severity: "error", entityType: "data_mapping", entityId: m.id as number, entityRef: String(m.stable_id),
        rule: "mapping.unique_key.source_field.required",
        message: `mapping ${m.stable_id} uses source_field unique-key strategy but has no source_unique_field`,
      });
    }
  }

  // ── system_of_record: each shared entity in mappings has an SoR ───────
  if (mapRows.length > 0) {
    const entities = new Set(mapRows.map((m) => String(m.entity)));
    const [sorRows] = await rawPool.query<RowDataPacket[]>(
      "SELECT entity FROM system_of_record WHERE project_id = ? AND archived_at_UTC IS NULL", [projectId],
    );
    const sorEntities = new Set(sorRows.map((r) => String(r.entity)));
    for (const e of entities) {
      if (!sorEntities.has(e)) findings.push({
        severity: "error", entityType: "system_of_record",
        rule: "sor.entity.required",
        message: `entity '${e}' has a mapping but no system_of_record entry`,
      });
    }
  }

  // ── flows: each flow must have ≥1 mapping and ≥1 connection ───────────
  const [flowRows] = await rawPool.query<RowDataPacket[]>(
    "SELECT id, stable_id, name, trigger_type, trigger_cron, trigger_endpoint_id FROM flow WHERE project_id = ? AND archived_at_UTC IS NULL", [projectId],
  );
  const flowReadiness: Array<{ flowId: number; flowStableId: string; ready: boolean; reasons: string[] }> = [];
  for (const f of flowRows) {
    const reasons: string[] = [];
    const [linkMap] = await rawPool.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM flow_mapping WHERE flow_id = ? AND archived_at_UTC IS NULL", [f.id],
    );
    const [linkConn] = await rawPool.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM flow_connection WHERE flow_id = ? AND archived_at_UTC IS NULL", [f.id],
    );
    if (Number(linkMap[0]?.n ?? 0) === 0) reasons.push("flow has no mappings");
    if (Number(linkConn[0]?.n ?? 0) === 0) reasons.push("flow has no connections");
    if (f.trigger_type === "schedule" && !f.trigger_cron) reasons.push("schedule trigger requires trigger_cron");
    if (f.trigger_type === "webhook" && !f.trigger_endpoint_id) reasons.push("webhook trigger requires trigger_endpoint_id");
    if (f.trigger_type === "webhook" && f.trigger_endpoint_id) {
      const [epRows] = await rawPool.query<RowDataPacket[]>(
        "SELECT idempotency_key_jsonpath FROM endpoint WHERE id = ?", [f.trigger_endpoint_id],
      );
      if (!epRows[0]?.idempotency_key_jsonpath) {
        reasons.push("webhook flow requires idempotency_key_jsonpath on its trigger endpoint");
      }
    }
    if (reasons.length > 0) {
      for (const r of reasons) findings.push({
        severity: "error", entityType: "flow", entityId: f.id as number, entityRef: String(f.stable_id),
        rule: "flow.ready",
        message: `flow ${f.stable_id}: ${r}`,
      });
    }
    flowReadiness.push({ flowId: f.id as number, flowStableId: String(f.stable_id), ready: reasons.length === 0, reasons });
  }

  // ── RACI: every Approved project must have an Accountable on PROJECT ──
  if (pRows[0] && pRows[0].status === "approved") {
    const [racRows] = await rawPool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS n FROM raci_assignment
        WHERE work_item_type='project' AND work_item_id = ? AND role='A' AND archived_at_UTC IS NULL`, [projectId],
    );
    if (Number(racRows[0]?.n ?? 0) === 0) findings.push({
      severity: "error", entityType: "project", entityId: projectId,
      rule: "raci.project.accountable.required",
      message: "approved project must have an Accountable person",
    });
  }

  // ── RACI: every open question, assumption and risk needs an Accountable ──
  // Project-level findings only: they block the project status, not flow runs.
  const RACI_ITEMS: Array<{ type: string; table: string; textCol: string; label: string }> = [
    { type: "open_question", table: "open_question", textCol: "question", label: "open question" },
    { type: "assumption", table: "assumption", textCol: "statement", label: "assumption" },
    { type: "risk", table: "risk", textCol: "description", label: "risk" },
  ];
  for (const it of RACI_ITEMS) {
    const [rows] = await rawPool.query<RowDataPacket[]>(
      `SELECT t.id, t.${it.textCol} AS txt FROM ${it.table} t
        WHERE t.project_id = ? AND t.archived_at_UTC IS NULL
          AND NOT EXISTS (SELECT 1 FROM raci_assignment ra
                           WHERE ra.work_item_type = ? AND ra.work_item_id = t.id
                             AND ra.role = 'A' AND ra.archived_at_UTC IS NULL)
        ORDER BY t.id`, [projectId, it.type],
    );
    for (const r of rows) {
      const line = String(r.txt ?? "").split("\n")[0]!.trim();
      const short = line.length > 80 ? `${line.slice(0, 79)}…` : line;
      findings.push({
        severity: "error", entityType: it.type, entityId: r.id as number, entityRef: short,
        rule: `raci.${it.type}.accountable.required`,
        message: `${it.label} has no Accountable person: ${short}`,
      });
    }
  }

  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.filter((f) => f.severity === "warning").length;
  const status: ReadinessReport["status"] = errors > 0 ? "blocked" : warnings > 0 ? "warnings" : "ready";

  return { projectId, status, findings, counts: { errors, warnings }, flows: flowReadiness };
}

export async function assertFlowReady(flowId: number): Promise<void> {
  const [rows] = await rawPool.query<RowDataPacket[]>("SELECT project_id, stable_id FROM flow WHERE id = ?", [flowId]);
  if (!rows[0]) throw new NotFoundError(`flow #${flowId}`);
  const projectId = rows[0].project_id as number;
  const report = await runReadinessCheck(projectId);
  const fr = report.flows.find((f) => f.flowId === flowId);
  if (!fr || !fr.ready) {
    const reasons = fr ? fr.reasons.join("; ") : "flow not found in readiness report";
    throw new ValidationError(`flow ${rows[0].stable_id} is not ready: ${reasons}`, { reasons: fr?.reasons ?? [] });
  }
}
