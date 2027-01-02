import { env } from "cloudflare:workers";
import { inject } from "vitest";
import type { Client } from "pg";
import { seedCompany } from "../db/seed.ts";
import { withDatabase } from "../src/db/client.ts";
import { migratedDatabase } from "./database.ts";

/**
 * Gives this test file its own database, and points the Worker at it, so tests can save rows.
 * `work` runs as the owner, and so does whoever uses the address this returns. The Worker
 * itself always connects as the connector role.
 */
export async function useOwnDatabase(work: (db: Client) => Promise<unknown>, binding?: string): Promise<string> {
	const url = await migratedDatabase();
	await withDatabase(url, work);
	useDatabaseAs("connector", url, binding);
	return url;
}

/**
 * Chooses the role the Worker connects as. "owner" is only for test/query-check.test.ts: that
 * role skips row-level security, so only the queries themselves keep the companies apart.
 */
export function useDatabaseAs(role: "connector" | "owner", url: string, binding = "HYPERDRIVE"): void {
	const connector = new URL(inject("connectorUrl"));
	connector.pathname = new URL(url).pathname;
	(env as unknown as Record<string, Pick<Hyperdrive, "connectionString">>)[binding] = { connectionString: role === "owner" ? url : connector.href };
}

export const demoSalesFor = (orgId: string) => (db: Client) => seedCompany(db, orgId);

/** A second company with one sale of its own, so a leak in either direction would show. */
export async function secretSalesFor(db: Client, orgId: string): Promise<void> {
	await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Secret Customer', 'hidden@secret.example', 'Secretville')", [orgId]);
	await db.query("INSERT INTO categories (org_id, name) VALUES ($1, 'Secret Category')", [orgId]);
	await db.query("INSERT INTO products (org_id, category_id, name, current_price) SELECT $1, category_id, 'Secret Product', 99999 FROM categories WHERE org_id = $1", [orgId]);
	await db.query("INSERT INTO orders (org_id, order_number, customer_id, order_date) SELECT $1, 'SECRET-1', customer_id, '2026-06-15' FROM customers WHERE org_id = $1", [orgId]);
	await db.query(
		"INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $1, o.order_id, p.product_id, 1, 99999 FROM orders AS o JOIN products AS p ON p.org_id = o.org_id WHERE o.org_id = $1",
		[orgId],
	);
	await db.query(
		"INSERT INTO staging.flat_sales VALUES ($1, 1, 'SECRET-1', '2026-06-15', 'Secret Customer', 'hidden@secret.example', 'Secretville', 'Secret Product', 'Secret Category', '99999', '1')",
		[orgId],
	);
}
