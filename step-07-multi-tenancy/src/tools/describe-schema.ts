import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.ts";
import { forTenant, type TenantDb } from "../db/for-tenant.ts";
import { databaseUnavailable, READ_ONLY } from "./errors.ts";
import { logged } from "./log.ts";

// The names go into SQL below, so they are fixed here and never come from a caller.
export const TABLES = {
	customers: "Who buys. One row per customer, so a customer has one city.",
	categories: "The kinds of product.",
	products: "What is sold, each in one category, with today's catalog price.",
	orders: "One row per order: its number, its date and the customer who placed it.",
	order_items:
		"One row per product on an order. unit_price is a copy on purpose: the price charged that day, which must not change when the catalog price does.",
	"staging.flat_sales": "The old spreadsheet, kept only for comparison. It repeats the customer and product details on every row.",
} as const;

const DescribeSchemaOutput = z.object({
	tables: z.array(
		z.object({
			name: z.string().describe("The table's name."),
			purpose: z.string().describe("What one row stands for."),
			rows: z.number().int().describe("How many rows the user's company has in it."),
			columns: z.array(z.object({ name: z.string(), type: z.string(), required: z.boolean() })).describe("The columns in order. Required means never empty."),
			rules: z.array(z.string()).describe("The primary key, foreign keys, and UNIQUE and CHECK rules, as Postgres states them."),
		}),
	),
});
type Schema = z.infer<typeof DescribeSchemaOutput>;

/** Read from the database itself, so the description can't fall behind the migrations. */
async function describe(db: TenantDb): Promise<Schema> {
	const names = Object.keys(TABLES) as (keyof typeof TABLES)[];
	const columns = await db.catalog<{ table: string; name: string; type: string; required: boolean }>(
		`SELECT t.name AS table, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS required
		 FROM unnest($1::text[]) AS t (name) JOIN pg_attribute AS a ON a.attrelid = t.name::regclass
		 WHERE a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
		names,
	);
	const rules = await db.catalog<{ table: string; rule: string }>(
		`SELECT t.name AS table, pg_get_constraintdef(k.oid) AS rule
		 FROM unnest($1::text[]) AS t (name) JOIN pg_constraint AS k ON k.conrelid = t.name::regclass
		 WHERE k.contype IN ('p', 'f', 'u', 'c') ORDER BY position(k.contype::text IN 'pfuc'), k.conname`,
		names,
	);
	const counts = await db.query<{ table: string; n: number }>(
		names.map((name) => `SELECT '${name}' AS table, count(*)::int AS n FROM ${name} WHERE org_id = $1`).join(" UNION ALL "),
	);
	return {
		tables: names.map((name) => ({
			name,
			purpose: TABLES[name],
			rows: counts.find((c) => c.table === name)?.n ?? 0,
			columns: columns.filter((c) => c.table === name).map(({ name, type, required }) => ({ name, type, required })),
			rules: rules.filter((r) => r.table === name).map((r) => r.rule),
		})),
	};
}

export function registerDescribeSchema(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"describe_schema",
		{
			title: "Describe the sales database",
			description:
				"Explain how the user's sales database is built: its tables, columns, primary and foreign keys and rules, and how many rows the user's company has in each table. Use this when the user asks how the data is organized, what is stored, how tables are related, or why the design looks the way it does. It returns no sales figures: for those, use get_sales_summary or answer_business_question. To show what was wrong with the old spreadsheet, use compare_designs.",
			inputSchema: z.object({}),
			outputSchema: DescribeSchemaOutput,
			annotations: READ_ONLY,
		},
		logged(tenant, "describe_schema", async () => {
			let output: Schema;
			try {
				output = await forTenant(tenant, describe);
			} catch (error) {
				return databaseUnavailable(tenant, "describe_schema", error);
			}
			const text = output.tables.map((t) =>
				[`${t.name} (${t.rows} rows): ${t.purpose}`, `  Columns: ${t.columns.map((c) => `${c.name} ${c.type}${c.required ? "" : " (may be empty)"}`).join(", ")}`, ...t.rules.map((rule) => `  ${rule}`)].join("\n"),
			);
			return { content: [{ type: "text", text: text.join("\n\n") }], structuredContent: output };
		}),
	);
}
