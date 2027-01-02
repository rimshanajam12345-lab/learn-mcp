import { parseArgs } from "node:util";
import { readMigrations } from "../db/files.ts";
import { migrate, migrationStatus } from "../db/migrate.ts";
import { connectionStringFor } from "./target.ts";

// npm run db:migrate               runs the waiting files on the dev branch
// npm run db:migrate -- step-07    does the same on another database in db/databases.ts
// npm run db:migrate:all           does it on every company database (scripts/migrate-all.ts)
// npm run db:status [-- step-07]   only shows what ran and what is waiting
async function main(): Promise<void> {
	const { values, positionals } = parseArgs({ options: { status: { type: "boolean", default: false } }, allowPositionals: true });
	const [target = "dev", ...rest] = positionals;
	if (rest.length > 0) throw new Error("Give one database only.");
	const url = connectionStringFor(target);

	const files = readMigrations();
	console.log(`Database: ${target}`);
	if (values.status) {
		const { applied, pending } = await migrationStatus(url, files);
		console.log(`Connected. Ran: ${applied.join(", ") || "none"}. Waiting: ${pending.join(", ") || "none"}.`);
	} else {
		const ran = await migrate(url, files);
		console.log(ran.length > 0 ? `Ran: ${ran.join(", ")}.` : "Nothing to run: this database is up to date.");
	}
}

main().catch((error: Error) => {
	console.error(`Migration stopped: ${error.message}`);
	process.exitCode = 1;
});
