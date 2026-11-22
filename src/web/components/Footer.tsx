// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
import React from "react";

// Shared site footer, shown once on every page (app shell and login).
export function Footer() {
  return (
    <footer className="border-t border-border bg-surface px-4 py-2 text-center text-xs text-foreground">
      © 2026 UncleJS — Licensed under{" "}
      <a className="underline text-foreground" href="https://www.gnu.org/licenses/agpl-3.0.txt" target="_blank" rel="noreferrer license">
        AGPL-3.0-or-later
      </a>
    </footer>
  );
}
