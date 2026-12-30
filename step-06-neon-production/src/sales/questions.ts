import type { CompanyReader } from "../db/company-data.ts";

export type Row = Record<string, string | number | null>;

/** The optional period, as YYYY-MM-DD. Both days are included. */
export type Period = { from?: string; to?: string };

// Every question reads "lines": one row per product on an order, for one company and period.
// $1 is the company, $2 and $3 the period, $4 how many rows to return.
const IN_PERIOD = `($2::date IS NULL OR order_date >= $2) AND ($3::date IS NULL OR order_date <= $3)`;

const NORMALIZED_LINES = `
	WITH lines AS (
		SELECT o.order_number, o.order_date, c.name AS customer_name, c.email AS customer_email, c.city AS customer_city,
			p.name AS product_name, g.name AS category, i.unit_price, i.quantity
		FROM order_items AS i
		JOIN orders AS o ON o.org_id = i.org_id AND o.order_id = i.order_id
		JOIN customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
		JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
		JOIN categories AS g ON g.org_id = p.org_id AND g.category_id = p.category_id
		WHERE i.org_id = $1 AND ${IN_PERIOD}
	)`;

// The flat sheet needs no joins, but it must first take apart the cells that hold a list.
const FLAT_LINES = `
	WITH lines AS (
		SELECT s.order_number, s.order_date, s.customer_name, s.customer_email, s.customer_city,
			line.product_name, line.category, line.unit_price::numeric AS unit_price, line.quantity::integer AS quantity
		FROM staging.flat_sales AS s
		CROSS JOIN LATERAL unnest(
			string_to_array(s.product_name, ', '), string_to_array(s.category, ', '),
			string_to_array(s.unit_price, ', '), string_to_array(s.quantity, ', ')
		) AS line (product_name, category, unit_price, quantity)
		WHERE s.org_id = $1 AND ${IN_PERIOD}
	)`;

// Added up exactly as numeric, and turned into a JSON number only at the end.
const REVENUE = "round(sum(quantity * unit_price), 2)::float8 AS revenue";
const ORDERS = "count(DISTINCT order_number)::int AS orders";
const UNITS = "coalesce(sum(quantity), 0)::int AS units";

type Question = {
	/** What it answers, written for the model. */
	about: string;
	/** Said when there are sales, but this question finds no rows. */
	whenEmpty: string;
	sql: string;
};

const NO_SALES = "There were no sales in this period, so the answer is zero.";

