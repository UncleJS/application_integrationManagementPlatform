// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Platform settings (Admin > Settings): the company that owns the platform.
import { useEffect, useState } from "react";
import { api, isAbortError } from "./api.ts";

export interface PlatformSettings {
  ownerCompanyName: string | null;
  ownerCompanyCode: string | null;
  updatedAtUTC: string | null;
}

/** Loads GET /api/v1/settings; null while loading or when it failed. */
export function usePlatformSettings(tick = 0): PlatformSettings | null {
  const [s, setS] = useState<PlatformSettings | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    api.get<PlatformSettings>("/api/v1/settings", { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setS(r); })
      .catch((e) => { if (!isAbortError(e)) setS(null); });
    return () => ac.abort();
  }, [tick]);
  return s;
}
