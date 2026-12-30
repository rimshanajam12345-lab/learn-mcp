import { Client } from "pg";

// How long to wait before giving up. A sleeping Neon database needs a moment to
// wake up, but the person asking should never wait on a connection forever.
const TIMEOUT_MS = 10_000;

/**
 * Opens one connection to Postgres, runs `work` with it, and always closes it.
 *
 * Each call gets its own connection. A Worker may not use one request's
 * connection in another request, so never keep a Client at module level.
 */
export async function withDatabase<T>(connectionString: string, work: (db: Client) => Promise<T>): Promise<T> {
	const db = new Client({ connectionString, connectionTimeoutMillis: TIMEOUT_MS, query_timeout: TIMEOUT_MS });

	// A connection can drop while no query is running. pg reports that as an "error"
	// event, and an "error" event nobody listens to would crash the request.
	db.on("error", (error) => console.error("postgres: connection lost:", error.message));

	try {
		await db.connect();
		return await work(db);
	} finally {
		// A failure to close must not hide the answer, or the error that really matters.
		await db.end().catch((error: Error) => console.error("postgres: could not close:", error.message));
	}
}

/**
 * Tells the row-level security policies which company this transaction is for. Call it right
 * after BEGIN: the last argument, true, makes Postgres forget the company at the end of the
 * transaction. The company is sent as a value, so it can never become part of the SQL.
 */
export async function setTenant(db: Client, orgId: string): Promise<void> {
	await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}
