import type { QueryResultRow } from "pg";
import type { TenantContext } from "../tenant/context.ts";
import { setTenant, withDatabase } from "./client.ts";
import { connectionStringFor } from "./router.ts";

/** What a tool may do with the database, inside one transaction of one company. */
export type TenantDb = {
	/** Runs a query. $1 is always the caller's company, so a tool's own values start at $2. */
	query<R extends QueryResultRow>(sql: string, ...values: unknown[]): Promise<R[]>;
	/** Reads how the tables are built (Postgres's own catalog), which is the same for every company. */
	catalog<R extends QueryResultRow>(sql: string, ...values: unknown[]): Promise<R[]>;
};

const BEGIN = {
	// Every query of one answer sees the data at the same moment, and Postgres refuses a write.
	read: "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
	write: "BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED READ WRITE",
};

/**
 * The only way a tool reaches the business data: one transaction, for one company.
 *
 * The company comes from the tenant context, and so from the verified token. It is set for this transaction only, so when
 * Hyperdrive lends the same connection to the next request, nothing is left of it. Row-level
 * security then hides every other company's rows, also from a query that forgot to ask.
 *
 * The router picks the company's database, shared or its own. Everything after that is the
 * same for both, so a tool never learns which one it is using.
 *
 * Tools still write org_id = $1 in every query. That is the first guard, the policies are the
 * second, and test/query-check.test.ts makes sure the first one is really there.
 *
 * If `work` throws, everything it did is undone.
 */
export function forTenant<T>(tenant: TenantContext, work: (db: TenantDb) => Promise<T>, access: keyof typeof BEGIN = "read"): Promise<T> {
	return withDatabase(connectionStringFor(tenant), async (db) => {
		await db.query(BEGIN[access]);
		try {
			await setTenant(db, tenant.orgId);
			const result = await work({
				query: async (sql, ...values) => (await db.query(sql, [tenant.orgId, ...values])).rows,
				catalog: async (sql, ...values) => (await db.query(sql, values)).rows,
			});
			await db.query("COMMIT");
			return result;
		} catch (error) {
			await db.query("ROLLBACK").catch(() => {}); // the connection may be gone, which also undoes it
			throw error;
		}
	});
}
