import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { forTenant } from "../src/db/for-tenant.ts";
import { setTenant, withDatabase } from "../src/db/client.ts";
import { QUESTION_NAMES } from "../src/sales/questions.ts";
import { TABLES } from "../src/tools/describe-schema.ts";
import { migrate } from "./auth.ts";
import { connect, mockClaude, newPerson } from "./connect.ts";
import { callTool, rpc, useToken } from "./mcp.ts";
import { demoSalesFor, useOwnDatabase } from "./sales.ts";

type Row = Record<string, string | number | null>;
type Line = { order: string; date: string; customer: string; city: string; product: string; category: string; cents: number; quantity: number };

let orgId: string;
let ownerUrl: string;
let emptyToken: string;
let lines: Line[]; // the flat sheet taken apart in JavaScript, to check the SQL against

const answer = async (args: Record<string, unknown>, token?: string) => {
	const result = await callTool("answer_business_question", args, token);
	expect(result.isError, result.content[0]?.text).toBeFalsy();
	return { ...(result.structuredContent as { rows: Row[]; more: boolean; salesRecorded: object | null }), text: result.content[0]!.text };
};

/** Adds up cents per key, largest first, as the SQL should. */
function totals(of: Line[], key: (line: Line) => string): [string, number][] {
	const sums = new Map<string, number>();
	for (const line of of) sums.set(key(line), (sums.get(key(line)) ?? 0) + line.cents * line.quantity);
	return [...sums].map(([k, cents]): [string, number] => [k, cents / 100]).sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
}

