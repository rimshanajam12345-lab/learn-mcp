import { env } from "cloudflare:workers";
import type { QueryResultRow } from "pg";
import type { Identity } from "../auth/identity.ts";
import { withDatabase } from "./client.ts";

/** The two ways a tool may read. Neither can change anything. */
export type CompanyReader = {
	/** Reads business rows. $1 is always the caller's company, so a tool's own values start at $2. */
	rows<R extends QueryResultRow>(sql: string, ...values: unknown[]): Promise<R[]>;
	/** Reads how the tables are built (Postgres's own catalog), which is the same for every company. */
	catalog<R extends QueryResultRow>(sql: string, ...values: unknown[]): Promise<R[]>;
};

/**
 * Opens a read-only look at one company's data.
 *
 * Every tool goes through here, so the company comes from the verified identity in
 * one place, and Postgres itself refuses a write. The SQL is always text from this
 * project, never from the model. The connection goes through
 * Hyperdrive, as a role that can't change the tables.
 */
export function readCompanyData<T>(identity: Identity, work: (reader: CompanyReader) => Promise<T>): Promise<T> {
	return withDatabase(env.HYPERDRIVE.connectionString, async (db) => {
		// One transaction, so every query in one answer sees the data at the same moment.
		await db.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
		const result = await work({
			async rows(sql, ...values) {
				// Catches a query somebody forgot to limit to the company, the first time a test runs it.
				if (!sql.includes("org_id = $1")) throw new Error("This query is not limited to the caller's company.");
				return (await db.query(sql, [identity.orgId, ...values])).rows;
			},
			async catalog(sql, ...values) {
				return (await db.query(sql, values)).rows;
			},
		});
		await db.query("COMMIT");
		return result;
	});
}
