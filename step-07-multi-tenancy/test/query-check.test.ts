import { beforeAll, expect, it } from "vitest";
import { withDatabase } from "../src/db/client.ts";
import { addCompany, migrate } from "./auth.ts";
import { CALLS } from "./calls.ts";
import { connect, mockClaude, newPerson } from "./connect.ts";
import { callTool } from "./mcp.ts";
import { demoSalesFor, secretSalesFor, useDatabaseAs, useOwnDatabase } from "./sales.ts";

// Row-level security hides a tool query that forgot its company: the answer is still right, so
// no test of the answers can see the mistake. Here every tool also runs as a role that skips
// the policies. Then only the queries' own org_id = $1 is left, and a query without it gives
// another answer than it does under the policies.

const KEY = "0b5e55ed-0000-4000-8000-000000000001";
const WRITES: [string, Record<string, unknown>][] = [
	["create_order", { order_key: KEY, customer: "Shared Name", order_date: "2026-12-20", items: [{ product: "Shared Product", quantity: 2 }] }],
	["create_order", { order_key: KEY, customer: "Shared Name", order_date: "2026-12-20", items: [{ product: "Shared Product", quantity: 2 }] }],
	["create_order", { order_key: "0b5e55ed-0000-4000-8000-000000000002", customer: "Secret", items: [{ product: "Shared Product", quantity: 1 }] }],
	["create_order", { order_key: "0b5e55ed-0000-4000-8000-000000000003", customer: "Shared Name", items: [{ product: "Secret", quantity: 1 }] }],
];
let token: string;

beforeAll(async () => {
	await migrate();
	mockClaude();
	const sana = await newPerson("sana@example.com");
	await addCompany("ali-traders", "Ali Traders", sana.id, "member");
	token = await connect(sana, "ali-traders");
});

/** Two companies with the same names, the same order key and a higher order number next door, so a missing filter always shows. */
const twoCompanies = () =>
	useOwnDatabase(async (db) => {
		await demoSalesFor("ali-traders")(db);
		await secretSalesFor(db, "blue-boxes");
		for (const org of ["ali-traders", "blue-boxes"]) {
			await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Shared Name', $1 || '@shared.example', 'Waco')", [org]);
			await db.query("INSERT INTO products (org_id, category_id, name, current_price) SELECT org_id, min(category_id), 'Shared Product', length($1) FROM categories WHERE org_id = $1 GROUP BY org_id", [org]);
		}
		await db.query("INSERT INTO orders (org_id, order_number, customer_id, order_date, order_key) SELECT org_id, 'ORD-9999', customer_id, '2026-06-16', $1 FROM customers WHERE org_id = 'blue-boxes' AND name = 'Shared Name'", [KEY]);
		await db.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT o.org_id, o.order_id, p.product_id, 2, 1 FROM orders AS o JOIN products AS p USING (org_id) WHERE o.order_key = $1 AND p.name = 'Shared Product'", [KEY]);
	});

async function answers(role: "connector" | "owner"): Promise<Record<string, string>> {
	const url = await twoCompanies();
	useDatabaseAs(role, url);
	const found: Record<string, string> = {};
	for (const [i, [tool, args]] of [...CALLS, ...WRITES].entries()) found[`${i} ${tool} ${JSON.stringify(args)}`] = JSON.stringify(await callTool(tool, args, token));
	const { rows } = await withDatabase(url, (db) => db.query("SELECT org_id, order_number, unit_price::float8 FROM orders JOIN order_items USING (org_id, order_id) WHERE order_key IS NOT NULL ORDER BY 1, 2"));
	found.saved = JSON.stringify(rows);
	return found;
}

it("every tool names its company in its own queries, and doesn't lean on row-level security", async () => {
	const guarded = await answers("connector");
	expect(await answers("owner")).toEqual(guarded);
	expect(guarded.saved).toBe(
		JSON.stringify([
			{ org_id: "ali-traders", order_number: "ORD-1075", unit_price: "ali-traders".length },
			{ org_id: "blue-boxes", order_number: "ORD-9999", unit_price: 1 },
		]),
	);
}, 30_000);
