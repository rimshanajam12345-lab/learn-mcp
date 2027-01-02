import { beforeAll, describe, expect, it } from "vitest";
import { withDatabase } from "../src/db/client.ts";
import { migrate } from "./auth.ts";
import { connect, mockClaude, newPerson } from "./connect.ts";
import { callTool, useToken } from "./mcp.ts";
import { demoSalesFor, useOwnDatabase } from "./sales.ts";

type Order = { order_number: string; order_date: string; customer: string; products: number; units: number; total: number };
type Page = { matching: number; orders: Order[]; nextCursor?: string };
type Summary = { total: object; rows: { name: string; email?: string; orders: number; units: number; revenue: number }[]; more: boolean };
type Line = { number: string; date: string; customer: string; email: string; product: string; quantity: number; cents: number };

let ownerUrl: string;
let bigToken: string; // a company with 5,000 orders
let lines: Line[]; // read with a plain query, and added up in JavaScript to check the tools

const call = async <T>(tool: string, args: Record<string, unknown>, token?: string): Promise<T & { text: string }> => {
	const result = await callTool(tool, args, token);
	expect(result.isError, result.content[0]?.text).toBeFalsy();
	return { ...(result.structuredContent as T), text: result.content[0]!.text };
};
const list = (args: Record<string, unknown> = {}, token?: string) => call<Page>("list_orders", args, token);
const summary = (args: Record<string, unknown>) => call<Summary>("get_sales_summary", args);

/** Follows nextCursor to the end. */
async function allPages(args: Record<string, unknown> = {}, token?: string): Promise<Order[][]> {
	const pages: Order[][] = [];
	let cursor: string | undefined;
	do {
		const page = await list({ ...args, cursor }, token);
		pages.push(page.orders);
		cursor = page.nextCursor;
	} while (cursor);
	return pages;
}
const figures = (of: Line[]) => ({
	orders: new Set(of.map((l) => l.number)).size,
	units: of.reduce((sum, l) => sum + l.quantity, 0),
	revenue: of.reduce((sum, l) => sum + l.quantity * l.cents, 0) / 100,
});

beforeAll(async () => {
	await migrate();
	mockClaude();
	const [sana, big] = [await newPerson("orders@example.com"), await newPerson("big@example.com")];
	const bigCompany = `personal-${big.id}`;
	ownerUrl = await useOwnDatabase(async (db) => {
		await demoSalesFor(`personal-${sana.id}`)(db);
		await demoSalesFor(bigCompany)(db);
		// Thirty orders share each day, so pages often end in the middle of one.
		await db.query(
			`INSERT INTO orders (org_id, order_number, customer_id, order_date)
			 SELECT $1, 'BIG-' || lpad(n::text, 5, '0'), (SELECT min(customer_id) FROM customers WHERE org_id = $1), date '2025-01-01' + n / 30
			 FROM generate_series(1, 5000 - 74) AS n`,
			[bigCompany],
		);
	});
	useToken(await connect(sana));
	bigToken = await connect(big);
	const { rows } = await withDatabase(ownerUrl, (db) =>
		db.query(
			`SELECT o.order_number AS number, o.order_date::text AS date, c.name AS customer, c.email, p.name AS product, i.quantity, (i.unit_price * 100)::int AS cents
			 FROM order_items AS i JOIN orders AS o USING (org_id, order_id) JOIN customers AS c USING (org_id, customer_id) JOIN products AS p USING (org_id, product_id)
			 WHERE org_id = $1`,
			[`personal-${sana.id}`],
		),
	);
	lines = rows;
});

