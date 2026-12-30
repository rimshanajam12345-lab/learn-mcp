import { createHash } from "node:crypto";
import { Client } from "pg";

/** One numbered SQL file, such as 0001_flat_sales.sql. */
export type Migration = { name: string; sql: string };
export type MigrationReport = { applied: string[]; pending: string[] };

const FILE_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;

// Any fixed number works, as long as every run of this program uses the same one.
const LOCK_ID = 505_2026;

// The list of files that already ran, kept in the database they ran on.
// name is the primary key: Postgres refuses a second row with the same name.
const CREATE_HISTORY = `
	CREATE TABLE IF NOT EXISTS public.schema_migrations (
		name       text        PRIMARY KEY,
		checksum   text        NOT NULL,
		applied_at timestamptz NOT NULL DEFAULT now()
	)`;

const checksum = (sql: string): string => createHash("sha256").update(sql).digest("hex");

/** Puts the files in order and refuses names or contents that would break the rules below. */
function inOrder(migrations: Migration[]): Migration[] {
	const sorted = [...migrations].sort((a, b) => (a.name < b.name ? -1 : 1));
	let previous = "";
	for (const { name, sql } of sorted) {
		const number = FILE_NAME.exec(name)?.[1];
		if (!number) throw new Error(`${name}: name migration files like 0001_flat_sales.sql.`);
		if (number === previous) throw new Error(`${name}: two files use the number ${number}.`);
		// The runner owns the transaction. A COMMIT in the file would end it halfway.
		if (/^\s*(commit|rollback)\s*;/im.test(sql)) throw new Error(`${name}: remove COMMIT and ROLLBACK, the runner adds them.`);
		previous = number;
	}
	return sorted;
}

/** Works out which files still have to run, and stops if the history no longer matches the files. */
function findPending(migrations: Migration[], history: Map<string, string>): Migration[] {
	const names = new Set(migrations.map((m) => m.name));
	for (const name of history.keys()) {
		if (!names.has(name)) throw new Error(`${name} ran on this database, but its file is missing.`);
	}
	const last = [...history.keys()].sort().at(-1) ?? "";
	return migrations.filter(({ name, sql }) => {
		const ran = history.get(name);
		if (ran === undefined) {
			if (name < last) throw new Error(`${name} is new, but ${last} already ran. Give it a higher number.`);
			return true;
		}
		if (ran !== checksum(sql)) throw new Error(`${name} was edited after it ran. Undo the edit and add a new migration.`);
		return false;
	});
}

/** Shows which files ran and which are waiting. Changes nothing. */
export async function migrationStatus(connectionString: string, migrations: Migration[]): Promise<MigrationReport> {
	const files = inOrder(migrations);
	return connected(connectionString, async (db) => {
		const { rows } = await db.query<{ found: boolean }>("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS found");
		const history = rows[0]!.found ? await readHistory(db) : new Map<string, string>();
		return { applied: [...history.keys()], pending: findPending(files, history).map((m) => m.name) };
	});
}

/**
 * Runs every file that hasn't run yet, in order, and returns their names.
 *
 * Each file runs in one transaction together with its row in schema_migrations,
 * so a file that fails halfway leaves nothing behind, not even the record.
 */
export async function migrate(connectionString: string, migrations: Migration[]): Promise<string[]> {
	const files = inOrder(migrations);
	return connected(connectionString, async (db) => {
		// If two runs start together, the second waits here until the first has finished.
		// Postgres lets go of the lock by itself when the connection closes.
		await db.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
		await db.query(CREATE_HISTORY);

		const pending = findPending(files, await readHistory(db));
		for (const { name, sql } of pending) {
			await db.query("BEGIN");
			try {
				await db.query(sql);
				await db.query("INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)", [name, checksum(sql)]);
				await db.query("COMMIT");
			} catch (error) {
				await db.query("ROLLBACK").catch(() => {}); // the connection may be gone, which also undoes it
				throw new Error(`${name} failed and was undone: ${(error as Error).message}`, { cause: error });
			}
		}
		return pending.map((m) => m.name);
	});
}

async function readHistory(db: Client): Promise<Map<string, string>> {
	const { rows } = await db.query<{ name: string; checksum: string }>("SELECT name, checksum FROM public.schema_migrations ORDER BY name");
	return new Map(rows.map((row) => [row.name, row.checksum]));
}

async function connected<T>(connectionString: string, work: (db: Client) => Promise<T>): Promise<T> {
	// Neon's pooled address hands out a different connection per transaction, so the
	// lock above would not hold. Migrations need the direct address.
	if (new URL(connectionString).hostname.includes("-pooler")) {
		throw new Error("This is Neon's pooled address. Turn Connection pooling off in the Neon console and copy the direct one.");
	}
	// No query timeout here: a migration that moves a lot of data may take a while.
	const db = new Client({ connectionString, connectionTimeoutMillis: 15_000 });
	db.on("error", (error) => console.error("postgres: connection lost:", error.message));
	try {
		await db.connect();
		return await work(db);
	} finally {
		await db.end().catch(() => {});
	}
}
