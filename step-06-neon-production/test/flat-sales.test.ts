import type { Client } from "pg";
import { describe, expect, inject, it } from "vitest";
import { withDatabase } from "../src/db/client.ts";

/** Runs the work in a transaction and always undoes it, so the tests can break the sheet safely. */
const thenUndo = <T>(work: (db: Client) => Promise<T>): Promise<T> =>
	withDatabase(inject("databaseUrl"), async (db) => {
		await db.query("BEGIN");
		try {
			return await work(db);
		} finally {
			await db.query("ROLLBACK");
		}
	});

const CITIES = "SELECT DISTINCT customer_city AS city FROM staging.flat_sales WHERE customer_email = $1 ORDER BY city";

describe("the flat sales spreadsheet", () => {
	it("covers every month of 2026 for the demo company only", async () => {
		const { rows } = await thenUndo((db) =>
			db.query(`SELECT count(DISTINCT date_trunc('month', order_date))::int AS months,
				min(extract(year FROM order_date))::int AS first_year, max(extract(year FROM order_date))::int AS last_year,
				array_agg(DISTINCT org_id) AS companies FROM staging.flat_sales`),
		);
		expect(rows).toEqual([{ months: 12, first_year: 2026, last_year: 2026, companies: ["demo-company"] }]);
	});

	it("has a few rows with several products in one cell, and their lists line up", async () => {
		const { rows } = await thenUndo((db) =>
			db.query(`SELECT cardinality(string_to_array(product_name, ', ')) AS products, cardinality(string_to_array(category, ', ')) AS categories,
				cardinality(string_to_array(unit_price, ', ')) AS prices, cardinality(string_to_array(quantity, ', ')) AS quantities
				FROM staging.flat_sales WHERE product_name LIKE '%, %'`),
		);
		expect(rows).toHaveLength(5);
		for (const { products, categories, prices, quantities } of rows) expect([categories, prices, quantities]).toEqual([products, products, products]);
	});

	it("repeats every other customer and product fact the same way, so only the planted mistake differs", async () => {
		const { rows } = await thenUndo((db) =>
			db.query(`SELECT customer_name FROM staging.flat_sales GROUP BY customer_email, customer_name HAVING count(DISTINCT customer_city) > 1`),
		);
		expect(rows).toEqual([{ customer_name: "Corner Cafe" }]);
	});

	it("update anomaly: changing only some rows gives a customer two cities", async () => {
		const email = "buying@greengrocer.example";
		await thenUndo(async (db) => {
			expect((await db.query(CITIES, [email])).rows).toEqual([{ city: "Austin" }]);
			await db.query("UPDATE staging.flat_sales SET customer_city = 'Houston' WHERE customer_email = $1 AND order_date >= '2026-07-01'", [email]);
			expect((await db.query(CITIES, [email])).rows).toEqual([{ city: "Austin" }, { city: "Houston" }]);
		});
	});

	it("insert anomaly: a product can't be added before somebody orders it", async () => {
		await expect(
			thenUndo((db) =>
				db.query("INSERT INTO staging.flat_sales (org_id, sheet_row, product_name, category, unit_price) VALUES ('demo-company', 9999, 'Green Tea 200 bags', 'Pantry', '8.75')"),
			),
		).rejects.toThrow(/null value in column "order_number"/);
	});

	it("delete anomaly: deleting one order loses its customer, product and category", async () => {
		const left = `SELECT count(*) FILTER (WHERE customer_name = 'Harbor Books')::int AS customer,
			count(*) FILTER (WHERE product_name LIKE '%Gift Wrap Roll 50m%')::int AS product,
			count(*) FILTER (WHERE category LIKE '%Gifts%')::int AS category FROM staging.flat_sales`;
		await thenUndo(async (db) => {
			expect((await db.query(left)).rows).toEqual([{ customer: 1, product: 1, category: 1 }]);
			await db.query("DELETE FROM staging.flat_sales WHERE order_number = (SELECT order_number FROM staging.flat_sales WHERE customer_name = 'Harbor Books')");
			expect((await db.query(left)).rows).toEqual([{ customer: 0, product: 0, category: 0 }]);
		});
	});
});
