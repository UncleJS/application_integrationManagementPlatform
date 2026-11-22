// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
//
// Completeness check: reads the design of one project and lists what is still
// missing or inconsistent. It never calls a designed system, never resolves a
// secret and never reads process.env; it only looks at the documented rows.
// Only active rows (archived_at_UTC IS NULL) count.
import { db, type Row } from "../db/client.ts";
import { NotFoundError } from "../shared/errors.ts";

export type Finding = {
  severity: "error" | "warning";
  entityType: string;
  entityId?: number;
  entityRef?: string;          // human-friendly e.g. "SYS-A.E1"
  rule: string;
  message: string;
};

export interface FlowCompleteness {
  flowId: number;
  flowStableId: string;
  complete: boolean;           // no error-level finding for this flow
  reasons: string[];           // the error-level reasons (warnings are only in findings)
}

export interface CompletenessReport {
  projectId: number;
  status: "complete" | "warnings" | "incomplete";
  findings: Finding[];
  counts: { errors: number; warnings: number };
  flows: FlowCompleteness[];
}

// Same rule as the credential-location API (src/api/routes/entities.ts): a
// documented credential may only name an IMP_SYS_* environment variable.
const CREDENTIAL_ENV_VAR_RE = /^IMP_SYS_[A-Z0-9_]+$/;

interface ProjectRow { id: number; stable_id: string; name: string; status: string; }

interface EndpointInfo {
  id: number; label: string; mechanism: string; auth: string | null; active: boolean;
}

interface CredentialRow { id: number; store_location: string; env_var_name: string | null; }

