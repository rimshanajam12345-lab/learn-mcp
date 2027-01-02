import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { CONNECTOR_ROLE } from "../db/connector.ts";
import { seedCompany } from "../db/seed.ts";
import { setTenant, withDatabase } from "../src/db/client.ts";
import { migratedDatabase } from "./database.ts";
import { secretSalesFor } from "./sales.ts";

// The tests of the tools are in isolation.test.ts. This file asks Postgres directly: it acts as
// one company against every table and tries every kind of command on another company's rows.

const ALI = "ali-traders";
const BLUE = "blue-boxes";
let url: string;

/** Every table with a company in it, read from Postgres, so a new table is tested by itself. */
const companyTables = async (db: Client): Promise<string[]> =>
	(await db.query(
		`SELECT c.oid::regclass::text AS name FROM pg_class AS c JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attname = 'org_id'
		 WHERE c.relkind IN ('r', 'p') AND c.relnamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace) ORDER BY 1`,
	)).rows.map((r) => r.name);

/**
 * A database with two companies in every table. Its tables belong to an ordinary role without
 * BYPASSRLS, which has every other right on them. So only the policies can stop it, and the
 * owner's own tables are covered too.
 */
async function twoCompanies(): Promise<string> {
	const address = await migratedDatabase();
	await withDatabase(address, async (db) => {
		await db.query("DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'plain_owner') THEN CREATE ROLE plain_owner NOBYPASSRLS; END IF; END $$");
		await seedCompany(db, ALI);
		await secretSalesFor(db, BLUE);
		// The seed leaves these older staging tables alone, so both companies get a row here.
		for (const org of [ALI, BLUE]) {
			await db.query("INSERT INTO staging.sales_1nf VALUES ($1, 'SECRET-1', '2026-06-15', 'Secret Customer', 'hidden@secret.example', 'Secretville', 'Secret Product', 'Secret Category', 99999, 1)", [org]);
			await db.query("INSERT INTO staging.orders_2nf VALUES ($1, 'SECRET-1', '2026-06-15', 'Secret Customer', 'hidden@secret.example', 'Secretville')", [org]);
			await db.query("INSERT INTO staging.products_2nf VALUES ($1, 'Secret Product', 'Secret Category', 99999)", [org]);
			await db.query("INSERT INTO staging.order_items_2nf VALUES ($1, 'SECRET-1', 'Secret Product', 99999, 1)", [org]);
		}
		for (const org of ["demo-company", ALI, BLUE]) await db.query("INSERT INTO company_settings (org_id, currency, fiscal_year_start, updated_by) VALUES ($1, 'USD', 1, 'somebody')", [org]);
		await db.query("GRANT USAGE ON SCHEMA public, staging TO plain_owner");
		for (const table of await companyTables(db)) await db.query(`ALTER TABLE ${table} OWNER TO plain_owner`);
	});
	return address;
}

