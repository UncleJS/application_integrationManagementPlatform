// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn

// Vite `?raw` imports (the tsconfig uses bun-types, not vite/client).
declare module "*.md?raw" {
  const content: string;
  export default content;
}
