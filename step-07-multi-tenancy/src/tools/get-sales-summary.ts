import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.ts";
import { forTenant } from "../db/for-tenant.ts";
import { ask, SUMMARIES, type SummaryRow } from "../sales/questions.ts";
import { backwardsPeriod, databaseUnavailable, READ_ONLY, toolError } from "./errors.ts";
import { logged } from "./log.ts";

const groups = Object.keys(SUMMARIES) as [keyof typeof SUMMARIES, ...(keyof typeof SUMMARIES)[]];

const SummaryInput = z.object({
	by: z.enum(groups).describe("One total for each month (newest first), product (highest revenue first) or customer (highest revenue first)."),
	from: z.iso.date().optional().describe("First day to include, as YYYY-MM-DD. Leave out to start at the first sale."),
	to: z.iso.date().optional().describe("Last day to include, as YYYY-MM-DD. Leave out to go up to the newest sale."),
	limit: z.number().int().min(1).max(50).default(12).describe("How many totals to return, from 1 to 50. Defaults to 12."),
});

const figures = { orders: z.number().int(), units: z.number().int(), revenue: z.number() };
const SummaryOutput = z.object({
	by: z.enum(groups),
	from: z.string().nullable().describe("The first day asked for, or null for no limit."),
	to: z.string().nullable().describe("The last day asked for, or null for no limit."),
	currency: z.literal("USD").describe("Every revenue figure is in US dollars."),
	total: z.object(figures).describe("The whole period, including totals that didn't fit in rows. By product, one order can count in several rows, so rows can add up to more orders than this."),
	rows: z.array(z.object({ name: z.string().describe("The month (YYYY-MM), product or customer."), email: z.string().optional().describe("Customers only: tells apart two with the same name."), ...figures })),
	more: z.boolean().describe("True when there are more rows than the limit allowed."),
});

const text = (row: Omit<SummaryRow, "name">): string => `${row.revenue.toFixed(2)} from ${row.orders} orders, ${row.units} units`;

export function registerGetSalesSummary(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"get_sales_summary",
		{
			title: "Summarize my sales",
			description:
				"Get sales totals of the user's own company for each month, product or customer: orders, units and revenue, and the total of the whole period. Use this for revenue over time, best-selling products and best customers. For totals by category or city, average order value, price changes or what didn't sell, use answer_business_question. To see single orders, use list_orders. It changes nothing.",
			inputSchema: SummaryInput,
			outputSchema: SummaryOutput,
			annotations: READ_ONLY,
		},
		logged(tenant, "get_sales_summary", async ({ by, from, to, limit }) => {
			if (backwardsPeriod({ from, to })) return toolError(backwardsPeriod({ from, to })!);

			let found: SummaryRow[];
			let total: Omit<SummaryRow, "name">;
			try {
				[found, total] = await forTenant(tenant, async (db) => {
					const rows = await ask<SummaryRow>(db, SUMMARIES[by], "normalized", { from, to }, limit + 1); // one extra row shows whether there are more
					const [all] = await ask<Omit<SummaryRow, "name">>(db, "period_total", "normalized", { from, to }, 1);
					return [rows, all!];
				});
			} catch (error) {
				return databaseUnavailable(tenant, "get_sales_summary", error);
			}

			const rows = found.slice(0, limit);
			const output = { by, from: from ?? null, to: to ?? null, currency: "USD" as const, total, rows, more: found.length > limit };
			const lines =
				rows.length === 0
					? ["There are no sales on record in this period."]
					: [
							`Sales by ${by}, ${from ?? "the first sale"} to ${to ?? "the newest sale"} (US dollars):`,
							...rows.map((row) => `- ${row.name}: ${text(row)}`),
							`Whole period: ${text(total)}.`,
							...(output.more ? ["There are more rows: ask again with a higher limit or a shorter period."] : []),
						];
			return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: output };
		}),
	);
}
