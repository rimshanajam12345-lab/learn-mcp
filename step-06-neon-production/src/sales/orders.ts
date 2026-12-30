import { z } from "zod";
import type { CompanyReader } from "../db/company-data.ts";
import type { Period } from "./questions.ts";

export type Order = { order_number: string; order_date: string; customer: string; products: number; units: number; total: number };
export type OrderFilters = Period & { customer?: string; product?: string };

/** The last order of a page. The next page starts right after it. */
const Position = z.tuple([z.iso.date(), z.string().min(1).max(200)]);
export type Position = z.infer<typeof Position>;

// A cursor only says where to continue. It holds nothing the page didn't show already, and
// no company: a cursor from somebody else's list still reads the caller's own orders.
export const toCursor = (order: Order): string => Buffer.from(JSON.stringify([order.order_date, order.order_number] satisfies Position)).toString("base64url");

/** Reads a cursor back, or gives null for one this server didn't make. */
export function fromCursor(cursor: string): Position | null {
	try {
		return Position.safeParse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))).data ?? null;
	} catch {
		return null;
	}
}

// $1 is the company, $2 and $3 the period, $4 part of a customer's name or email, $5 part of a product's name.
// strpos looks for plain text. With LIKE, a % typed by the user would match everything.
const MATCHING = `
	FROM orders AS o
	JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
	WHERE o.org_id = $1
		AND ($2::date IS NULL OR o.order_date >= $2) AND ($3::date IS NULL OR o.order_date <= $3)
		AND ($4::text IS NULL OR strpos(lower(c.name), lower($4)) > 0 OR strpos(c.email, lower($4)) > 0)
		AND ($5::text IS NULL OR EXISTS (
			SELECT FROM order_items AS i JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
			WHERE i.org_id = o.org_id AND i.order_id = o.order_id AND strpos(lower(p.name), lower($5)) > 0
		))`;

const values = ({ from, to, customer, product }: OrderFilters) => [from ?? null, to ?? null, customer ?? null, product ?? null];

/** How many orders match the filters, on all pages together. */
export async function countOrders(reader: CompanyReader, filters: OrderFilters): Promise<number> {
	const [row] = await reader.rows<{ n: number }>(`SELECT count(*)::int AS n ${MATCHING}`, ...values(filters));
	return row?.n ?? 0;
}

/**
 * One page of orders, newest first.
 *
 * It continues after the last order seen, not after a number of rows. If a new order
 * comes in between two pages, nothing is shown twice or skipped.
 */
export function listOrders(reader: CompanyReader, filters: OrderFilters, after: Position | null, limit: number): Promise<Order[]> {
	return reader.rows<Order>(
		`WITH page AS (
			SELECT o.org_id, o.order_id, o.order_number, o.order_date, c.name AS customer ${MATCHING}
				AND ($6::date IS NULL OR (o.order_date, o.order_number) < ($6, $7::text))
			ORDER BY o.order_date DESC, o.order_number DESC LIMIT $8
		)
		SELECT page.order_number, page.order_date::text AS order_date, page.customer, count(i.product_id)::int AS products,
			coalesce(sum(i.quantity), 0)::int AS units, coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS total
		FROM page LEFT JOIN order_items AS i ON i.org_id = page.org_id AND i.order_id = page.order_id
		GROUP BY page.order_number, page.order_date, page.customer
		ORDER BY page.order_date DESC, page.order_number DESC`,
		...values(filters),
		after?.[0] ?? null,
		after?.[1] ?? null,
		limit,
	);
}