/** The named questions. Each is a fixed query that people have read. The model picks a name and never writes SQL. */
export const QUESTIONS = {
	monthly_revenue: {
		about: "orders, units and revenue for each month, newest month first",
		whenEmpty: NO_SALES,
		sql: `SELECT to_char(order_date, 'YYYY-MM') AS name, ${ORDERS}, ${UNITS}, ${REVENUE} FROM lines GROUP BY 1 ORDER BY 1 DESC`,
	},
	revenue_by_category: {
		about: "units sold and revenue for each product category",
		whenEmpty: NO_SALES,
		sql: `SELECT category, sum(quantity)::int AS units, ${REVENUE} FROM lines GROUP BY 1 ORDER BY revenue DESC, 1`,
	},
	revenue_by_city: {
		about: "customers, orders and revenue for each customer city",
		whenEmpty: NO_SALES,
		sql: `SELECT customer_city AS city, count(DISTINCT customer_email)::int AS customers, ${ORDERS}, ${REVENUE} FROM lines GROUP BY 1 ORDER BY revenue DESC, 1`,
	},
	top_products: {
		about: "the products that brought in the most revenue, with orders and units sold",
		whenEmpty: NO_SALES,
		sql: `SELECT product_name AS name, ${ORDERS}, ${UNITS}, ${REVENUE} FROM lines GROUP BY 1 ORDER BY revenue DESC, 1`,
	},
	best_customers: {
		about: "the customers who spent the most, with orders and units",
		whenEmpty: NO_SALES,
		// Grouped by email as well, because two customers may share a name.
		sql: `SELECT customer_name AS name, customer_email AS email, ${ORDERS}, ${UNITS}, ${REVENUE} FROM lines GROUP BY customer_email, customer_name ORDER BY revenue DESC, customer_email`,
	},
	period_total: {
		about: "orders, units and revenue of the whole period (one row)",
		whenEmpty: NO_SALES,
		sql: `SELECT ${ORDERS}, ${UNITS}, coalesce(round(sum(quantity * unit_price), 2), 0)::float8 AS revenue FROM lines`,
	},
	largest_orders: {
		about: "the single orders with the highest value, with their date and customer",
		whenEmpty: NO_SALES,
		sql: `SELECT order_number, order_date::text AS order_date, customer_name AS customer, ${REVENUE} FROM lines GROUP BY 1, 2, 3 ORDER BY revenue DESC, 1`,
	},
	average_order_value: {
		about: "the number of orders, the total revenue and the average value of an order (one row)",
		whenEmpty: NO_SALES,
		sql: `SELECT ${ORDERS}, ${REVENUE}, round(sum(quantity * unit_price) / count(DISTINCT order_number), 2)::float8 AS average_order_value FROM lines HAVING count(*) > 0`,
	},
	price_changes: {
		about: "products sold at more than one price, with the lowest and highest price charged and today's catalog price",
		whenEmpty: "No product was sold at more than one price in this period.",
		sql: `SELECT product_name AS product, min(unit_price)::float8 AS lowest_price, max(unit_price)::float8 AS highest_price,
				(SELECT current_price::float8 FROM products WHERE org_id = $1 AND name = product_name) AS current_price
			FROM lines GROUP BY 1 HAVING min(unit_price) <> max(unit_price) ORDER BY 1`,
	},
	products_without_sales: {
		about: "products in the catalog that nobody bought in the period",
		whenEmpty: "Every product in the catalog was sold at least once in this period.",
		sql: `SELECT name AS product, current_price::float8 AS current_price
			FROM products WHERE org_id = $1 AND NOT EXISTS (SELECT FROM lines WHERE product_name = products.name) ORDER BY 1`,
	},
	customers_without_orders: {
		about: "customers who ordered nothing in the period, with the date of their last order",
		whenEmpty: "Every customer ordered at least once in this period.",
		sql: `SELECT name AS customer, (SELECT max(order_date)::text FROM orders WHERE org_id = $1 AND customer_id = customers.customer_id) AS last_order
			FROM customers WHERE org_id = $1 AND NOT EXISTS (SELECT FROM lines WHERE customer_email = customers.email) ORDER BY 1, email`,
	},
} satisfies Record<string, Question>;

export type QuestionName = keyof typeof QUESTIONS;

/** What get_sales_summary can total by, and the question behind each. */
export const SUMMARIES = { month: "monthly_revenue", product: "top_products", customer: "best_customers" } as const;
export type SummaryRow = { name: string; email?: string; orders: number; units: number; revenue: number };

// The questions of answer_business_question. Those behind get_sales_summary are left out,
// so the model never has to choose between two tools that give the same figures.
type AnswerName = Exclude<QuestionName, (typeof SUMMARIES)[keyof typeof SUMMARIES] | "period_total">;
const elsewhere: string[] = [...Object.values(SUMMARIES), "period_total"];
export const QUESTION_NAMES = Object.keys(QUESTIONS).filter((name) => !elsewhere.includes(name)) as [AnswerName, ...AnswerName[]];

/** The questions the flat sheet can answer too, with the column that names each row. */
export const COMPARABLE = { revenue_by_city: "city", revenue_by_category: "category", top_products: "name", monthly_revenue: "name" } as const;
export type ComparableQuestion = keyof typeof COMPARABLE;

/** Runs one named question on the normalized tables, or on the flat sheet. */
export function ask<R extends object = Row>(reader: CompanyReader, question: QuestionName, design: "normalized" | "flat", period: Period, limit: number): Promise<R[]> {
	const lines = design === "flat" ? FLAT_LINES : NORMALIZED_LINES;
	return reader.rows<R>(`${lines} ${QUESTIONS[question].sql} LIMIT $4`, period.from ?? null, period.to ?? null, limit);
}
