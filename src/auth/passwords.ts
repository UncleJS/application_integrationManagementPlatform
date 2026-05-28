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
