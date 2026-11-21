// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { json, listResponse, readJsonObject, serve } from "../shared.ts";

// In-memory CRM stub. Exposes:
//   GET  /customers                 → { items: [...] }
//   POST /customers/upsert          → { id, version }
//   GET  /orders                    → { items: [...] }
//   POST /orders/upsert             → { id, version }

interface Customer {
  id: string;
  externalId?: string;
  email: string;
  fullName: string;
  status: string;            // raw CRM status: "A" | "I"
  version: string;
  payload?: Record<string, unknown>;
}
interface Order {
  id: string;
  customerId: string;
  total: number;
  currency: string;
  status: string;
  version: string;
  payload?: Record<string, unknown>;
}

const customers = new Map<string, Customer>();
const orders = new Map<string, Order>();

// Seed with a few customers so the nightly flow has something to extract.
function seed(): void {
  customers.clear();
  orders.clear();
  customers.set("c-1001", { id: "c-1001", email: "ada@example.com", fullName: "Ada Lovelace", status: "A", version: "1" });
  customers.set("c-1002", { id: "c-1002", email: "alan@example.com", fullName: "Alan Turing", status: "A", version: "1" });
  customers.set("c-1003", { id: "c-1003", email: "grace@example.com", fullName: "Grace Hopper", status: "I", version: "1" });
}
seed();

const PORT = Number(process.env.IMP_STUB_PORT ?? 28602);

serve({
  port: PORT,
  name: process.env.IMP_STUB_NAME ?? "CRM",
  onReset: seed,
  routes: [
    {
      method: "GET", match: (p) => p === "/customers",
      handler: (_req, url) => listResponse(Array.from(customers.values()), url),
    },
    {
      method: "POST", match: (p) => p === "/customers/upsert",
      handler: async (req) => {
        const body = await readJsonObject(req);
        const id = String(body.id ?? body.externalId ?? body.email ?? "");
        if (!id) return json({ error: "missing id" }, { status: 400 });
        const cur = customers.get(id) ?? {
          id, email: "", fullName: "", status: "A", version: "0",
        };
        const next: Customer = {
          ...cur,
          ...body as any,
          id,
          version: String(Number(cur.version) + 1),
        };
        customers.set(id, next);
        return json({ id: next.id, version: next.version });
      },
    },
    {
      method: "GET", match: (p) => p === "/orders",
      handler: (_req, url) => listResponse(Array.from(orders.values()), url),
    },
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
