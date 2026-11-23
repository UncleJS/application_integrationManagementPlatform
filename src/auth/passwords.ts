// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 UncleJS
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

// A random strong password: GENERATED_PASSWORD_LENGTH characters from a
// CSPRNG, with at least one upper case letter, lower case letter, digit and
// symbol. Used whenever a user is created without a password and on reset.
export const GENERATED_PASSWORD_LENGTH = 50;
const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const LOWER = "abcdefghijkmnopqrstuvwxyz";
const DIGIT = "23456789";
const SYMBOL = "!#$%&*+-=?@^_~";
const ALL = UPPER + LOWER + DIGIT + SYMBOL;

// Unbiased index in [0, n) (rejection sampling).
function randomIndex(n: number): number {
  const limit = 256 - (256 % n);
  const b = new Uint8Array(1);
  for (;;) {
    crypto.getRandomValues(b);
    if (b[0]! < limit) return b[0]! % n;
  }
}
const pick = (set: string) => set[randomIndex(set.length)]!;

export function generateTempPassword(length = GENERATED_PASSWORD_LENGTH): string {
  const chars = [pick(UPPER), pick(LOWER), pick(DIGIT), pick(SYMBOL)];
  while (chars.length < length) chars.push(pick(ALL));
  // Fisher-Yates, so the guaranteed classes are not always first.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join("");
}
