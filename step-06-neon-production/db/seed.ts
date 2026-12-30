import type { Client } from "pg";
import { setTenant } from "../src/db/client.ts";

export const DEMO_COMPANY = "demo-company";

// Row-level security shows one company at a time, so the seed first reads the demo company's
// rows and then switches to the company that gets them. Ids stay behind: the new rows get
// their own, and find their parents by name, email or order number.
const READ_DEMO = `
	SELECT
		(SELECT json_agg(s) FROM staging.flat_sales AS s WHERE s.org_id = $1) AS flat_sales,
		(SELECT json_agg(c ORDER BY c.customer_id) FROM customers AS c WHERE c.org_id = $1) AS customers,
		(SELECT json_agg(g ORDER BY g.category_id) FROM categories AS g WHERE g.org_id = $1) AS categories,
		(SELECT json_agg(json_build_object('name', p.name, 'current_price', p.current_price, 'category', g.name) ORDER BY p.product_id)
			FROM products AS p JOIN categories AS g USING (org_id, category_id) WHERE p.org_id = $1) AS products,
		(SELECT json_agg(json_build_object('order_number', o.order_number, 'order_date', o.order_date, 'email', c.email) ORDER BY o.order_id)
			FROM orders AS o JOIN customers AS c USING (org_id, customer_id) WHERE o.org_id = $1) AS orders,
		(SELECT json_agg(json_build_object('order_number', o.order_number, 'product', p.name, 'quantity', i.quantity, 'unit_price', i.unit_price))
			FROM order_items AS i JOIN orders AS o USING (org_id, order_id) JOIN products AS p USING (org_id, product_id) WHERE i.org_id = $1) AS order_items`;

// $1 is the company that receives the copy, $2 the demo rows of that table. Parents come first.
const WRITE_COPY = {
	flat_sales: `
		INSERT INTO staging.flat_sales
		SELECT $1, sheet_row, order_number, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity
		FROM json_populate_recordset(NULL::staging.flat_sales, $2)`,
	customers: `
		INSERT INTO customers (org_id, name, email, city)
		SELECT $1, name, email, city FROM json_populate_recordset(NULL::customers, $2)`,
	categories: `
		INSERT INTO categories (org_id, name)
		SELECT $1, name FROM json_populate_recordset(NULL::categories, $2)`,
	products: `
		INSERT INTO products (org_id, category_id, name, current_price)
		SELECT $1, mine.category_id, demo.name, demo.current_price
		FROM json_to_recordset($2) AS demo (name text, current_price numeric, category text)
		JOIN categories AS mine ON mine.org_id = $1 AND mine.name = demo.category`,
	orders: `
		INSERT INTO orders (org_id, order_number, customer_id, order_date)
		SELECT $1, demo.order_number, mine.customer_id, demo.order_date
		FROM json_to_recordset($2) AS demo (order_number text, order_date date, email text)
		JOIN customers AS mine ON mine.org_id = $1 AND mine.email = demo.email`,
	order_items: `
		INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
		SELECT $1, my_order.order_id, my_product.product_id, demo.quantity, demo.unit_price
		FROM json_to_recordset($2) AS demo (order_number text, product text, quantity integer, unit_price numeric)
		JOIN orders AS my_order ON my_order.org_id = $1 AND my_order.order_number = demo.order_number
		JOIN products AS my_product ON my_product.org_id = $1 AND my_product.name = demo.product`,
};

/**
 * Copies the demo company's sales, flat and normalized, into one other company.
 * All or nothing, and only into a company that has no data yet, so a second run
 * can't double the sales or mix demo rows with real ones.
 */
export async function seedCompany(db: Client, orgId: string): Promise<Record<string, number>> {
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(orgId)) throw new Error("That is not a company id: use letters, digits, - and _ only.");
	if (orgId === DEMO_COMPANY) throw new Error("The demo company already has this data. Give your own company's id.");

	await db.query("BEGIN");
	try {
		await setTenant(db, DEMO_COMPANY);
		const demo = (await db.query<Record<string, unknown[] | null>>(READ_DEMO, [DEMO_COMPANY])).rows[0]!;
		if (!demo.order_items) throw new Error("The demo company has no sales here. Run the migrations first.");

		await setTenant(db, orgId);
		const { rows } = await db.query<{ used: boolean }>(
			`SELECT EXISTS (SELECT FROM staging.flat_sales WHERE org_id = $1) OR EXISTS (SELECT FROM customers WHERE org_id = $1)
				OR EXISTS (SELECT FROM categories WHERE org_id = $1) AS used`,
			[orgId],
		);
		if (rows[0]!.used) throw new Error("This company already has data, so nothing was copied.");

		const copied: Record<string, number> = {};
		for (const [table, sql] of Object.entries(WRITE_COPY)) {
			copied[table] = (await db.query(sql, [orgId, JSON.stringify(demo[table])])).rowCount ?? 0;
			if (copied[table] !== demo[table]!.length) throw new Error(`Not every row of ${table} could be copied.`);
		}
		await db.query("COMMIT");
		return copied;
	} catch (error) {
		await db.query("ROLLBACK").catch(() => {}); // the connection may be gone, which also undoes it
		throw error;
	}
}
