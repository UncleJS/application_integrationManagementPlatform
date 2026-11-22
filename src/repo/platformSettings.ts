// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
// Platform-wide settings (one row, table platform_setting). The owning company's
// name is the organisation of every global person while it is set.
import type { Queryable } from "../db/client.ts";

type Q = Pick<Queryable, "query">;

export interface PlatformSettings {
  ownerCompanyName: string | null;
  ownerCompanyCode: string | null;
  /** Optional execution adapter (n8n) switched on by a platform admin; off by default. */
  executionAdapterEnabled: boolean;
  /** Optional Git target (design releases) switched on by a platform admin; off by default. */
  gitTargetEnabled: boolean;
  updatedAtUTC: string | null;
}

export async function loadPlatformSettings(q: Q, forUpdate = false): Promise<PlatformSettings> {
  const rows = await q.query(
    `SELECT owner_company_name, owner_company_code, execution_adapter_enabled, git_target_enabled, updated_at_UTC FROM platform_setting WHERE id = 1${forUpdate ? " FOR UPDATE" : ""}`,
  );
  const r = rows[0];
  const at = r?.updated_at_UTC;
  return {
    ownerCompanyName: r?.owner_company_name ?? null,
    ownerCompanyCode: r?.owner_company_code ?? null,
    executionAdapterEnabled: r?.execution_adapter_enabled === true,
    gitTargetEnabled: r?.git_target_enabled === true,
    updatedAtUTC: at == null ? null : at instanceof Date ? at.toISOString() : String(at),
  };
}

/** Organisation every global person gets, or null when no owner is set (org stays editable). */
export async function ownerOrg(q: Q): Promise<string | null> {
  return (await loadPlatformSettings(q)).ownerCompanyName;
}

/** Sets person.org to the owner on every global person (archived ones too). Returns rows changed. */
export async function syncGlobalPeopleOrg(q: Pick<Queryable, "exec">, org: string): Promise<number> {
  const res = await q.exec(
    `UPDATE person SET org = ?, updated_at_UTC = now()
      WHERE scope_type = 'global' AND (org IS NULL OR org <> ?)`,
    [org, org],
  );
  return res.count;
}
