import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { withDatabase } from "../src/db/client.ts";
import { writeCompanyData } from "../src/db/company-data.ts";
import { addCompany, addMember, migrate } from "./auth.ts";
import { connect, mockClaude, newPerson, type Person } from "./connect.ts";
import { callTool, useToken } from "./mcp.ts";
import { demoSalesFor, secretSalesFor, useOwnDatabase } from "./sales.ts";

type Saved = { already_saved: boolean; order_number: string; order_date: string; customer: string; items: object[]; total: number };

let ownerUrl: string;
let sana: Person;
let otherToken: string;

const asOwner = async (sql: string, ...values: unknown[]) => (await withDatabase(ownerUrl, (db) => db.query(sql, values))).rows;
const orderCount = async (org = "ali-traders") => (await asOwner("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", org))[0].n as number;
const wanted = (changes: Record<string, unknown> = {}) => ({
	order_key: crypto.randomUUID(),
	customer: "Corner Cafe",
	order_date: "2026-12-20",
	items: [{ product: "Cola 24-pack", quantity: 3 }, { product: "Black Tea 500 bags", quantity: 2 }],
	...changes,
});
const save = async (args: Record<string, unknown>, token?: string): Promise<Saved> => {
	const result = await callTool("create_order", args, token);
	expect(result.isError, result.content[0]?.text).toBeFalsy();
	return result.structuredContent as Saved;
};
/** Sends an order that must be refused, checks that nothing was saved, and returns what the model is told. */
const refused = async (args: Record<string, unknown>, token?: string): Promise<string> => {
	const before = [await orderCount(), await orderCount("blue-boxes")];
	const result = await callTool("create_order", args, token);
	expect(result.isError, JSON.stringify(args)).toBe(true);
	expect([await orderCount(), await orderCount("blue-boxes")]).toEqual(before);
	return result.content[0]!.text;
};

beforeAll(async () => {
	await migrate();
	mockClaude();
	sana = await newPerson("sana@example.com");
	const bilal = await newPerson("bilal@example.com");
	await addCompany("ali-traders", "Ali Traders", bilal.id, "admin");
	await addMember("ali-traders", sana.id, "member"); // an ordinary member may record orders
	await addCompany("blue-boxes", "Blue Boxes", bilal.id, "admin");
	ownerUrl = await useOwnDatabase(async (db) => {
		await demoSalesFor("ali-traders")(db);
		await secretSalesFor(db, "blue-boxes");
	});
	useToken(await connect(sana, "ali-traders"));
	otherToken = await connect(bilal, "blue-boxes");
});
afterEach(() => vi.restoreAllMocks());

describe("create_order", () => {
	it("saves the order and its lines with the next number, today's catalog prices and who made it", async () => {
		const order = await save(wanted());
		expect(order).toEqual({
			already_saved: false,
			currency: "USD",
			order_number: "ORD-1075",
			order_date: "2026-12-20",
			customer: "Corner Cafe",
			items: [
				{ product: "Black Tea 500 bags", quantity: 2, unit_price: 12.6, line_total: 25.2 },
				{ product: "Cola 24-pack", quantity: 3, unit_price: 15.2, line_total: 45.6 },
			],
			total: 70.8,
		});
		expect(await asOwner("SELECT org_id, created_by FROM orders WHERE order_number = 'ORD-1075'")).toEqual([{ org_id: "ali-traders", created_by: sana.id }]);
		const { orders } = (await callTool("list_orders", { limit: 1 })).structuredContent as { orders: object[] };
		expect(orders).toEqual([{ order_number: "ORD-1075", order_date: "2026-12-20", customer: "Corner Cafe", products: 2, units: 5, total: 70.8 }]);
	});

	it("keeps the price of the day when the catalog price changes later", async () => {
		const args = wanted({ items: [{ product: "Cola 24-pack", quantity: 1 }] });
		const { order_number, total } = await save(args);
		await asOwner("UPDATE products SET current_price = 99 WHERE org_id = 'ali-traders' AND name = 'Cola 24-pack'");
		expect(await save(args)).toMatchObject({ already_saved: true, order_number, total });
		expect((await save(wanted({ items: [{ product: "Cola 24-pack", quantity: 1 }] }))).total).toBe(99);
		await asOwner("UPDATE products SET current_price = 15.20 WHERE org_id = 'ali-traders' AND name = 'Cola 24-pack'");
	});

	it("finds a customer by email and ignores capitals, and uses today when no date is given", async () => {
		const { order_date: _date, ...undated } = wanted({ customer: "ORDERS@cornercafe.example", items: [{ product: "cola 24-PACK", quantity: 1 }] });
		expect(await save(undated)).toMatchObject({ customer: "Corner Cafe", order_date: new Date().toISOString().slice(0, 10) });
	});
});

