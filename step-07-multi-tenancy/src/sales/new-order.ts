import type { TenantContext } from "../tenant/context.ts";
import type { TenantDb } from "../db/for-tenant.ts";

export type NewOrder = { order_key: string; customer: string; order_date?: string; items: { product: string; quantity: number }[] };
export type SavedOrder = {
	order_number: string;
	order_date: string;
	customer: string;
	items: { product: string; quantity: number; unit_price: number; line_total: number }[];
	total: number;
};

/** Something in the request is wrong. The message is written for the model: what to fix, and how. */
export class OrderProblem extends Error {}

/**
 * Saves the order and its lines, or finds the order that this key already saved.
 * It runs inside one transaction, so throwing anywhere here leaves nothing behind.
 */
export async function saveOrder(db: TenantDb, tenant: TenantContext, wanted: NewOrder): Promise<{ order: SavedOrder; alreadySaved: boolean }> {
	// One new order at a time for each company: the next one waits here until this transaction
	// ends. So two orders can't take the same number, and a repeat finds the first one.
	await db.query("SELECT pg_advisory_xact_lock(hashtextextended('orders:' || $1, 0))");

	const earlier = await findByKey(db, wanted.order_key);
	if (earlier) {
		if (!isSameOrder(earlier, wanted)) {
			throw new OrderProblem(
				`Nothing was saved: this order_key already belongs to order ${earlier.order.order_number}, which is different. If this is a new order, send it again with a new order_key.`,
			);
		}
		return { order: earlier.order, alreadySaved: true };
	}

	const customerId = await findCustomer(db, wanted.customer);
	const productIds = await findProducts(db, wanted.items.map((item) => item.product));

	const [order] = await db.query<{ order_id: string }>(
		`INSERT INTO orders (org_id, order_number, customer_id, order_date, order_key, created_by)
		 SELECT $1, 'ORD-' || coalesce(max(substring(order_number FROM '^ORD-(\\d{1,15})$')::bigint), 1000) + 1,
			$2, coalesce($3::date, (now() AT TIME ZONE 'UTC')::date), $4, $5
		 FROM orders WHERE org_id = $1
		 RETURNING order_id`,
		customerId,
		wanted.order_date ?? null,
		wanted.order_key,
		tenant.userId,
	);
	// The price comes from the catalog, never from the caller, and is copied so that a later price change can't alter this order.
	const lines = await db.query(
		`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
		 SELECT $1, $2, p.product_id, wanted.quantity, p.current_price
		 FROM unnest($3::bigint[], $4::int[]) AS wanted (product_id, quantity)
		 JOIN products AS p ON p.org_id = $1 AND p.product_id = wanted.product_id
		 RETURNING product_id`,
		order!.order_id,
		productIds,
		wanted.items.map((item) => item.quantity),
	);
	if (lines.length !== wanted.items.length) throw new Error("Not every line was saved.");

	return { order: (await findByKey(db, wanted.order_key))!.order, alreadySaved: false };
}

type Found = { order: SavedOrder; email: string };

async function findByKey(db: TenantDb, key: string): Promise<Found | null> {
	const [row] = await db.query<SavedOrder & { email: string }>(
		`SELECT o.order_number, o.order_date::text AS order_date, c.name AS customer, c.email,
			json_agg(json_build_object('product', p.name, 'quantity', i.quantity, 'unit_price', i.unit_price::float8,
				'line_total', (i.quantity * i.unit_price)::float8) ORDER BY p.name) AS items,
			sum(i.quantity * i.unit_price)::float8 AS total
		 FROM orders AS o
		 JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
		 JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
		 JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
		 WHERE o.org_id = $1 AND o.order_key = $2
		 GROUP BY o.order_number, o.order_date, c.name, c.email`,
		key,
	);
	if (!row) return null;
	const { email, ...order } = row;
	return { order, email };
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A date the caller left out is not compared: a repeat may arrive after midnight. */
function isSameOrder({ order, email }: Found, wanted: NewOrder): boolean {
	return (
		(same(order.customer, wanted.customer) || same(email, wanted.customer)) &&
		(!wanted.order_date || wanted.order_date === order.order_date) &&
		order.items.length === wanted.items.length &&
		wanted.items.every((item) => order.items.some((saved) => same(saved.product, item.product) && saved.quantity === item.quantity))
	);
}

async function findCustomer(db: TenantDb, wanted: string): Promise<string> {
	const found = await db.query<{ customer_id: string; name: string; email: string }>(
		"SELECT customer_id, name, email FROM customers WHERE org_id = $1 AND (lower(name) = lower($2) OR email = lower($2)) ORDER BY email LIMIT 6",
		wanted,
	);
	if (found.length === 1) return found[0]!.customer_id;
	if (found.length > 1) {
		throw new OrderProblem(`Nothing was saved: several customers are called "${wanted}". Ask the user which one, then send the email instead: ${found.map((c) => c.email).join(", ")}.`);
	}
	const close = await db.query<{ name: string }>(
		"SELECT DISTINCT name FROM customers WHERE org_id = $1 AND (strpos(lower(name), lower($2)) > 0 OR strpos(lower($2), lower(name)) > 0) ORDER BY name LIMIT 5",
		wanted,
	);
	throw new OrderProblem(`Nothing was saved: there is no customer "${wanted}". ${suggest(close, "get_sales_summary by customer shows the customers who have ordered. This tool can't add a new customer.")}`);
}

/** Finds every product, in the order asked for, or names all that are missing at once. */
async function findProducts(db: TenantDb, names: string[]): Promise<string[]> {
	const found = await db.query<{ product_id: string; name: string }>("SELECT product_id, name FROM products WHERE org_id = $1 AND lower(name) = ANY($2::text[])", names.map((n) => n.toLowerCase()));
	const ids: string[] = [];
	const problems: string[] = [];
	for (const name of names) {
		const matches = found.filter((p) => same(p.name, name));
		// Two products may differ only in capitals. Then only the exact spelling counts.
		const match = matches.length === 1 ? matches[0] : matches.find((p) => p.name === name);
		if (match) {
			ids.push(match.product_id);
			continue;
		}
		const close = await db.query<{ name: string }>(
			"SELECT name FROM products WHERE org_id = $1 AND (strpos(lower(name), lower($2)) > 0 OR strpos(lower($2), lower(name)) > 0) ORDER BY name LIMIT 5",
			name,
		);
		problems.push(`there is no product "${name}". ${suggest(close, "get_sales_summary by product shows what has been sold.")}`);
	}
	if (problems.length > 0) throw new OrderProblem(`Nothing was saved: ${problems.join(" Also, ")}`);
	return ids;
}

const suggest = (close: { name: string }[], otherwise: string): string =>
	close.length > 0 ? `Did the user mean ${close.map((c) => `"${c.name}"`).join(" or ")}? Ask, then send the exact name.` : otherwise;
