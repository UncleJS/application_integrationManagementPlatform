// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// The Actor type identifies who is performing a write. Every mutation through
// withAudit() must pass one — there is no anonymous-write path.

import type { GlobalRoleName } from "../shared/enums.ts";
export type Actor =
  | { kind: "user"; userId: number; email: string; role: GlobalRoleName; mustChangePassword?: boolean }
  | { kind: "system"; label: string };

export function actorLabel(a: Actor): string {
  return a.kind === "user" ? a.email : `system:${a.label}`;
}