export async function runCompletenessCheck(projectId: number): Promise<CompletenessReport> {
  const pRows = await db.query<ProjectRow>(
    "SELECT id, stable_id, name, status FROM project WHERE id = ?", [projectId],
  );
  if (!pRows[0]) throw new NotFoundError(`project #${projectId}`);

  const findings: Finding[] = [];

  // ── systems: at least 2 active systems per project ────────────────────
  const sysRows = await db.query<Row>(
    "SELECT id, stable_id, name, role, base_url, auth_method FROM \"system\" WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY id", [projectId],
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
    const epRows = await db.query<Row>(
      `SELECT system_id, COUNT(*)::int AS n FROM endpoint WHERE system_id IN (?) AND archived_at_UTC IS NULL GROUP BY system_id ORDER BY system_id`,
      [sysIds],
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
  const connRows = await db.query<Row>(
    `SELECT c.id, c.stable_id, c.source_endpoint_id, c.dest_endpoint_id, c.direction,
            se.archived_at_UTC AS se_arch, de.archived_at_UTC AS de_arch
       FROM connection c
       LEFT JOIN endpoint se ON se.id = c.source_endpoint_id
       LEFT JOIN endpoint de ON de.id = c.dest_endpoint_id
      WHERE c.project_id = ? AND c.archived_at_UTC IS NULL ORDER BY c.id`, [projectId],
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
  const mapRows = await db.query<Row>(
    `SELECT m.id, m.stable_id, m.entity, m.source_endpoint_id, m.target_endpoint_id, m.unique_key_strategy, m.source_unique_field
       FROM data_mapping m WHERE m.project_id = ? AND m.archived_at_UTC IS NULL ORDER BY m.id`, [projectId],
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
    const entities = [...new Set(mapRows.map((m) => String(m.entity)))].sort();
    const sorRows = await db.query<Row>(
      "SELECT entity FROM system_of_record WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY id", [projectId],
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

  // ── flows ─────────────────────────────────────────────────────────────
  const flowRows = await db.query<Row>(
    "SELECT id, stable_id, name, trigger_type, trigger_cron, trigger_endpoint_id FROM flow WHERE project_id = ? AND archived_at_UTC IS NULL ORDER BY id", [projectId],
  );
  const flowResults: FlowCompleteness[] = [];
  for (const f of flowRows) {
    flowResults.push(await checkFlow(projectId, f, findings));
  }

  // ── RACI: every Approved project must have an Accountable on PROJECT ──
  if (pRows[0] && pRows[0].status === "approved") {
    const racRows = await db.query<Row>(
      `SELECT COUNT(*)::int AS n FROM raci_assignment
        WHERE work_item_type='project' AND work_item_id = ? AND role='A' AND archived_at_UTC IS NULL`, [projectId],
    );
    if (Number(racRows[0]?.n ?? 0) === 0) findings.push({
      severity: "error", entityType: "project", entityId: projectId,
      rule: "raci.project.accountable.required",
      message: "approved project must have an Accountable person",
    });
  }

  // ── RACI: every open question, assumption and risk needs an Accountable ──
  // Project-level findings only: they make the project incomplete, not a flow.
  const RACI_ITEMS: Array<{ type: string; table: string; textCol: string; label: string }> = [
    { type: "open_question", table: "open_question", textCol: "question", label: "open question" },
    { type: "assumption", table: "assumption", textCol: "statement", label: "assumption" },
    { type: "risk", table: "risk", textCol: "description", label: "risk" },
  ];
  for (const it of RACI_ITEMS) {
    const rows = await db.query<Row>(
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
  const status: CompletenessReport["status"] = errors > 0 ? "incomplete" : warnings > 0 ? "warnings" : "complete";

  return { projectId, status, findings, counts: { errors, warnings }, flows: flowResults };
}

// Per-flow rules:
//   flow.complete                 (error)   ≥1 mapping, ≥1 connection, trigger settings
//   flow.mapping.target.webhook   (error)   a webhook endpoint cannot be a mapping target
//   flow.credentials.documented   an endpoint whose auth needs a secret has an
//                                  active credential location (warning when
//                                  missing) with a valid IMP_SYS_* name (error)
//   flow.firewall.verified        (warning) every connection has a verified firewall rule
//   flow.raci.accountable         (warning) the flow has an Accountable person
async function checkFlow(projectId: number, f: Row, findings: Finding[]): Promise<FlowCompleteness> {
  const flowId = f.id as number;
  const flowSid = String(f.stable_id);
  const reasons: string[] = [];
  const add = (severity: Finding["severity"], rule: string, reason: string) => {
    findings.push({
      severity, entityType: "flow", entityId: flowId, entityRef: flowSid, rule,
      message: `flow ${flowSid}: ${reason}`,
    });
    if (severity === "error") reasons.push(reason);
  };

  // Active mappings and connections of the flow (link and record both active).
  const maps = await db.query<Row>(
    `SELECT m.id, m.stable_id, m.source_endpoint_id, m.target_endpoint_id
       FROM flow_mapping fm JOIN data_mapping m ON m.id = fm.mapping_id
      WHERE fm.flow_id = ? AND fm.archived_at_UTC IS NULL AND m.archived_at_UTC IS NULL
      ORDER BY fm.ordinal, fm.id`, [flowId],
  );
  const conns = await db.query<Row>(
    `SELECT c.id, c.stable_id, c.source_endpoint_id, c.dest_endpoint_id
       FROM flow_connection fc JOIN connection c ON c.id = fc.connection_id
      WHERE fc.flow_id = ? AND fc.archived_at_UTC IS NULL AND c.archived_at_UTC IS NULL
      ORDER BY fc.ordinal, fc.id`, [flowId],
  );

  // ── flow.complete: structure and trigger ──────────────────────────────
  const structural: string[] = [];
  if (maps.length === 0) structural.push("flow has no mappings");
  if (conns.length === 0) structural.push("flow has no connections");
  if (f.trigger_type === "schedule" && !f.trigger_cron) structural.push("schedule trigger requires trigger_cron");
  if (f.trigger_type === "webhook" && !f.trigger_endpoint_id) structural.push("webhook trigger requires trigger_endpoint_id");
  if (f.trigger_type === "webhook" && f.trigger_endpoint_id) {
    const epRows = await db.query<Row>(
      "SELECT idempotency_key_jsonpath FROM endpoint WHERE id = ?", [f.trigger_endpoint_id],
    );
    if (!epRows[0]?.idempotency_key_jsonpath) {
      structural.push("webhook flow requires idempotency_key_jsonpath on its trigger endpoint");
    }
  }
  for (const r of structural) add("error", "flow.complete", r);

  // Endpoint details (mechanism, effective auth) for every endpoint involved.
  const epIds = [...new Set([
    ...maps.flatMap((m) => [Number(m.source_endpoint_id), Number(m.target_endpoint_id)]),
    ...conns.flatMap((c) => [Number(c.source_endpoint_id), Number(c.dest_endpoint_id)]),
  ])].sort((a, b) => a - b);
  const endpoints = new Map<number, EndpointInfo>();
  if (epIds.length > 0) {
    const rows = await db.query<Row>(
      `SELECT e.id, e.stable_id_dotted, e.mechanism,
              COALESCE(NULLIF(e.auth_method_override, ''), s.auth_method) AS auth,
              (e.archived_at_UTC IS NULL AND s.archived_at_UTC IS NULL) AS active
         FROM endpoint e JOIN "system" s ON s.id = e.system_id
        WHERE e.id IN (?) ORDER BY e.id`, [epIds],
    );
    for (const r of rows) {
      endpoints.set(Number(r.id), {
        id: Number(r.id), label: String(r.stable_id_dotted), mechanism: String(r.mechanism),
        auth: (r.auth as string | null) ?? null, active: r.active === true,
      });
    }
  }
  const needsSecret = (e: EndpointInfo | undefined): e is EndpointInfo =>
    !!e && e.active && e.auth != null && e.auth !== "none";

  // ── flow.mapping.target.webhook ───────────────────────────────────────
  for (const m of maps) {
    const dst = endpoints.get(Number(m.target_endpoint_id));
    if (dst && dst.mechanism === "webhook") {
      add("error", "flow.mapping.target.webhook",
        `mapping ${m.stable_id}: target endpoint ${dst.label} is a webhook endpoint and cannot be a target`);
    }
  }

  // ── flow.credentials.documented ───────────────────────────────────────
  // The credential for an endpoint is resolved the way the old preflight did,
  // most specific first: (connection + endpoint), endpoint only, connection only.
  const checked = new Set<string>();
  const invalidReported = new Set<number>();
  const checkCredential = async (
    endpoint: EndpointInfo, connectionId: number | null, context: string,
  ) => {
    checked.add(`${connectionId ?? 0}:${endpoint.id}`);
    const cred = await resolveCredentialRow(projectId, connectionId, endpoint.id);
    if (!cred) {
      add("warning", "flow.credentials.documented",
        `${context}: endpoint ${endpoint.label} uses auth '${endpoint.auth}' but has no credential location`);
      return;
    }
    if (invalidReported.has(cred.id)) return;
    const bad = await invalidCredentialNames(cred);
    if (bad.length > 0) {
      invalidReported.add(cred.id);
      add("error", "flow.credentials.documented",
        `${context}: credential location #${cred.id} for endpoint ${endpoint.label} names ${bad.map((n) => `'${n}'`).join(", ")}, which must match ^IMP_SYS_[A-Z0-9_]+$`);
    }
  };

  for (const m of maps) {
    const srcId = Number(m.source_endpoint_id);
    const dstId = Number(m.target_endpoint_id);
    const src = endpoints.get(srcId);
    const dst = endpoints.get(dstId);
    const label = `mapping ${m.stable_id}`;
    // A webhook source authenticates with its webhook secret, not a credential location.
    if (needsSecret(src) && src.mechanism !== "webhook") {
      await checkCredential(src, flowConnectionFor(conns, srcId, dstId), label);
    }
    if (needsSecret(dst)) {
      await checkCredential(dst, flowConnectionFor(conns, dstId, srcId), label);
    }
  }
  for (const c of conns) {
    for (const epId of [Number(c.source_endpoint_id), Number(c.dest_endpoint_id)]) {
      const ep = endpoints.get(epId);
      if (!needsSecret(ep) || ep.mechanism === "webhook") continue;
      if (checked.has(`${c.id}:${epId}`)) continue;
      await checkCredential(ep, c.id as number, `connection ${c.stable_id}`);
    }
    // Credential locations bound to the connection itself must name a valid variable too.
    const own = await db.query<CredentialRow>(
      `SELECT id, store_location, env_var_name FROM credential_location
        WHERE project_id = ? AND connection_id = ? AND archived_at_UTC IS NULL ORDER BY id`,
      [projectId, c.id],
    );
    for (const cred of own) {
      if (invalidReported.has(cred.id)) continue;
      const bad = await invalidCredentialNames(cred);
      if (bad.length > 0) {
        invalidReported.add(cred.id);
        add("error", "flow.credentials.documented",
          `connection ${c.stable_id}: credential location #${cred.id} names ${bad.map((n) => `'${n}'`).join(", ")}, which must match ^IMP_SYS_[A-Z0-9_]+$`);
      }
    }
  }

  // ── flow.firewall.verified ────────────────────────────────────────────
  if (conns.length > 0) {
    const flowRules = await db.query<Row>(
      `SELECT fr.id, fr.stable_id, fr.status
         FROM firewall_rule_flow frf JOIN firewall_rule fr ON fr.id = frf.firewall_rule_id
        WHERE frf.flow_id = ? AND frf.archived_at_UTC IS NULL AND fr.archived_at_UTC IS NULL
        ORDER BY fr.id`, [flowId],
    );
    for (const c of conns) {
      const connRules = await db.query<Row>(
        `SELECT fr.id, fr.stable_id, fr.status
           FROM firewall_rule_connection frc JOIN firewall_rule fr ON fr.id = frc.firewall_rule_id
          WHERE frc.connection_id = ? AND frc.archived_at_UTC IS NULL AND fr.archived_at_UTC IS NULL
          ORDER BY fr.id`, [c.id],
      );
      const byId = new Map<number, Row>();
      for (const r of [...connRules, ...flowRules]) byId.set(Number(r.id), r);
      const rules = [...byId.values()].sort((a, b) => Number(a.id) - Number(b.id));
      if (rules.length === 0) {
        add("warning", "flow.firewall.verified", `connection ${c.stable_id} has no firewall rule`);
      } else if (!rules.some((r) => r.status === "verified")) {
        add("warning", "flow.firewall.verified",
          `connection ${c.stable_id} has no verified firewall rule (${rules.map((r) => `${r.stable_id}: ${r.status}`).join(", ")})`);
      }
    }
  }

  // ── flow.raci.accountable ─────────────────────────────────────────────
  const acc = await db.query<Row>(
    `SELECT COUNT(*)::int AS n FROM raci_assignment
      WHERE work_item_type = 'flow' AND work_item_id = ? AND role = 'A' AND archived_at_UTC IS NULL`, [flowId],
  );
  if (Number(acc[0]?.n ?? 0) === 0) add("warning", "flow.raci.accountable", "flow has no Accountable person");

  return { flowId, flowStableId: flowSid, complete: reasons.length === 0, reasons };
}

// The flow connection that carries traffic to/from `endpointId`; the exact
// source↔target pair is preferred. `conns` is already in flow order.
function flowConnectionFor(conns: Row[], endpointId: number, otherEndpointId: number): number | null {
  const touches = conns.filter((c) =>
    Number(c.source_endpoint_id) === endpointId || Number(c.dest_endpoint_id) === endpointId);
  const pair = touches.find((c) =>
    (Number(c.source_endpoint_id) === endpointId && Number(c.dest_endpoint_id) === otherEndpointId)
    || (Number(c.dest_endpoint_id) === endpointId && Number(c.source_endpoint_id) === otherEndpointId));
  const hit = pair ?? touches[0];
  return hit ? (hit.id as number) : null;
}

async function resolveCredentialRow(
  projectId: number, connectionId: number | null, endpointId: number,
): Promise<CredentialRow | null> {
  const tiers: Array<{ sql: string; params: unknown[] }> = [];
  if (connectionId != null) tiers.push({ sql: "connection_id = ? AND endpoint_id = ?", params: [connectionId, endpointId] });
  tiers.push({ sql: "endpoint_id = ? AND connection_id IS NULL", params: [endpointId] });
  if (connectionId != null) tiers.push({ sql: "connection_id = ? AND endpoint_id IS NULL", params: [connectionId] });
  for (const t of tiers) {
    const rows = await db.query<CredentialRow>(
      `SELECT id, store_location, env_var_name FROM credential_location
        WHERE project_id = ? AND ${t.sql} AND archived_at_UTC IS NULL ORDER BY id LIMIT 1`,
      [projectId, ...t.params],
    );
    if (rows[0]) return rows[0];
  }
  return null;
}

// env_var_name values of a credential location (its own and those of its
// active per-environment overlays) that do not match the allowed pattern. The
// free-text store_location (e.g. env:IMP_WEBHOOK_SHARED_SECRET for a webhook
// secret) is not checked, the same as the credential-location API. Names
// only; values are never read.
async function invalidCredentialNames(cred: CredentialRow): Promise<string[]> {
  const names: string[] = [];
  if (cred.env_var_name) names.push(cred.env_var_name);
  const overlays = await db.query<Row>(
    `SELECT env_var_name FROM credential_location_env_overlay
      WHERE credential_location_id = ? AND archived_at_UTC IS NULL ORDER BY id`, [cred.id],
  );
  for (const o of overlays) if (o.env_var_name) names.push(String(o.env_var_name));
  return [...new Set(names.filter((n) => !CREDENTIAL_ENV_VAR_RE.test(n)))];
}