/** Acts as one company (or as nobody) in every table, and lists everything that should not have worked. */
const leaks = (address: string, me: string | null, other: string): Promise<string[]> =>
	withDatabase(address, async (db) => {
		const found: string[] = [];
		const tables = await companyTables(db);
		/** Runs one command as the plain role and undoes it. Gives the number of rows, or "refused". */
		const attempt = async (sql: string, ...values: unknown[]): Promise<number | string> => {
			await db.query("BEGIN");
			try {
				await db.query("SET LOCAL ROLE plain_owner");
				if (me) await setTenant(db, me);
				return (await db.query(sql, values)).rowCount ?? 0;
			} catch (error) {
				if (!/row-level security/.test((error as Error).message)) return `failed: ${(error as Error).message}`;
				return "refused";
			} finally {
				await db.query("ROLLBACK");
			}
		};
		for (const table of tables) {
			const expected: [what: string, should: number | string, did: number | string][] = [
				["read another company's rows", 0, await attempt(`SELECT FROM ${table} WHERE org_id = $1`, other)],
				["read every row", me ? await countOf(db, table, me) : 0, await attempt(`SELECT FROM ${table}`)],
				["change another company's rows", 0, await attempt(`UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, other)],
				["delete another company's rows", 0, await attempt(`DELETE FROM ${table} WHERE org_id = $1`, other)],
				["add a row to another company", "refused", await attempt(`INSERT INTO ${table} OVERRIDING SYSTEM VALUE SELECT (json_populate_record(NULL::${table}, $1)).*`, await sampleOf(db, table, other))],
			];
			if (me) expected.push(["give its own rows to another company", "refused", await attempt(`UPDATE ${table} SET org_id = $1`, other)]);
			for (const [what, should, did] of expected) if (did !== should) found.push(`${table}: ${what}: ${did}, should be ${should}`);
		}
		return found;
	});
// These two run as the superuser of the test Postgres, who skips the policies and so knows the truth.
const countOf = async (db: Client, table: string, org: string): Promise<number> => (await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [org])).rows[0].n;
const sampleOf = async (db: Client, table: string, org: string): Promise<string> => JSON.stringify((await db.query(`SELECT to_json(t) AS row FROM ${table} AS t WHERE org_id = $1 LIMIT 1`, [org])).rows[0].row);

beforeAll(async () => {
	url = await twoCompanies();
});

describe("the data matrix", () => {
	it("has rows of both companies in every table, or it would prove nothing", async () => {
		await withDatabase(url, async (db) => {
			const tables = await companyTables(db);
			expect(tables).toHaveLength(11);
			for (const table of tables) for (const org of ["demo-company", ALI, BLUE]) expect(await countOf(db, table, org), `${table} ${org}`).toBeGreaterThan(0);
		});
	});

	it.each<[string, string | null, string]>([
		["Ali Traders, against Blue Boxes", ALI, BLUE],
		["Blue Boxes, against Ali Traders' demo data", BLUE, "demo-company"],
		["nobody, because no company was set", null, BLUE],
	])("finds no way in for %s", async (_who, me, other) => {
		expect(await leaks(url, me, other)).toEqual([]);
	});

	it("catches a planted policy that lets anybody write anywhere", async () => {
		const planted = await twoCompanies();
		await withDatabase(planted, (db) => db.query("ALTER POLICY own_company_only ON orders WITH CHECK (true)"));
		const found = (await leaks(planted, ALI, BLUE)).join("\n");
		expect(found).toContain("orders: give its own rows to another company");
		expect(found).toContain("orders: add a row to another company");
	});

	it("catches a table without FORCE, whose owner would see everything", async () => {
		const planted = await twoCompanies();
		await withDatabase(planted, (db) => db.query("ALTER TABLE products NO FORCE ROW LEVEL SECURITY"));
		expect((await leaks(planted, null, BLUE)).join("\n")).toContain("products: read every row");
	});
});

describe("the rules in the database", () => {
	const rows = (sql: string, ...values: unknown[]) => withDatabase(url, async (db) => (await db.query(sql, values)).rows);
	const RULE = "(org_id = current_setting('app.tenant_id'::text, true))";

	it("are the same on every table: enabled, forced, for every role and every command", async () => {
		const tables = await withDatabase(url, companyTables);
		const policies = await rows(
			`SELECT c.oid::regclass::text AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced, p.polcmd AS command, p.polroles::text AS roles,
				pg_get_expr(p.polqual, p.polrelid) AS using, pg_get_expr(p.polwithcheck, p.polrelid) AS check
			 FROM pg_class AS c LEFT JOIN pg_policy AS p ON p.polrelid = c.oid WHERE c.oid = ANY($1::text[]::regclass[]) ORDER BY 1`,
			tables,
		);
		expect(policies).toEqual(tables.map((name) => ({ name, enabled: true, forced: true, command: "*", roles: "{0}", using: RULE, check: RULE })));
	});

	it("leave no table out: only the migration history has no company", async () => {
		const others = await rows(
			`SELECT oid::regclass::text AS name FROM pg_class AS c WHERE relkind IN ('r', 'p') AND relnamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
				AND NOT EXISTS (SELECT FROM pg_attribute AS a WHERE a.attrelid = c.oid AND a.attname = 'org_id')`,
		);
		expect(others).toEqual([{ name: "schema_migrations" }]);
	});

	it("let nobody TRUNCATE, not even the owner", async () => {
		const holders = await rows(
			"SELECT c.oid::regclass::text AS name, a.grantee::regrole::text AS role FROM pg_class AS c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) AS a WHERE c.oid = ANY($1::text[]::regclass[]) AND a.privilege_type = 'TRUNCATE'",
			await withDatabase(url, companyTables),
		);
		expect(holders).toEqual([]);
		await expect(
			withDatabase(url, async (db) => {
				await db.query("SET ROLE plain_owner");
				await db.query("TRUNCATE order_items");
			}),
		).rejects.toThrow("permission denied");
	});

	it("can't be avoided through a view or a function with somebody else's rights", async () => {
		// A view reads with its owner's rights unless it is security_invoker. A materialized view is a copy that no policy guards.
		const views = await rows(
			`SELECT oid::regclass::text AS name FROM pg_class WHERE relkind IN ('v', 'm') AND relnamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
				AND has_table_privilege($1, oid, 'SELECT') AND (relkind = 'm' OR NOT coalesce(reloptions::text ~ 'security_invoker=(true|on|1)', false))`,
			CONNECTOR_ROLE,
		);
		expect(views).toEqual([]);
		// A SECURITY DEFINER function runs with its owner's rights, and the owner may skip the policies.
		const functions = await rows(
			"SELECT oid::regprocedure::text AS name FROM pg_proc WHERE prosecdef AND pronamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace) AND has_function_privilege($1, oid, 'EXECUTE')",
			CONNECTOR_ROLE,
		);
		expect(functions).toEqual([]);
	});
});

describe("the seed script", () => {
	it("works as an owner that obeys the policies, because it sets the company itself", async () => {
		await withDatabase(await twoCompanies(), async (db) => {
			await db.query("SET ROLE plain_owner");
			expect((await seedCompany(db, "new-company")).order_items).toBe(142);
			await expect(seedCompany(db, "new-company")).rejects.toThrow("already has data");
		});
	});
});