describe("the order key", () => {
	it("gives back the first order when the same one is sent again", async () => {
		const args = wanted();
		const first = await save(args);
		const count = await orderCount();
		expect(await save(args)).toEqual({ ...first, already_saved: true });
		expect(await orderCount()).toBe(count);
	});

	it("saves the same products again under a new key", async () => {
		const [a, b] = [await save(wanted()), await save(wanted())];
		expect(b.already_saved).toBe(false);
		expect(b.order_number).not.toBe(a.order_number);
	});

	it("saves one order when the same one arrives five times at once", async () => {
		const args = wanted();
		const count = await orderCount();
		const results = await Promise.all(Array.from({ length: 5 }, () => save(args)));
		expect(new Set(results.map((r) => r.order_number)).size).toBe(1);
		expect(results.filter((r) => !r.already_saved)).toHaveLength(1);
		expect(await orderCount()).toBe(count + 1);
	});

	it("gives different numbers to different orders that arrive at once", async () => {
		const results = await Promise.all(Array.from({ length: 8 }, () => save(wanted())));
		expect(new Set(results.map((r) => r.order_number)).size).toBe(8);
	});

	it("refuses a used key for a different order, instead of answering with the wrong one", async () => {
		const args = wanted();
		const { order_number } = await save(args);
		for (const change of [{ customer: "Green Grocer" }, { order_date: "2026-12-19" }, { items: [{ product: "Cola 24-pack", quantity: 4 }, args.items[1]] }, { items: [args.items[0]] }]) {
			const text = await refused({ ...args, ...change });
			expect(text).toContain(order_number);
			expect(text).toContain("new order_key");
		}
	});
});

describe("an order that fails", () => {
	it("leaves nothing behind when it breaks halfway, and the same key works afterwards", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		// The order row goes in first. This makes the second line fail after that.
		await asOwner("ALTER TABLE order_items ADD CONSTRAINT break_halfway CHECK (quantity <> 777) NOT VALID");
		const args = wanted({ items: [{ product: "Cola 24-pack", quantity: 1 }, { product: "Black Tea 500 bags", quantity: 777 }] });
		const text = await refused(args);
		expect(text).toContain("same order_key");
		expect(text).not.toMatch(/break_halfway|constraint/i);
		expect(log).toHaveBeenCalledWith("create_order: Postgres error", expect.any(Error));

		await asOwner("ALTER TABLE order_items DROP CONSTRAINT break_halfway");
		expect((await save(args)).already_saved).toBe(false);
	});

	it("names every unknown product at once, and suggests close ones", async () => {
		const text = await refused(wanted({ items: [{ product: "Cola", quantity: 1 }, { product: "Moon Rocks", quantity: 1 }, { product: "Black Tea 500 bags", quantity: 1 }] }));
		expect(text).toContain('"Cola 24-pack"');
		expect(text).toContain('no product "Moon Rocks"');
	});

	it("suggests a close customer, and asks which one when two share a name", async () => {
		expect(await refused(wanted({ customer: "Corner" }))).toContain('"Corner Cafe"');
		await asOwner("INSERT INTO customers (org_id, name, email, city) VALUES ('ali-traders', 'Green Grocer', 'second@greengrocer.example', 'Waco')");
		const text = await refused(wanted({ customer: "Green Grocer" }));
		expect(text).toContain("second@greengrocer.example");
		expect(text).toContain("Ask the user which one");
	});

	it.each<[string, Record<string, unknown>, RegExp]>([
		["no lines", { items: [] }, /items/],
		["a quantity of zero", { items: [{ product: "Cola 24-pack", quantity: 0 }] }, /quantity/],
		["half a unit", { items: [{ product: "Cola 24-pack", quantity: 1.5 }] }, /quantity/],
		["a product twice", { items: [{ product: "Cola 24-pack", quantity: 1 }, { product: "COLA 24-pack", quantity: 2 }] }, /quantities added up/],
		["a price of the caller's own", { items: [{ product: "Cola 24-pack", quantity: 1, unit_price: 0.01 }] }, /unit_price/],
		["a company", { org_id: "blue-boxes" }, /org_id/],
		["a day that doesn't exist", { order_date: "2026-02-30" }, /order_date/],
		["a day in the future", { order_date: "2099-01-01" }, /can't be in the future/],
		["a key that isn't a UUID", { order_key: "order-1" }, /order_key/],
	])("refuses %s, and says what is wrong", async (_what, change, message) => {
		expect(await refused(wanted(change))).toMatch(message);
	});
});

describe("another company", () => {
	it("can't be ordered from: its customers and products look exactly like ones that don't exist", async () => {
		const [real, madeUp] = [await refused(wanted({ customer: "Secret Customer" })), await refused(wanted({ customer: "Absent Customer" }))];
		expect(real.replace("Secret", "Absent")).toBe(madeUp);
		const [product, noProduct] = [await refused(wanted({ items: [{ product: "Secret Product", quantity: 1 }] })), await refused(wanted({ items: [{ product: "Absent Product", quantity: 1 }] }))];
		expect(product.replace("Secret", "Absent")).toBe(noProduct);
	});

	it("can use the same key for its own order, and learns nothing about ours", async () => {
		const args = wanted();
		await save(args);
		const count = await orderCount();
		const own = await save({ ...args, customer: "Secret Customer", items: [{ product: "Secret Product", quantity: 1 }] }, otherToken);
		expect(own).toMatchObject({ already_saved: false, customer: "Secret Customer", order_number: "ORD-1001" });
		expect(await orderCount()).toBe(count);
	});
});

describe("writing a company's data", () => {
	it("refuses an INSERT that doesn't start with the caller's company", async () => {
		const identity = { userId: "u", orgId: "ali-traders", role: "member" as const };
		await expect(writeCompanyData(identity, (w) => w.insert("INSERT INTO orders (order_number, org_id) VALUES ('X', 'blue-boxes')"))).rejects.toThrow("does not start with the caller's company");
	});
});
