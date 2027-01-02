import { migrate, migrationStatus, type Migration } from "./migrate.ts";

export type NamedDatabase = { name: string; url: string };

/**
 * Brings every company database to the same version, one after the other.
 *
 * It first looks at all of them and changes nothing until each one answers and has a history
 * that fits the files, so one bad address can't leave some databases ahead of the others. If a file
 * still fails halfway, it stops there and says which database it was. Running it again is safe:
 * each database runs only the files it is missing.
 */
export async function migrateAll(databases: NamedDatabase[], files: Migration[], report: (line: string) => void): Promise<void> {
	refuseDoubles(databases);
	for (const { name, url } of databases) {
		await named(name, migrationStatus(url, files));
	}
	for (const { name, url } of databases) {
		const ran = await named(name, migrate(url, files));
		report(`${name}: ${ran.length > 0 ? `ran ${ran.join(", ")}.` : "up to date."}`);
	}
}

/** Two names for one database means an address was pasted into the wrong file. */
function refuseDoubles(databases: NamedDatabase[]): void {
	const seen = new Map<string, string>();
	for (const { name, url } of databases) {
		const { host, pathname } = new URL(url);
		const other = seen.get(host + pathname);
		if (other) throw new Error(`${other} and ${name} have the same address. Each needs its own database.`);
		seen.set(host + pathname, name);
	}
}

async function named<T>(name: string, work: Promise<T>): Promise<T> {
	try {
		return await work;
	} catch (error) {
		throw new Error(`${name}: ${(error as Error).message}`, { cause: error });
	}
}
