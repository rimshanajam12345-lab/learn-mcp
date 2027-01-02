import { describe, expect, inject, it } from "vitest";
import { CONNECTOR_ROLE } from "../db/connector.ts";
import { setTenant, withDatabase } from "../src/db/client.ts";

const asOwner = async (sql: string, ...values: unknown[]) => (await withDatabase(inject("databaseUrl"), (db) => db.query(sql, values))).rows;
/** Runs one command as the server's role and undoes it, whatever happens. */
const asServer = (sql: string, company?: string) =>
	withDatabase(inject("connectorUrl"), async (db) => {
		await db.query("BEGIN");
		try {
			if (company) await setTenant(db, company);
			return await db.query(sql);
		} finally {
			await db.query("ROLLBACK");
		}
	});

describe("the role the server uses", () => {
	it("can't skip row-level security, and has no other special right", async () => {
		expect(
			await asOwner("SELECT rolbypassrls, rolsuper, rolcreaterole, rolcreatedb, rolreplication FROM pg_roles WHERE rolname = $1", CONNECTOR_ROLE),
		).toEqual([{ rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolreplication: false }]);
	});

	it("belongs to no other role and owns nothing, so it can't borrow rights", async () => {
		expect(await asOwner("SELECT roleid::regrole::text AS role FROM pg_auth_members WHERE member = $1::regrole", CONNECTOR_ROLE)).toEqual([]);
		expect(await asOwner("SELECT oid::regclass::text AS name FROM pg_class WHERE relowner = $1::regrole", CONNECTOR_ROLE)).toEqual([]);
	});

	it("has exactly these rights on exactly these tables", async () => {
		const rights = await asOwner(
			`SELECT c.oid::regclass::text AS name, string_agg(p.name, ', ' ORDER BY p.name) AS rights
			 FROM pg_class AS c
			 CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) AS p (name)
			 WHERE c.relnamespace IN ('public'::regnamespace, 'staging'::regnamespace) AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
				AND has_table_privilege($1, c.oid, p.name)
			 GROUP BY 1`,
			CONNECTOR_ROLE,
		);
		expect(Object.fromEntries(rights.map((r) => [r.name, r.rights]))).toEqual({
			customers: "SELECT",
			categories: "SELECT",
			products: "SELECT",
			orders: "INSERT, SELECT",
			order_items: "INSERT, SELECT",
			"staging.flat_sales": "SELECT",
			company_settings: "INSERT, SELECT, UPDATE",
		});
	});

	it.each([
		["add a table", "CREATE TABLE extra (id int)"],
		["change a table", "ALTER TABLE orders ADD COLUMN extra text"],
		["remove a table", "DROP TABLE order_items"],
		["empty a table", "TRUNCATE order_items"],
		["change a sale", "UPDATE order_items SET unit_price = 0"],
		["delete a sale", "DELETE FROM order_items"],
		["change a price", "UPDATE products SET current_price = 0"],
		["delete a company's settings", "DELETE FROM company_settings"],
		["read the migration history", "SELECT * FROM schema_migrations"],
		["read a leftover staging table", "SELECT * FROM staging.orders_2nf"],
		["give itself more rights", `ALTER ROLE ${CONNECTOR_ROLE} BYPASSRLS`],
	])("is refused when it tries to %s", async (_what, sql) => {
		await expect(asServer(sql)).rejects.toThrow(/permission denied|must be owner/);
	});

	it("can add an order for the company that is set, and for no other", async () => {
		const add = "INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ('demo-company', 'TEST-1', (SELECT min(customer_id) FROM customers), '2026-12-30')";
		expect((await asServer(add, "demo-company")).rowCount).toBe(1);
		for (const company of ["another-company", undefined]) await expect(asServer(add, company)).rejects.toThrow("row-level security");
	});
});

