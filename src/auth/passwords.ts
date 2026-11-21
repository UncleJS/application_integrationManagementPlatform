// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
import { password as bunPassword } from "bun";

// Bun ships a built-in argon2id-capable password helper.
// (We declared `argon2` as a fallback dep, but Bun.password is the simpler path.)

export async function hashPassword(plain: string): Promise<string> {
  return bunPassword.hash(plain, { algorithm: "argon2id", memoryCost: 65536, timeCost: 3 });
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  try { return await bunPassword.verify(plain, hash); }
  catch { return false; }
}

// Password policy (shared by /auth/password and the admin user routes).
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 256;

// A random temporary password (24 base64url chars, ~144 bits).
export function generateTempPassword(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString("base64url");
}
