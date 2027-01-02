import { parseArgs } from "node:util";
import { DATABASES } from "../db/databases.ts";
import { readMigrations } from "../db/files.ts";
import { migrateAll } from "../db/migrate-all.ts";
import { connectionStringFor } from "./target.ts";

// npm run db:migrate:all            runs the waiting files on every company database for local work
// npm run db:migrate:all -- live    does the same on every database the deployed Worker uses
async function main(): Promise<void> {
	const [use = "dev", ...rest] = parseArgs({ allowPositionals: true }).positionals;
	if ((use !== "dev" && use !== "live") || rest.length > 0) throw new Error("Write nothing for the dev databases, or: live.");
	const names = Object.keys(DATABASES).filter((name) => DATABASES[name]!.use === use);
	console.log(`Databases (${use}): ${names.join(", ")}`);
	// Every address is read before anything runs, so a missing file stops it at the start.
	await migrateAll(names.map((name) => ({ name, url: connectionStringFor(name) })), readMigrations(), console.log);
}

main().catch((error: Error) => {
	console.error(`Migration stopped: ${error.message}`);
	process.exitCode = 1;
});
