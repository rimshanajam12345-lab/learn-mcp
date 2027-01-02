import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { DATABASES } from "../db/databases.ts";

/** Finds the connection string of one database in db/databases.ts. Never print it: it holds the password. */
export function connectionStringFor(target: string): string {
	if (!Object.hasOwn(DATABASES, target)) throw new Error(`Choose one database: ${Object.keys(DATABASES).join(", ")}.`);

	// Read from the file only, never from the shell, so a leftover variable can't pick another database.
	const file = `.env.${target}`;
	const path = join(dirname(fileURLToPath(import.meta.url)), "..", file);
	if (!existsSync(path)) throw new Error(`${file} is missing. Copy .env.example to ${file} and paste the connection string of ${target}.`);
	const url = parseEnv(readFileSync(path, "utf8")).MIGRATION_DATABASE_URL;
	if (!url || !URL.canParse(url)) throw new Error(`MIGRATION_DATABASE_URL in ${file} is not a connection string.`);
	return url;
}