beforeAll(async () => {
	await migrate();
	mockClaude();
	const sana = await newPerson("sales@example.com");
	orgId = `personal-${sana.id}`;
	ownerUrl = await useOwnDatabase(demoSalesFor(orgId));
	useToken(await connect(sana));
	emptyToken = await connect(await newPerson("new@example.com"));

	const { rows } = await withDatabase(ownerUrl, (db) => db.query("SELECT *, order_date::text AS day FROM staging.flat_sales WHERE org_id = $1", [orgId]));
	lines = rows.flatMap((r) => {
		const [categories, prices, quantities] = [r.category.split(", "), r.unit_price.split(", "), r.quantity.split(", ")];
		return r.product_name.split(", ").map((product: string, i: number): Line => ({
			order: r.order_number,
			date: r.day,
			customer: r.customer_name,
			city: r.customer_name === "Corner Cafe" ? "Dallas" : r.customer_city, // the sheet's known mistake
			product,
			category: categories[i],
			cents: Math.round(Number(prices[i]) * 100),
			quantity: Number(quantities[i]),
		}));
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("the list of tools", () => {
	it("has the sales and company tools, says honestly which ones write, and none takes SQL or a company", async () => {
		type Tool = { name: string; annotations: object; inputSchema: { properties?: Record<string, { enum?: string[] }> } };
		const { tools } = (await rpc<{ tools: Tool[] }>("tools/list", {})).result!;
		const writes: Record<string, { destructiveHint: boolean; idempotentHint: boolean }> = {
			create_order: { destructiveHint: false, idempotentHint: true }, // only adds, and the order key stops a second one
			invite_member: { destructiveHint: false, idempotentHint: false }, // a new link each time
			update_company_settings: { destructiveHint: true, idempotentHint: true },
			change_member_role: { destructiveHint: true, idempotentHint: true },
			remove_member: { destructiveHint: true, idempotentHint: true },
		};
		const reads = ["answer_business_question", "compare_designs", "describe_schema", "get_company_settings", "get_sales_summary", "list_company_members", "list_my_companies", "list_orders"];
		expect(tools.map((t) => t.name).sort()).toEqual([...reads, ...Object.keys(writes)].sort());
		for (const tool of tools) {
			expect(tool.annotations, tool.name).toMatchObject(writes[tool.name] ? { readOnlyHint: false, ...writes[tool.name] } : { readOnlyHint: true, destructiveHint: false, idempotentHint: true });
			for (const input of Object.keys(tool.inputSchema.properties ?? {})) expect(input).not.toMatch(/sql|query|org|user|company|tenant/i);
		}
		const questions = tools.find((t) => t.name === "answer_business_question")!.inputSchema.properties!.question!.enum;
		expect(questions).toEqual(QUESTION_NAMES);
		expect(questions).toHaveLength(7);
	});
});

describe("describe_schema", () => {
	it("describes every table the migrations made, with its keys and this company's row counts", async () => {
		const { rows } = await withDatabase(ownerUrl, (db) =>
			db.query("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_name NOT IN ('schema_migrations', 'company_settings')" /* neither holds sales */),
		);
		expect(Object.keys(TABLES).filter((name) => !name.includes(".")).sort()).toEqual(rows.map((r) => r.name).sort());

		const result = await callTool("describe_schema", {});
		const { tables } = result.structuredContent as { tables: { name: string; rows: number; columns: object[]; rules: string[] }[] };
		expect(tables.map((t) => [t.name, t.rows])).toEqual([["customers", 11], ["categories", 5], ["products", 14], ["orders", 74], ["order_items", 142], ["staging.flat_sales", 135]]);
		const orders = tables.find((t) => t.name === "orders")!;
		expect(orders.columns).toContainEqual({ name: "order_date", type: "date", required: true });
		expect(orders.rules).toContain("PRIMARY KEY (org_id, order_id)");
		expect(orders.rules).toContain("FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)");
		expect(result.content[0]?.text).toContain("price charged that day");
	});
});

describe("answer_business_question", () => {
	it("adds up revenue by category, city and order as the sheet does", async () => {
		const expected = {
			revenue_by_category: ["category", totals(lines, (l) => l.category)],
			revenue_by_city: ["city", totals(lines, (l) => l.city)],
			largest_orders: ["order_number", totals(lines, (l) => l.order).slice(0, 50)],
		} as const;
		for (const [question, [key, rows]] of Object.entries(expected)) {
			const { rows: got } = await answer({ question, limit: 50 });
			expect(got.map((r) => [r[key], r.revenue]), question).toEqual(rows);
		}
	});

	it("works out the average order", async () => {
		const orders = new Set(lines.map((l) => l.order)).size;
		const revenue = lines.reduce((sum, l) => sum + l.cents * l.quantity, 0) / 100;
		expect((await answer({ question: "average_order_value" })).rows).toEqual([{ orders, revenue, average_order_value: Math.round((revenue / orders) * 100) / 100 }]);
	});

	it("finds price changes, unsold products and customers who stopped ordering", async () => {
		const cola = (await answer({ question: "price_changes" })).rows.find((r) => r.product === "Cola 24-pack");
		expect(cola).toEqual({ product: "Cola 24-pack", lowest_price: 14.4, highest_price: 15.2, current_price: 15.2 });

		const period = { from: "2026-10-01", to: "2026-12-31" };
		const inPeriod = lines.filter((l) => l.date >= period.from);
		const missing = (key: "product" | "customer") => [...new Set(lines.map((l) => l[key]))].filter((name) => !inPeriod.some((l) => l[key] === name)).sort();
		expect((await answer({ question: "products_without_sales", ...period })).rows.map((r) => r.product)).toEqual(missing("product"));
		const quiet = (await answer({ question: "customers_without_orders", ...period })).rows;
		expect(quiet.map((r) => r.customer)).toEqual(missing("customer"));
		expect(quiet).toContainEqual({ customer: "Harbor Books", last_order: "2026-09-17" });
	});

	it("includes both the first and the last day of the period", async () => {
		const day = lines[0]!.date;
		const { rows } = await answer({ question: "average_order_value", from: day, to: day });
		expect(rows[0]?.orders).toBe(new Set(lines.filter((l) => l.date === day).map((l) => l.order)).size);
	});

	it("says when there are more rows", async () => {
		const few = await answer({ question: "largest_orders", limit: 3 });
		expect(few.rows).toHaveLength(3);
		expect(few.more).toBe(true);
		expect(few.text).toContain("There are more rows");
		expect((await answer({ question: "revenue_by_category", limit: 5 })).more).toBe(false);
	});

	it("tells an empty period, a good empty answer and a company with no data apart", async () => {
		const before = await answer({ question: "revenue_by_city", to: "2025-12-31" });
		expect(before.rows).toEqual([]);
		expect(before.text).toContain("the answer is zero");
		expect(before.salesRecorded).toEqual({ first: "2026-01-02", last: "2026-12-19" });

		expect((await answer({ question: "products_without_sales" })).text).toContain("Every product in the catalog was sold");

		const none = await answer({ question: "revenue_by_city" }, emptyToken);
		expect(none.salesRecorded).toBeNull();
		expect(none.text).toContain("no sales on record yet");
	});

	it("refuses SQL, unknown questions, bad dates and a backwards period", async () => {
		const query = vi.spyOn((await import("pg")).Client.prototype, "query");
		for (const args of [
			{ question: "SELECT * FROM customers" },
			{ question: "revenue_by_city; DROP TABLE orders" },
			{ question: "toString" },
			{ question: "period_total" }, // only get_sales_summary uses this one
			{},
			{ question: "revenue_by_city", from: "2026-01-01'; DROP TABLE orders; --" },
			{ question: "revenue_by_city", from: "2026-02-30" },
			{ question: "revenue_by_city", from: "2026-02-01", to: "2026-01-01" },
			{ question: "revenue_by_city", limit: 1000 },
		]) {
			expect((await callTool("answer_business_question", args)).isError, JSON.stringify(args)).toBe(true);
		}
		expect(query).not.toHaveBeenCalled(); // refused before the database heard anything
	});
});

describe("compare_designs", () => {
	it("shows the two cities, and what they do to revenue by city", async () => {
		const result = await callTool("compare_designs", {});
		const output = result.structuredContent as { same: boolean; rows: { name: string; same: boolean }[]; anomalies: object };
		expect(output.same).toBe(false);
		expect(output.rows.filter((r) => !r.same).map((r) => r.name).sort()).toEqual(["Austin", "Dallas"]);
		expect(output.anomalies).toMatchObject({
			update: [{ customer: "Corner Cafe", citiesInSpreadsheet: [{ city: "Dallas", rows: 27 }, { city: "Austin", rows: 5 }], cityNow: "Dallas" }],
			delete: { customers: ["Harbor Books"], products: ["Gift Wrap Roll 50m"] },
			rowsWithLists: 5,
		});
		expect(result.content[0]?.text).toContain("Corner Cafe has Dallas on 27 rows and Austin on 5 rows");
	});

	it("gives the same revenue from both designs where the sheet has no mistake", async () => {
		for (const question of ["revenue_by_category", "top_products", "monthly_revenue"]) {
			const output = (await callTool("compare_designs", { question })).structuredContent as { same: boolean; rows: unknown[] };
			expect(output.same, question).toBe(true);
			expect(output.rows.length, question).toBeGreaterThan(4);
		}
	});

	it("has nothing to compare for a company with no sales", async () => {
		expect((await callTool("compare_designs", {}, emptyToken)).content[0]?.text).toContain("nothing to compare");
	});
});

describe("reading a company's data", () => {
	const tenant = () => ({ userId: "u", orgId, role: "member" as const, tier: "shared" as const, database: "HYPERDRIVE", requestId: crypto.randomUUID(), app: "test" });

	it("can't change anything, because Postgres refuses", async () => {
		await expect(forTenant(tenant(), (db) => db.query("DELETE FROM order_items WHERE org_id = $1"))).rejects.toThrow("read-only transaction");
	});

	it("forgets the company when the transaction ends, so a shared connection can't leak it", async () => {
		await withDatabase(ownerUrl, async (db) => {
			const company = async () => (await db.query("SELECT current_setting('app.tenant_id', true) AS company")).rows[0].company as string | null;
			for (const end of ["COMMIT", "ROLLBACK"]) {
				await db.query("BEGIN");
				await setTenant(db, orgId);
				expect(await company()).toBe(orgId);
				await db.query(end);
				expect(await company()).toBeFalsy();
			}
		});
	});

	it("turns a database failure into a plain message, and logs the real one", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn((await import("pg")).Client.prototype, "connect").mockImplementation(() => Promise.reject(new Error("internal detail")));
		for (const [tool, args] of [["describe_schema", {}], ["answer_business_question", { question: "revenue_by_city" }], ["list_orders", {}], ["get_sales_summary", { by: "month" }], ["compare_designs", {}]] as const) {
			const result = await callTool(tool, args);
			expect(result.isError).toBe(true);
			expect(result.content[0]?.text).toContain("could not be reached");
			expect(JSON.stringify(result)).not.toContain("internal detail");
			expect(log).toHaveBeenCalledWith(`${tool}: database error`, { orgId, requestId: expect.any(String), message: "internal detail" });
		}
	});
});
