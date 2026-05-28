// The Actor type identifies who is performing a write. Every mutation through
// withAudit() must pass one — there is no anonymous-write path.

export type Actor =
  | { kind: "user"; userId: number; email: string; role: "admin" | "editor" | "viewer" }
  | { kind: "system"; label: string };

export function actorLabel(a: Actor): string {
  return a.kind === "user" ? a.email : `system:${a.label}`;
}
