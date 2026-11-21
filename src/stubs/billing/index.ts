// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { json, listResponse, readJsonObject, serve } from "../shared.ts";

// In-memory Billing stub. Mirrors the CRM API surface so the engine can use the
// same REST connector for both sides.

interface Customer {
  id: string;
  email: string;
  fullName: string;
  status: string;            // "active" | "inactive" — Billing's normalized enum
  version: string;
}
interface Order {
  id: string;
  customerId: string;
  total: number;
  currency: string;
  status: string;
  version: string;
}

const customers = new Map<string, Customer>();
const orders = new Map<string, Order>();

const PORT = Number(process.env.IMP_STUB_PORT ?? 28603);

serve({
  port: PORT,
  name: process.env.IMP_STUB_NAME ?? "Billing",
  onReset: () => { customers.clear(); orders.clear(); },
  routes: [
    { method: "GET", match: (p) => p === "/customers", handler: (_req, url) => listResponse(Array.from(customers.values()), url) },
    {
      method: "POST", match: (p) => p === "/customers/upsert",
      handler: async (req) => {
        const body = await readJsonObject(req);
        const id = String(body.id ?? body.externalId ?? body.email ?? "");
        if (!id) return json({ error: "missing id" }, { status: 400 });
        // Billing enforces a stricter business rule: emails must contain '@'.
        const email = String(body.email ?? "");
        if (email && !email.includes("@")) return json({ error: "invalid email" }, { status: 422 });
        const cur = customers.get(id) ?? { id, email: "", fullName: "", status: "active", version: "0" };
        const next: Customer = { ...cur, ...body as any, id, version: String(Number(cur.version) + 1) };
        customers.set(id, next);
        return json({ id: next.id, version: next.version });
      },
    },
    { method: "GET", match: (p) => p === "/orders", handler: (_req, url) => listResponse(Array.from(orders.values()), url) },
    {
      method: "POST", match: (p) => p === "/orders/upsert",
      handler: async (req) => {
        const body = await readJsonObject(req);
        const id = String(body.id ?? body.externalId ?? "");
        if (!id) return json({ error: "missing id" }, { status: 400 });
        const cur = orders.get(id) ?? { id, customerId: "", total: 0, currency: "USD", status: "open", version: "0" };
        const next: Order = { ...cur, ...body as any, id, version: String(Number(cur.version) + 1) };
        orders.set(id, next);
        return json({ id: next.id, version: next.version });
      },
    },
  ],
});
