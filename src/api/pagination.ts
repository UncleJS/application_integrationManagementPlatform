import { type TSchema, t } from "elysia";

// Build a t.Union of t.Literal for a readonly string-tuple enum. Lets the
// route body schemas import from src/shared/enums.ts so backend validation
// and frontend select-options share one source of truth.
export function literalUnion<T extends readonly string[]>(values: T) {
  return t.Union(values.map((v) => t.Literal(v)) as unknown as TSchema[]);
}


// Shared limit/offset pagination. Every list endpoint that can grow unbounded
// goes through this so a single tenant with >1k rows of one type can still
// scroll, and clients can pick the page size they want up to MAX_LIMIT.

export const paginationQuery = t.Object({
  limit: t.Optional(t.String()),
  offset: t.Optional(t.String()),
});

export interface PageParams { limit: number; offset: number }

export function parsePagination(
  q: { limit?: string; offset?: string } | undefined,
  defaults: { default: number; max: number } = { default: 1000, max: 5000 },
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
