import type { Client } from "pg";
import { describe, expect, inject, it } from "vitest";
import { seedCompany } from "../db/seed.ts";
import { withDatabase } from "../src/db/client.ts";
import { migratedDatabase } from "./database.ts";

/** Runs the work in a transaction and always undoes it. */
const thenUndo = <T>(work: (db: Client) => Promise<T>): Promise<T> =>
	withDatabase(inject("databaseUrl"), async (db) => {
		await db.query("BEGIN");
		try {
			return await work(db);
		} finally {
			await db.query("ROLLBACK");
		}
	});

const demo = "demo-company";
const idOf = async (db: Client, table: "customers" | "products", name: string, org = demo): Promise<string> =>
	(await db.query(`SELECT ${table === "customers" ? "customer_id" : "product_id"} AS id FROM ${table} WHERE org_id = $1 AND name = $2`, [org, name])).rows[0].id;

/** Sales per month, worked out from the finished tables. */
const MONTHLY = `SELECT to_char(o.order_date, 'YYYY-MM') AS month, sum(i.quantity * i.unit_price)::text AS sales
	FROM orders AS o JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
	WHERE o.org_id = $1 GROUP BY month ORDER BY month`;

describe("the normalized tables", () => {
	it("keep every sale: the monthly totals match a sum done in JavaScript from the flat sheet", async () => {
		await thenUndo(async (db) => {
			const flat = await db.query("SELECT to_char(order_date, 'YYYY-MM') AS month, unit_price, quantity FROM staging.flat_sales WHERE org_id = $1", [demo]);
			const cents = new Map<string, number>();
			for (const { month, unit_price, quantity } of flat.rows) {
				const quantities = quantity.split(", ");
				unit_price.split(", ").forEach((price: string, i: number) => {
					cents.set(month, (cents.get(month) ?? 0) + Math.round(Number(price) * 100) * Number(quantities[i]));
				});
			}
			const expected = [...cents].sort(([a], [b]) => (a < b ? -1 : 1)).map(([month, sum]) => ({ month, sales: (sum / 100).toFixed(2) }));
			expect(expected).toHaveLength(12);
			expect((await db.query(MONTHLY, [demo])).rows).toEqual(expected);
		});
	});

	it("store each fact once: Corner Cafe has one city, the one on its newest order", async () => {
		const { rows } = await thenUndo((db) => db.query("SELECT city FROM customers WHERE org_id = $1 AND name = 'Corner Cafe'", [demo]));
		expect(rows).toEqual([{ city: "Dallas" }]);
	});

	it("fix the three anomalies", async () => {
		await thenUndo(async (db) => {
			// Update: one row to change.
			const moved = await db.query("UPDATE customers SET city = 'Houston' WHERE org_id = $1 AND name = 'Green Grocer'", [demo]);
			expect(moved.rowCount).toBe(1);
			// Insert: a product nobody has ordered yet.
			const added = await db.query(
				"INSERT INTO products (org_id, category_id, name, current_price) SELECT org_id, category_id, 'Green Tea 200 bags', 8.75 FROM categories WHERE org_id = $1 AND name = 'Pantry'",
				[demo],
			);
			expect(added.rowCount).toBe(1);
			// Delete: the order goes, the customer and the product stay.
			await db.query("DELETE FROM order_items WHERE org_id = $1 AND product_id = $2", [demo, await idOf(db, "products", "Gift Wrap Roll 50m")]);
			await db.query("DELETE FROM orders WHERE org_id = $1 AND customer_id = $2", [demo, await idOf(db, "customers", "Harbor Books")]);
			expect(await idOf(db, "customers", "Harbor Books")).toBeTruthy();
			expect(await idOf(db, "products", "Gift Wrap Roll 50m")).toBeTruthy();
		});
	});

	it("keep the price of the day when the catalog price changes", async () => {
		await thenUndo(async (db) => {
			const before = (await db.query(MONTHLY, [demo])).rows;
			await db.query("UPDATE products SET current_price = current_price * 2 WHERE org_id = $1", [demo]);
			expect((await db.query(MONTHLY, [demo])).rows).toEqual(before);
		});
	});

	it.each([
		["a missing city", "INSERT INTO customers (org_id, name, email) VALUES ('demo-company', 'New', 'new@new.example')", "not-null"],
		["the same email twice", "INSERT INTO customers (org_id, name, email, city) VALUES ('demo-company', 'Copy', 'orders@cornercafe.example', 'Dallas')", "unique constraint"],
		["an email in capitals", "INSERT INTO customers (org_id, name, email, city) VALUES ('demo-company', 'New', 'New@new.example', 'Dallas')", "check constraint"],
		["a quantity of zero", "UPDATE order_items SET quantity = 0 WHERE org_id = 'demo-company'", "check constraint"],
		["a negative price", "UPDATE products SET current_price = -1 WHERE org_id = 'demo-company'", "check constraint"],
		["deleting a customer who has orders", "DELETE FROM customers WHERE org_id = 'demo-company'", "foreign key constraint"],
	])("refuse %s", async (_, sql, reason) => {
		await expect(thenUndo((db) => db.query(sql))).rejects.toThrow(reason);
	});

	it("refuse an order that points at another company's customer", async () => {
		await expect(
			thenUndo(async (db) => {
				await db.query("INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ('other-company', 'ORD-1', $1, '2026-01-01')", [
					await idOf(db, "customers", "Corner Cafe"),
				]);
			}),
		).rejects.toThrow("foreign key constraint");
	});
});

describe("the seed script", () => {
	it("copies everything into one company, and leaves the demo company as it was", async () => {
		await withDatabase(await migratedDatabase(), async (db) => {
			const before = (await db.query(MONTHLY, [demo])).rows;
			const copied = await seedCompany(db, "my-company");
			for (const [table, rows] of Object.entries(copied)) {
				const source = table === "flat_sales" ? "staging.flat_sales" : table;
				const { rows: counts } = await db.query(`SELECT org_id, count(*)::int AS n FROM ${source} GROUP BY org_id ORDER BY org_id`);
				expect(counts).toEqual([{ org_id: demo, n: rows }, { org_id: "my-company", n: rows }]);
			}
			expect((await db.query(MONTHLY, ["my-company"])).rows).toEqual(before);
			expect((await db.query(MONTHLY, [demo])).rows).toEqual(before);
		});
	});

	it("refuses a second run, the demo company and a bad id, and changes nothing", async () => {
		await withDatabase(await migratedDatabase(), async (db) => {
			await seedCompany(db, "my-company");
			await expect(seedCompany(db, "my-company")).rejects.toThrow("already has data");
			await expect(seedCompany(db, demo)).rejects.toThrow("your own company");
			await expect(seedCompany(db, "my company'; --")).rejects.toThrow("not a company id");
			expect((await db.query("SELECT count(DISTINCT org_id)::int AS n FROM order_items")).rows).toEqual([{ n: 2 }]);
		});
	});
});
