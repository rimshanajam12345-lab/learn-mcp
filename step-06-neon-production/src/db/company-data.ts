import { env } from "cloudflare:workers";
import type { Client, QueryResultRow } from "pg";
import type { Identity } from "../auth/identity.ts";
import { withDatabase } from "./client.ts";

/** The two ways a tool may read. Neither can change anything. */
export type CompanyReader = {
	/** Reads business rows. $1 is always the caller's company, so a tool's own values start at $2. */
	rows<R extends QueryResultRow>(sql: string, ...values: unknown[]): Promise<R[]>;
	/** Reads how the tables are built (Postgres's own catalog), which is the same for every company. */
	catalog<R extends QueryResultRow>(sql: string, ...values: unknown[]): Promise<R[]>;
};

/** What a tool that writes may do as well. */
export type CompanyWriter = CompanyReader & {
	/** Adds rows. $1 is always the caller's company, and goes into org_id. */
	insert<R extends QueryResultRow>(sql: string, ...values: unknown[]): Promise<R[]>;
};

/**
 * Opens a read-only look at one company's data.
 *
 * Every tool goes through this file, so the company comes from the verified identity in
 * one place, and Postgres itself refuses a write. The SQL is always text from this
 * project, never from the model. The connection goes through
 * Hyperdrive, as a role that can't change the tables.
 */
export function readCompanyData<T>(identity: Identity, work: (reader: CompanyReader) => Promise<T>): Promise<T> {
	// One transaction, so every query in one answer sees the data at the same moment.
	return inTransaction("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY", (db) => work(readerFor(db, identity)));
}

/** Lets a tool add rows for one company: everything `work` does is saved together, or nothing is. */
export function writeCompanyData<T>(identity: Identity, work: (writer: CompanyWriter) => Promise<T>): Promise<T> {
	return inTransaction("BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED READ WRITE", async (db) => {
		// One writer at a time for each company: the next one waits here until this transaction
		// ends. So two orders can't take the same number, and a repeat sees the first one.
		await db.query("SELECT pg_advisory_xact_lock(hashtextextended('orders:' || $1, 0))", [identity.orgId]);
		return work({
			...readerFor(db, identity),
			async insert(sql, ...values) {
				if (!/^\s*INSERT INTO \w+ \(org_id, [^)]*\)\s*(VALUES \(|SELECT )\$1,/.test(sql)) throw new Error("This INSERT does not start with the caller's company.");
				return (await db.query(sql, [identity.orgId, ...values])).rows;
			},
		});
	});
}

function readerFor(db: Client, identity: Identity): CompanyReader {
	return {
		async rows(sql, ...values) {
			// Catches a query somebody forgot to limit to the company, the first time a test runs it.
			if (!sql.includes("org_id = $1")) throw new Error("This query is not limited to the caller's company.");
			return (await db.query(sql, [identity.orgId, ...values])).rows;
		},
		async catalog(sql, ...values) {
			return (await db.query(sql, values)).rows;
		},
	};
}

function inTransaction<T>(begin: string, work: (db: Client) => Promise<T>): Promise<T> {
	return withDatabase(env.HYPERDRIVE.connectionString, async (db) => {
		await db.query(begin);
		try {
			const result = await work(db);
			await db.query("COMMIT");
			return result;
		} catch (error) {
			await db.query("ROLLBACK").catch(() => {}); // the connection may be gone, which also undoes it
			throw error;
		}
	});
}
