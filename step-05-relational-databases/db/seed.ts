import type { Client } from "pg";

export const DEMO_COMPANY = "demo-company";

// $1 is the company that receives the copy, $2 is the demo company. The new rows get
// new ids, so each copy finds its parents by name, email or order number, not by the old id.
const COPIES = {
	flat_sales: `
		INSERT INTO staging.flat_sales
		SELECT $1, sheet_row, order_number, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity
		FROM staging.flat_sales WHERE org_id = $2`,
	customers: `
		INSERT INTO customers (org_id, name, email, city)
		SELECT $1, name, email, city FROM customers WHERE org_id = $2 ORDER BY customer_id`,
	categories: `
		INSERT INTO categories (org_id, name)
		SELECT $1, name FROM categories WHERE org_id = $2 ORDER BY category_id`,
	products: `
		INSERT INTO products (org_id, category_id, name, current_price)
		SELECT $1, mine.category_id, p.name, p.current_price
		FROM products AS p
		JOIN categories AS demo ON demo.org_id = p.org_id AND demo.category_id = p.category_id
		JOIN categories AS mine ON mine.org_id = $1 AND mine.name = demo.name
		WHERE p.org_id = $2 ORDER BY p.product_id`,
	orders: `
		INSERT INTO orders (org_id, order_number, customer_id, order_date)
		SELECT $1, o.order_number, mine.customer_id, o.order_date
		FROM orders AS o
		JOIN customers AS demo ON demo.org_id = o.org_id AND demo.customer_id = o.customer_id
		JOIN customers AS mine ON mine.org_id = $1 AND mine.email = demo.email
		WHERE o.org_id = $2 ORDER BY o.order_id`,
	order_items: `
		INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
		SELECT $1, my_order.order_id, my_product.product_id, i.quantity, i.unit_price
		FROM order_items AS i
		JOIN orders AS demo_order ON demo_order.org_id = i.org_id AND demo_order.order_id = i.order_id
		JOIN products AS demo_product ON demo_product.org_id = i.org_id AND demo_product.product_id = i.product_id
		JOIN orders AS my_order ON my_order.org_id = $1 AND my_order.order_number = demo_order.order_number
		JOIN products AS my_product ON my_product.org_id = $1 AND my_product.name = demo_product.name
		WHERE i.org_id = $2`,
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
		const { rows } = await db.query<{ used: boolean }>(
			`SELECT EXISTS (SELECT FROM staging.flat_sales WHERE org_id = $1) OR EXISTS (SELECT FROM customers WHERE org_id = $1)
				OR EXISTS (SELECT FROM categories WHERE org_id = $1) AS used`,
			[orgId],
		);
		if (rows[0]!.used) throw new Error("This company already has data, so nothing was copied.");

		const copied: Record<string, number> = {};
		for (const [table, sql] of Object.entries(COPIES)) copied[table] = (await db.query(sql, [orgId, DEMO_COMPANY])).rowCount ?? 0;
		if (copied.order_items === 0) throw new Error("The demo company has no sales here. Run the migrations first.");
		await db.query("COMMIT");
		return copied;
	} catch (error) {
		await db.query("ROLLBACK").catch(() => {}); // the connection may be gone, which also undoes it
		throw error;
	}
}
