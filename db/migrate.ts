import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, db } from "@freightops/core/src/db";

/** Minimal migration runner: applies db/migrations/*.sql once each, in name order. */
async function main() {
  await db().query(`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
  const dir = join(__dirname, "migrations");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const { rowCount } = await db().query(`select 1 from schema_migrations where name = $1`, [file]);
    if (rowCount) continue;
    const client = await db().connect();
    try {
      await client.query("begin");
      await client.query(readFileSync(join(dir, file), "utf8"));
      await client.query(`insert into schema_migrations (name) values ($1)`, [file]);
      await client.query("commit");
      console.log(`applied ${file}`);
    } catch (e) {
      await client.query("rollback");
      throw e;
    } finally {
      client.release();
    }
  }
  await closeDb();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
