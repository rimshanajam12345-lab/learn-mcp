import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Migration } from "./migrate.ts";

const FOLDER = join(dirname(fileURLToPath(import.meta.url)), "migrations");

/** Reads db/migrations/ from disk. Kept apart from migrate.ts because a Worker has no such folder. */
export function readMigrations(): Migration[] {
	return readdirSync(FOLDER)
		.filter((name) => name.endsWith(".sql"))
		.map((name) => ({ name, sql: readFileSync(join(FOLDER, name), "utf8") }));
}
