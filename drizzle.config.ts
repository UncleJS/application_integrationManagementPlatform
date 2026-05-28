import type { Config } from "drizzle-kit";

export default {
  schema: "./src/db/schema/index.ts",
  out: "./src/db/migrations",
  dialect: "mysql",
  dbCredentials: {
    host: process.env.IMP_DB_HOST ?? "localhost",
    port: Number(process.env.IMP_DB_PORT ?? 3306),
    user: process.env.IMP_DB_USER ?? "imp",
    password: process.env.IMP_DB_PASSWORD ?? "",
    database: process.env.IMP_DB_NAME ?? "imp",
  },
  strict: true,
  verbose: true,
} satisfies Config;
