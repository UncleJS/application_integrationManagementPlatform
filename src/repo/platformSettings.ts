// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Platform-wide settings (one row, see migration 0011). The owning company's
// name is the organisation of every global person while it is set.
import type { PoolConnection, RowDataPacket } from "mysql2/promise";

type Q = Pick<PoolConnection, "query">;

export interface PlatformSettings {
  ownerCompanyName: string | null;
  ownerCompanyCode: string | null;
  updatedAtUTC: string | null;
}

export async function loadPlatformSettings(q: Q, forUpdate = false): Promise<PlatformSettings> {
  const [rows] = await q.query<RowDataPacket[]>(
    `SELECT owner_company_name, owner_company_code, updated_at_UTC FROM platform_setting WHERE id = 1${forUpdate ? " FOR UPDATE" : ""}`,
  );
  const r = rows[0];
  const at = r?.updated_at_UTC;
  return {
    ownerCompanyName: r?.owner_company_name ?? null,
    ownerCompanyCode: r?.owner_company_code ?? null,
    updatedAtUTC: at == null ? null : at instanceof Date ? at.toISOString() : String(at),
  };
}

/** Organisation every global person gets, or null when no owner is set (org stays editable). */
export async function ownerOrg(q: Q): Promise<string | null> {
  return (await loadPlatformSettings(q)).ownerCompanyName;
}

/** Sets person.org to the owner on every global person (archived ones too). Returns rows changed. */
export async function syncGlobalPeopleOrg(q: Q, org: string): Promise<number> {
  const [res] = await q.query<any>(
    `UPDATE person SET org = ?, updated_at_UTC = UTC_TIMESTAMP(6)
      WHERE scope_type = 'global' AND (org IS NULL OR org <> ?)`,
    [org, org],
  );
  return Number(res.affectedRows ?? 0);
}
