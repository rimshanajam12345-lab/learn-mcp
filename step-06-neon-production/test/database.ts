import { inject } from "vitest";
import { withDatabase } from "../src/db/client.ts";

/** Makes an extra database on this run's own Postgres, as a copy of another one, and returns its address. */
async function copyOf(template: string): Promise<string> {
	const name = `test_${crypto.randomUUID().replaceAll("-", "")}`;
	await withDatabase(inject("databaseUrl"), (db) => db.query(`CREATE DATABASE ${name} TEMPLATE ${template}`));
	const url = new URL(inject("databaseUrl"));
	url.pathname = `/${name}`;
	return url.href;
}

export const emptyDatabase = (): Promise<string> => copyOf("template1");

/** With all the migrations applied, for a test that has to commit. */
export const migratedDatabase = (): Promise<string> => copyOf("stockroom_template");
