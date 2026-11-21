// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { type TSchema, t } from "elysia";

// Build a t.Union of t.Literal for a readonly string-tuple enum. Lets the
// route body schemas import from src/shared/enums.ts so backend validation
// and frontend select-options share one source of truth.
export function literalUnion<T extends readonly string[]>(values: T) {
  return t.Union(values.map((v) => t.Literal(v)) as unknown as TSchema[]);
}


// Numeric path params. t.Numeric() coerces "12" -> 12 and rejects "abc" with a
// 422 validation error instead of letting NaN reach SQL.
export const idParams = t.Object({ id: t.Numeric() });
export const projectIdParams = t.Object({ projectId: t.Numeric() });
export function numericParams<K extends string>(...keys: K[]) {
  const shape: Record<string, ReturnType<typeof t.Numeric>> = {};
  for (const k of keys) shape[k] = t.Numeric();
  return t.Object(shape as Record<K, ReturnType<typeof t.Numeric>>);
}

// Shared limit/offset pagination. Every list endpoint goes through this.
// Default page 100, max 1000. Callers must pair it with a stable ORDER BY
// (`<ts> DESC, id DESC`) — never LIMIT without ORDER BY.
export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 1000;

export const paginationQuery = t.Object({
  limit: t.Optional(t.String()),
  offset: t.Optional(t.String()),
});

export interface PageParams { limit: number; offset: number }

export function parsePagination(
  q: { limit?: string; offset?: string } | undefined,
  defaults: { default: number; max: number } = { default: DEFAULT_LIMIT, max: MAX_LIMIT },
): PageParams {
  const rawLimit = q?.limit != null ? Number(q.limit) : defaults.default;
  const rawOffset = q?.offset != null ? Number(q.offset) : 0;
  const limit = Math.min(Math.max(Number.isFinite(rawLimit) ? Math.floor(rawLimit) : defaults.default, 1), defaults.max);
  const offset = Math.max(Number.isFinite(rawOffset) ? Math.floor(rawOffset) : 0, 0);
  return { limit, offset };
}

// Returns a clause suitable for appending to a parameterized SQL string. The
// numbers are integers we just clamped, so direct interpolation is safe — we
// avoid placeholders here because MariaDB rejects ? for LIMIT in prepared form.
export function pageClause(p: PageParams): string {
  return ` LIMIT ${p.limit} OFFSET ${p.offset}`;
}
