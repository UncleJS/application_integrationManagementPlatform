// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import React from "react";

// Shared site footer, shown once on every page (app shell and login).
export function Footer() {
  return (
    <footer className="border-t border-border bg-surface px-4 py-2 text-center text-xs text-foreground">
      © 2026 Jaco Steyn — Licensed under{" "}
      <a className="underline text-foreground" href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank" rel="noreferrer license">
        CC BY-NC-SA 4.0
      </a>
    </footer>
  );
}