describe("list_orders", () => {
	it("gives the newest 50 orders first, and says how many there are", async () => {
		const page = await list({}, bigToken);
		expect(page.orders).toHaveLength(50);
		expect(page.matching).toBe(5000);
		expect(page.nextCursor).toBeTruthy();
		expect(page.text).toContain("50 of 5000 matching orders");
	});

	it("shows each of 5,000 orders exactly once, in order, across all the pages", async () => {
		const pages = await allPages({}, bigToken);
		expect(pages).toHaveLength(100);
		const keys = pages.flat().map((o) => `${o.order_date} ${o.order_number}`);
		expect(new Set(keys).size).toBe(5000);
		expect(keys).toEqual([...keys].sort().reverse());
	}, 60_000);

	it("keeps a full page small", async () => {
		const result = await callTool("list_orders", {}, bigToken);
		expect(JSON.stringify(result).length).toBeLessThan(16_000);
	});

	it("shows nothing twice when a new order comes in between two pages", async () => {
		const first = await list({ limit: 5 }, bigToken);
		await withDatabase(ownerUrl, (db) =>
			db.query(
				`INSERT INTO orders (org_id, order_number, customer_id, order_date)
				 SELECT org_id, 'NEW-1', customer_id, '2026-12-30' FROM orders WHERE order_number = 'BIG-00001'`,
			),
		);
		const second = await list({ limit: 5, cursor: first.nextCursor }, bigToken);
		await withDatabase(ownerUrl, (db) => db.query("DELETE FROM orders WHERE order_number = 'NEW-1'"));
		const seen = [...first.orders, ...second.orders].map((o) => o.order_number);
		expect(new Set(seen).size).toBe(10);
		expect(seen).not.toContain("NEW-1");
	});

	it("adds up each order correctly", async () => {
		for (const order of (await allPages()).flat()) {
			const own = lines.filter((l) => l.number === order.order_number);
			const { units, revenue } = figures(own);
			expect(order).toEqual({ order_number: own[0]!.number, order_date: own[0]!.date, customer: own[0]!.customer, products: own.length, units, total: revenue });
		}
	});

	it.each<[string, Record<string, string>, (l: Line) => boolean]>([
		["period, with both days included", { from: "2026-03-01", to: "2026-04-30" }, (l) => l.date >= "2026-03-01" && l.date <= "2026-04-30"],
		["part of a customer's name", { customer: "CORNER" }, (l) => l.customer === "Corner Cafe"],
		["a customer's email", { customer: "orders@cornercafe.example" }, (l) => l.customer === "Corner Cafe"],
		["product", { product: "cola" }, (l) => l.product.toLowerCase().includes("cola")],
		["all of them together", { from: "2026-07-01", customer: "corner", product: "tea" }, (l) => l.date >= "2026-07-01" && l.customer === "Corner Cafe" && l.product.toLowerCase().includes("tea")],
	])("filters by %s, on every page", async (_what, filters, matches) => {
		const expected = [...new Set(lines.filter(matches).map((l) => l.number))].sort();
		const pages = await allPages({ ...filters, limit: 3 });
		expect(pages.flat().map((o) => o.order_number).sort()).toEqual(expected);
		expect((await list(filters)).matching).toBe(expected.length);
	});

	it("treats % and _ as plain text, and explains an empty result", async () => {
		for (const customer of ["%", "_"]) expect((await list({ customer })).orders).toEqual([]);
		expect((await list({ product: "no such thing" })).text).toContain("No orders match");
	});

	it("lets an app that reads only the text get the next page", async () => {
		const first = await list({ limit: 5 }, bigToken);
		const cursor = /this cursor: (\S+)$/m.exec(first.text)?.[1];
		expect(cursor).toBe(first.nextCursor);
		const second = await list({ limit: 5, cursor }, bigToken);
		expect(second.orders).toHaveLength(5);
		expect(second.orders.filter((o) => first.orders.some((f) => f.order_number === o.order_number))).toEqual([]);

		// The last page offers no cursor.
		const page1 = await list();
		expect(page1.text).toContain(`this cursor: ${page1.nextCursor}`);
		expect((await list({ cursor: page1.nextCursor })).text).not.toContain("this cursor");
	});

	it("refuses a made-up cursor, a backwards period and more than 50, with a way forward", async () => {
		const made = Buffer.from(JSON.stringify(["2026-01-01' OR 1=1 --", "x"])).toString("base64url");
		for (const cursor of ["nonsense", made]) {
			const result = await callTool("list_orders", { cursor });
			expect(result.isError).toBe(true);
			expect(result.content[0]?.text).toContain("leave cursor out to start again");
		}
		expect((await callTool("list_orders", { from: "2026-02-01", to: "2026-01-01" })).content[0]?.text).toContain("Swap the two dates");
		expect((await callTool("list_orders", { limit: 51 })).isError).toBe(true);
	});

	it("can use an index to start at the cursor", async () => {
		const plan = await withDatabase(ownerUrl, async (db) => {
			await db.query("ANALYZE orders");
			const { rows } = await db.query(
				`EXPLAIN SELECT order_id FROM orders WHERE org_id = 'x' AND (order_date, order_number) < ('2026-01-01', 'A') ORDER BY order_date DESC, order_number DESC LIMIT 51`,
			);
			return JSON.stringify(rows);
		});
		expect(plan).toContain("orders_newest_first");
	});
});

describe("get_sales_summary", () => {
	it.each<[string, (l: Line) => string]>([
		["month", (l) => l.date.slice(0, 7)],
		["product", (l) => l.product],
		["customer", (l) => l.customer],
	])("adds up orders, units and revenue by %s", async (by, key) => {
		const names = [...new Set(lines.map(key))];
		const expected = names.map((name) => ({ name, ...figures(lines.filter((l) => key(l) === name)) }));
		expected.sort((a, b) => (by === "month" ? (a.name < b.name ? 1 : -1) : b.revenue - a.revenue));
		const got = await summary({ by, limit: 50 });
		expect(got.rows.map(({ email: _email, ...row }) => row)).toEqual(expected);
		expect(got.total).toEqual(figures(lines));
	});

	it("totals the whole period, also when the rows are cut off", async () => {
		const period = { from: "2026-07-01", to: "2026-09-30" };
		const got = await summary({ by: "product", limit: 2, ...period });
		expect(got.rows).toHaveLength(2);
		expect(got.more).toBe(true);
		expect(got.total).toEqual(figures(lines.filter((l) => l.date >= period.from && l.date <= period.to)));
	});

	it("says so when there are no sales, and refuses a backwards period and an unknown group", async () => {
		const none = await summary({ by: "month", to: "2025-12-31" });
		expect(none).toMatchObject({ rows: [], more: false, total: { orders: 0, units: 0, revenue: 0 } });
		expect(none.text).toContain("no sales on record in this period");
		for (const args of [{ by: "month", from: "2026-02-01", to: "2026-01-01" }, { by: "org_id" }, {}]) expect((await callTool("get_sales_summary", args)).isError).toBe(true);
	});
});
