// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS

// Vite `?raw` imports (the tsconfig uses bun-types, not vite/client).
declare module "*.md?raw" {
  const content: string;
  export default content;
}
