import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.ts";
import { forTenant, type TenantDb } from "../db/for-tenant.ts";
import { ask, COMPARABLE, type ComparableQuestion, type Row } from "../sales/questions.ts";
import { databaseUnavailable, READ_ONLY } from "./errors.ts";
import { logged } from "./log.ts";

const MAX_ROWS = 50;
const MAX_EXAMPLES = 10;
const names = Object.keys(COMPARABLE) as [ComparableQuestion, ...ComparableQuestion[]];

const CompareInput = z.object({
	question: z
		.enum(names)
		.default("revenue_by_city")
		.describe("The question to run on both designs. Defaults to revenue_by_city, the one where a customer with two cities shows up."),
});

const CompareOutput = z.object({
	question: z.enum(names),
	same: z.boolean().describe("True when both designs gave the same revenue on every row compared."),
	rows: z
		.array(
			z.object({
				name: z.string().describe("The city, category, product or month."),
				flatRevenue: z.number().nullable().describe("US dollars from the old spreadsheet, or null when it has no such row."),
				normalizedRevenue: z.number().nullable().describe("US dollars from the new tables, or null when they have no such row."),
				same: z.boolean(),
			}),
		)
		.describe(`Both answers side by side, up to ${MAX_ROWS} from each design.`),
	anomalies: z.object({
		update: z
			.array(
				z.object({
					customer: z.string(),
					citiesInSpreadsheet: z.array(z.object({ city: z.string(), rows: z.number().int() })),
					cityNow: z.string().nullable().describe("The one city in the customers table."),
				}),
			)
			.describe("Customers with more than one city in the spreadsheet, because a change missed some of their rows."),
		insert: z.string().describe("What the spreadsheet can't store."),
		delete: z.object({
			customers: z.array(z.string()).describe("Customers with only one order. Deleting it from the spreadsheet would lose them."),
			products: z.array(z.string()).describe("Products on only one order. Deleting it from the spreadsheet would lose them."),
		}),
		rowsWithLists: z.number().int().describe("Spreadsheet rows with several products in one cell."),
	}),
});
type Comparison = z.infer<typeof CompareOutput>;

const INSERT_ANOMALY =
	"Every spreadsheet row must be an order line, so a new customer or product can't be stored before its first order. In the new tables each has a row of its own.";

async function compare(db: TenantDb, question: ComparableQuestion): Promise<Comparison> {
	const flat = await ask(db, question, "flat", {}, MAX_ROWS);
	const normalized = await ask(db, question, "normalized", {}, MAX_ROWS);
	const byName = (rows: Row[]) => new Map(rows.map((row) => [String(row[COMPARABLE[question]]), Number(row.revenue)]));
	const [old, now] = [byName(flat), byName(normalized)];
	const rows = [...new Set([...now.keys(), ...old.keys()])].map((name) => {
		const [flatRevenue, normalizedRevenue] = [old.get(name) ?? null, now.get(name) ?? null];
		return { name, flatRevenue, normalizedRevenue, same: flatRevenue === normalizedRevenue };
	});

	const update = await db.query<Comparison["anomalies"]["update"][number]>(
		`SELECT min(s.name) AS customer, json_agg(json_build_object('city', s.city, 'rows', s.n) ORDER BY s.n DESC, s.city) AS "citiesInSpreadsheet",
			(SELECT city FROM customers WHERE org_id = $1 AND email = s.email) AS "cityNow"
		 FROM (SELECT customer_email AS email, customer_city AS city, min(customer_name) AS name, count(*)::int AS n
			FROM staging.flat_sales WHERE org_id = $1 GROUP BY 1, 2) AS s
		 GROUP BY s.email HAVING count(*) > 1 ORDER BY customer, s.email LIMIT $2`,
		MAX_EXAMPLES,
	);
	const lostCustomers = await db.query<{ name: string }>(
		`SELECT min(customer_name) AS name FROM staging.flat_sales WHERE org_id = $1
		 GROUP BY customer_email HAVING count(DISTINCT order_number) = 1 ORDER BY 1 LIMIT $2`,
		MAX_EXAMPLES,
	);
	const lostProducts = await db.query<{ name: string }>(
		`SELECT p.name FROM staging.flat_sales CROSS JOIN LATERAL unnest(string_to_array(product_name, ', ')) AS p (name) WHERE org_id = $1
		 GROUP BY 1 HAVING count(DISTINCT order_number) = 1 ORDER BY 1 LIMIT $2`,
		MAX_EXAMPLES,
	);
	const [lists] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM staging.flat_sales WHERE org_id = $1 AND product_name LIKE '%, %'");

	return {
		question,
		same: rows.every((row) => row.same),
		rows,
		anomalies: {
			update,
			insert: INSERT_ANOMALY,
			delete: { customers: lostCustomers.map((c) => c.name), products: lostProducts.map((p) => p.name) },
			rowsWithLists: lists?.n ?? 0,
		},
	};
}

export function registerCompareDesigns(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"compare_designs",
		{
			title: "Compare the old spreadsheet with the new tables",
			description:
				"Run one question on both the old flat sales spreadsheet and the new normalized tables of the user's own company, show where the answers differ, and list the problems the spreadsheet causes (update, insert and delete anomalies). Use this when the user asks why the spreadsheet was replaced, why it gave a customer two different cities, why an old report disagrees with a new one, or what normalizing the data fixed. For an ordinary sales figure use get_sales_summary or answer_business_question, because the spreadsheet's numbers can be wrong. It changes nothing.",
			inputSchema: CompareInput,
			outputSchema: CompareOutput,
			annotations: READ_ONLY,
		},
		logged(tenant, "compare_designs", async ({ question }) => {
			let output: Comparison;
			try {
				output = await forTenant(tenant, (db) => compare(db, question));
			} catch (error) {
				return databaseUnavailable(tenant, "compare_designs", error);
			}
			if (output.rows.length === 0) {
				return { content: [{ type: "text", text: "This company has no sales on record yet, so there is nothing to compare." }], structuredContent: output };
			}
			const { update, insert, delete: lost, rowsWithLists } = output.anomalies;
			const text = [
				`${question}: ${output.same ? "both designs give the same revenue." : "the two designs disagree."} (US dollars)`,
				...output.rows.map((r) => `- ${r.name}: spreadsheet ${r.flatRevenue ?? "none"}, new tables ${r.normalizedRevenue ?? "none"}${r.same ? "" : " (different)"}`),
				"Problems in the spreadsheet:",
				...update.map((u) => `- Update: ${u.customer} has ${u.citiesInSpreadsheet.map((c) => `${c.city} on ${c.rows} rows`).join(" and ")}. The customers table has one city: ${u.cityNow ?? "none"}.`),
				`- Insert: ${insert}`,
				`- Delete: removing a single order would lose these customers: ${lost.customers.join(", ") || "none"}; and these products: ${lost.products.join(", ") || "none"}.`,
				`- ${rowsWithLists} rows hold several products in one cell, so their prices and quantities can't be added up as they are.`,
			];
			return { content: [{ type: "text", text: text.join("\n") }], structuredContent: output };
		}),
	);
}
