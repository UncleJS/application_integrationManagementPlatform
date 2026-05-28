// Test preload. Just confirms required env vars are present so misconfigured
// runs fail loudly instead of dribbling cryptic SQL errors.

const required = ["IMP_DB_HOST", "IMP_DB_PORT", "IMP_DB_NAME", "IMP_DB_USER", "IMP_DB_PASSWORD"];
for (const k of required) {
  if (!process.env[k]) throw new Error(`tests require env var ${k}`);
}
