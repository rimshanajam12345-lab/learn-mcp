import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DATABASES } from "../db/databases.ts";
import { migrateAll } from "../db/migrate-all.ts";
import { migrationStatus, type Migration } from "../db/migrate.ts";
import { withDatabase } from "../src/db/client.ts";
import { addOtherAdmin, addCompany, migrate } from "./auth.ts";
import { connect, mockClaude, newPerson, type Person } from "./connect.ts";
import { emptyDatabase } from "./database.ts";
import { callTool, type ToolResult } from "./mcp.ts";
import { demoSalesFor, secretSalesFor, useOwnDatabase } from "./sales.ts";

// Ali Traders is a small distributor in the shared database. Big Retail has its own.
let amna: Person;
let ali: string;
let retail: string;
let sharedUrl: string;
let dedicatedUrl: string;

const ORDER = { order_key: "0b5e55ed-0000-4000-8000-000000000007", customer: "Secret Customer", items: [{ product: "Secret Product", quantity: 2 }] };
const matching = async (token: string) => (await callTool("list_orders", { limit: 1 }, token)).structuredContent?.matching;
const ordersIn = (url: string, orgId: string): Promise<number> =>
	withDatabase(url, async (db) => (await db.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId])).rows[0].n);
const setRow = (sql: string) => env.DB.prepare(sql).run();

