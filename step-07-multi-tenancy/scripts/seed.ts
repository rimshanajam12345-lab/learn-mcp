import { parseArgs } from "node:util";
import { seedCompany } from "../db/seed.ts";
import { withDatabase } from "../src/db/client.ts";
import { connectionStringFor } from "./target.ts";

// npm run db:seed -- <company id>             copies the demo sales into your company on the dev branch
// npm run db:seed -- <company id> step-07     does the same on another database in db/databases.ts
async function main(): Promise<void> {
	const [orgId, target = "dev", ...rest] = parseArgs({ allowPositionals: true }).positionals;
	if (!orgId || rest.length > 0) throw new Error("Give your company's id, then the database if it isn't dev.");
	const url = connectionStringFor(target);

	console.log(`Database: ${target}`);
	const copied = await withDatabase(url, (db) => seedCompany(db, orgId));
	console.log(`Copied: ${Object.entries(copied).map(([table, rows]) => `${rows} ${table}`).join(", ")}.`);
}

main().catch((error: Error) => {
	console.error(`Seeding stopped: ${error.message}`);
	process.exitCode = 1;
});
