import type { Client } from "pg";

/** The role the server connects as. Migration 0005 creates it. */
export const CONNECTOR_ROLE = "stockroom_connector";

/** Gives the role a password. Run it as the owner. */
export async function setConnectorPassword(db: Client, password: string): Promise<void> {
	// Postgres takes no $1 in this command, so the password is quoted by the driver instead.
	await db.query(`ALTER ROLE ${CONNECTOR_ROLE} PASSWORD ${db.escapeLiteral(password)}`);
}

/** The same database address, but signing in as the connector role. */
export function asConnector(connectionString: string, password: string): string {
	const url = new URL(connectionString);
	url.username = CONNECTOR_ROLE;
	url.password = password;
	return url.href;
}