beforeAll(async () => {
	await migrate();
	mockClaude();
	amna = await newPerson("amna@example.com");
	await addCompany("ali-traders", "Ali Traders", amna.id, "admin");
	await addCompany("big-retail", "Big Retail", amna.id, "admin", "HYPERDRIVE_RETAILER");
	ali = await connect(amna, "ali-traders");
	retail = await connect(amna, "big-retail");
	sharedUrl = await useOwnDatabase(demoSalesFor("ali-traders"));
	dedicatedUrl = await useOwnDatabase((db) => secretSalesFor(db, "big-retail"), "HYPERDRIVE_RETAILER");
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("each company's calls reach its own database", () => {
	it("reads the shared database for one company and the dedicated one for the other", async () => {
		expect(await matching(ali)).toBe(74);
		expect(await matching(retail)).toBe(1);
		// Each database really holds only its own company's orders.
		expect(await ordersIn(sharedUrl, "big-retail")).toBe(0);
		expect(await ordersIn(dedicatedUrl, "ali-traders")).toBe(0);
	});

	it("saves the retailer's order in its own database and nowhere else", async () => {
		const saved = await callTool("create_order", ORDER, retail);
		expect(saved.isError, JSON.stringify(saved)).toBeFalsy();
		expect(await ordersIn(dedicatedUrl, "big-retail")).toBe(2);
		expect(await ordersIn(sharedUrl, "big-retail")).toBe(0);
	});

	it("shows no rows if a company is ever sent to the wrong database, because the policies are there too", async () => {
		const shared = env.HYPERDRIVE;
		const own = (env as unknown as Record<string, Hyperdrive>).HYPERDRIVE_RETAILER!;
		try {
			(env as { HYPERDRIVE: Hyperdrive }).HYPERDRIVE = own; // a mistake in the setup
			expect(await matching(ali)).toBe(0);
		} finally {
			(env as { HYPERDRIVE: Hyperdrive }).HYPERDRIVE = shared;
		}
	});

	it("keeps the tier and the database out of every tool's code, and out of its answers", async () => {
		const source = import.meta.glob<string>("../src/{tools,sales}/**/*.ts", { query: "?raw", import: "default", eager: true });
		expect(Object.keys(source).length).toBeGreaterThan(8);
		for (const [file, text] of Object.entries(source)) {
			expect(text, file).not.toMatch(/\btier\b|HYPERDRIVE|router\.ts|tenant\.database|enterprise/);
		}
		const keys = (result: ToolResult) => Object.keys(result.structuredContent!).sort();
		expect(keys(await callTool("get_sales_summary", { by: "month" }, retail))).toEqual(keys(await callTool("get_sales_summary", { by: "month" }, ali)));
	});
});

describe("a company that isn't set up is refused, never guessed", () => {
	const refusedEverywhere = async (): Promise<unknown[]> => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		for (const [tool, args] of [["list_orders", {}], ["create_order", { ...ORDER, order_key: crypto.randomUUID() }], ["list_company_members", {}]] as const) {
			await expect(callTool(tool, args, retail), tool).rejects.toThrow("your company's setup is not complete, please contact your admin");
		}
		return log.mock.calls.map(([line]) => line);
	};

	it("refuses when the row is missing, saves nothing, and logs the company for an operator", async () => {
		const before = [await ordersIn(sharedUrl, "big-retail"), await ordersIn(dedicatedUrl, "big-retail")];
		await setRow("DELETE FROM tenants WHERE org_id = 'big-retail'");
		const lines = await refusedEverywhere();
		expect(lines).toHaveLength(3);
		expect(lines[0]).toMatchObject({ event: "tenant_not_set_up", orgId: "big-retail", requestId: expect.any(String) });
		expect(JSON.stringify(lines)).not.toMatch(/example\.com|Secret/);
		expect([await ordersIn(sharedUrl, "big-retail"), await ordersIn(dedicatedUrl, "big-retail")]).toEqual(before);
		expect(await matching(ali)).toBe(74); // nobody else is affected

		// Adding the row fixes it at once, with the same token.
		await setRow("INSERT INTO tenants VALUES ('big-retail', 'enterprise', 'HYPERDRIVE_RETAILER')");
		expect(await matching(retail)).toBe(2);
	});

	it("refuses when the row names a database the server isn't connected to", async () => {
		await setRow("UPDATE tenants SET database_binding = 'HYPERDRIVE_TYPO' WHERE org_id = 'big-retail'");
		await refusedEverywhere();
		await setRow("UPDATE tenants SET database_binding = 'HYPERDRIVE_RETAILER' WHERE org_id = 'big-retail'");
	});
});

describe("the tenants table", () => {
	it("refuses a company that is created without a row", async () => {
		const create = env.DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES ('no-row', 'No Row', 'no-row', '2027-01-02')");
		await expect(create.run()).rejects.toThrow("tenants row first");
	});

	it("loses a company's row when the company is deleted", async () => {
		await addCompany("short-lived", "Short Lived", amna.id, "admin");
		await setRow("DELETE FROM organization WHERE id = 'short-lived'");
		expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM tenants WHERE org_id = 'short-lived'").first("n")).toBe(0);
	});

	it("refuses an enterprise company in the shared database, and two companies in one dedicated database", async () => {
		await expect(setRow("UPDATE tenants SET tier = 'enterprise' WHERE org_id = 'ali-traders'")).rejects.toThrow("CHECK");
		await expect(setRow("UPDATE tenants SET tier = 'shared' WHERE org_id = 'big-retail'")).rejects.toThrow("CHECK");
		await expect(setRow("UPDATE tenants SET tier = 'enterprise', database_binding = 'HYPERDRIVE_RETAILER' WHERE org_id = 'ali-traders'")).rejects.toThrow("UNIQUE");
	});

	it("gives a new person's own company a shared row, and never repairs a lost one by itself", async () => {
		const own = `personal-${amna.id}`;
		const row = () => env.DB.prepare("SELECT tier, database_binding FROM tenants WHERE org_id = ?").bind(own).first();
		expect(await row()).toEqual({ tier: "shared", database_binding: "HYPERDRIVE" });
		await env.DB.prepare("DELETE FROM tenants WHERE org_id = ?").bind(own).run();
		for (const company of [own, "ali-traders", "big-retail"]) await addOtherAdmin(company);
		await env.DB.prepare("DELETE FROM member WHERE userId = ?").bind(amna.id).run();
		expect((await amna.browser.post("/sign-in/email", { email: amna.email, password: "correct-horse-battery" })).status).toBe(200);
		expect(await row()).toBeNull();
	});
});

describe("one command migrates every company database", () => {
	const files: Migration[] = [
		{ name: "0001_one.sql", sql: "CREATE TABLE one (id int)" },
		{ name: "0002_two.sql", sql: "CREATE TABLE two (id int)" },
	];

	it("lists every database the server can be routed to, for dev and for live", () => {
		const bound = Object.keys(env).filter((name) => name.startsWith("HYPERDRIVE")).sort();
		expect(bound).toContain("HYPERDRIVE_RETAILER");
		for (const use of ["dev", "live"]) {
			expect(Object.values(DATABASES).filter((d) => d.use === use).map((d) => d.binding).sort(), use).toEqual(bound);
		}
	});

	it("brings databases at different versions to the same one", async () => {
		const [a, b] = [await emptyDatabase(), await emptyDatabase()];
		await migrateAll([{ name: "a", url: a }], files.slice(0, 1), () => {});
		const lines: string[] = [];
		await migrateAll([{ name: "a", url: a }, { name: "b", url: b }], files, (line) => lines.push(line));
		expect(lines).toEqual(["a: ran 0002_two.sql.", "b: ran 0001_one.sql, 0002_two.sql."]);
		for (const url of [a, b]) expect((await migrationStatus(url, files)).pending).toEqual([]);
	});

	it("changes nothing when one database can't be reached, and says which", async () => {
		const good = await emptyDatabase();
		const gone = new URL(good);
		gone.pathname = "/no_such_database";
		await expect(migrateAll([{ name: "good", url: good }, { name: "gone", url: gone.href }], files, () => {})).rejects.toThrow("gone: ");
		expect((await migrationStatus(good, files)).applied).toEqual([]);
	});

	it("refuses the same address under two names", async () => {
		const url = await emptyDatabase();
		await expect(migrateAll([{ name: "a", url }, { name: "b", url }], files, () => {})).rejects.toThrow("a and b have the same address");
		expect((await migrationStatus(url, files)).applied).toEqual([]);
	});
});
