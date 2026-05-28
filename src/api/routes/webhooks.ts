import { Elysia, t } from "elysia";
import type { RowDataPacket } from "mysql2";
import { rawPool } from "../../db/client.ts";
import { NotFoundError, UnauthorizedError } from "../../shared/errors.ts";
import { withAudit } from "../../repo/withAudit.ts";
import { runFlowInline, enqueueFlow } from "../../engine/lifecycle.ts";

// Inbound webhook endpoint. The endpoint config drives which project / endpoint
// this maps to, and the endpoint.idempotency_key_jsonpath governs dedup of
// retries (validate-step refuses a webhook flow that lacks one).
//
// Shared-secret check: header `x-imp-webhook-secret` must equal
// IMP_WEBHOOK_SHARED_SECRET (per-deployment env var). In production you'd want
// per-endpoint secrets keyed off the credential_location store.

export const webhookRoutes = new Elysia({ name: "webhooks" })
  .post("/webhooks/:projectId/:endpointId", async ({ params, body, headers }) => {
    const sharedSecret = process.env.IMP_WEBHOOK_SHARED_SECRET;
    if (sharedSecret && headers["x-imp-webhook-secret"] !== sharedSecret) {
      throw new UnauthorizedError("invalid webhook secret");
    }
    const projectId = Number(params.projectId);
    const endpointId = Number(params.endpointId);
    const [epRows] = await rawPool.query<RowDataPacket[]>(
      "SELECT * FROM endpoint WHERE id = ? AND project_id = ?", [endpointId, projectId],
    );
    if (!epRows[0]) throw new NotFoundError(`endpoint #${endpointId} in project #${projectId}`);
    // Find a flow whose trigger_endpoint_id == this endpoint
    const [flowRows] = await rawPool.query<RowDataPacket[]>(
      "SELECT id FROM flow WHERE trigger_endpoint_id = ? AND trigger_type = 'webhook' AND archived_at_UTC IS NULL LIMIT 1",
      [endpointId],
    );
    if (!flowRows[0]) throw new NotFoundError(`no webhook flow bound to endpoint #${endpointId}`);
    const flowId = flowRows[0].id as number;
    // Use the first environment whose code matches a default; default to DEV.
    const envCode = String(headers["x-imp-environment"] ?? "DEV");
    const [envRows] = await rawPool.query<RowDataPacket[]>(
      "SELECT id FROM environment WHERE project_id = ? AND code = ?", [projectId, envCode],
    );
    if (!envRows[0]) throw new NotFoundError(`environment ${envCode}`);
    const envId = envRows[0].id as number;

    const job = await withAudit({
      actor: { kind: "system", label: "webhook" },
      entityType: "job_queue", action: "run",
      run: async (conn) => enqueueFlow(conn, {
        projectId, flowId, environmentId: envId, triggerSource: "webhook", payload: body,
      }),
    });
    // For demo + tests: run inline so the caller sees the result.
    const runId = await runFlowInline(job.id);
    return { jobId: job.id, runId, ok: true };
  }, {
    body: t.Any(),
    detail: { tags: ["webhooks"], summary: "Inbound webhook → enqueues + runs the bound flow" },
  });
