import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.ts";
import { forTenant } from "../db/for-tenant.ts";
import { ask, QUESTION_NAMES, QUESTIONS, type Row } from "../sales/questions.ts";
import { backwardsPeriod, databaseUnavailable, READ_ONLY, toolError } from "./errors.ts";
import { logged } from "./log.ts";

const AnswerInput = z.object({
	question: z
		.enum(QUESTION_NAMES)
		.describe(`Which question to answer. ${QUESTION_NAMES.map((name) => `${name}: ${QUESTIONS[name].about}`).join("; ")}.`),
	from: z.iso.date().optional().describe("First day to include, as YYYY-MM-DD. Leave out to start at the first sale."),
	to: z.iso.date().optional().describe("Last day to include, as YYYY-MM-DD. Leave out to go up to the newest sale."),
	limit: z.number().int().min(1).max(50).default(12).describe("How many rows to return, from 1 to 50. Defaults to 12."),
});

const AnswerOutput = z.object({
	question: z.enum(QUESTION_NAMES),
	from: z.string().nullable().describe("The first day asked for, or null for no limit."),
	to: z.string().nullable().describe("The last day asked for, or null for no limit."),
	currency: z.literal("USD").describe("Every price and revenue figure is in US dollars."),
	rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))).describe("The answer, one object per row."),
	more: z.boolean().describe("True when there are more rows than the limit allowed."),
	salesRecorded: z
		.object({ first: z.string(), last: z.string() })
		.nullable()
		.describe("The dates of the company's first and last sale on record, or null when it has none."),
});

const line = (row: Row): string => `- ${Object.entries(row).map(([name, value]) => `${name}: ${value ?? "none"}`).join(", ")}`;

export function registerAnswerBusinessQuestion(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"answer_business_question",
		{
			title: "Answer a question about my sales",
			description:
				"Answer a question about the sales of the user's own company: revenue by category or city, largest orders, average order value, price changes, products that didn't sell and customers who stopped ordering. For totals by month, product or customer use get_sales_summary, and for a list of orders use list_orders. Pick the closest question from the list, and set from and to when they mention a period. It can't run SQL or any other question: if none fits, say so and offer the closest one. It changes nothing.",
			inputSchema: AnswerInput,
			outputSchema: AnswerOutput,
			annotations: READ_ONLY,
		},
		logged(tenant, "answer_business_question", async ({ question, from, to, limit }) => {
			if (backwardsPeriod({ from, to })) return toolError(backwardsPeriod({ from, to })!);

			let found: Row[];
			let salesRecorded: { first: string; last: string } | null;
			try {
				[found, salesRecorded] = await forTenant(tenant, async (db) => {
					const rows = await ask(db, question, "normalized", { from, to }, limit + 1); // one extra row shows whether there are more
					const [span] = await db.query<{ first: string | null; last: string | null }>(
						"SELECT min(order_date)::text AS first, max(order_date)::text AS last FROM orders WHERE org_id = $1",
					);
					return [rows, span?.first && span.last ? { first: span.first, last: span.last } : null];
				});
			} catch (error) {
				return databaseUnavailable(tenant, "answer_business_question", error);
			}

			const rows = found.slice(0, limit);
			const output = { question, from: from ?? null, to: to ?? null, currency: "USD" as const, rows, more: found.length > limit, salesRecorded };
			const period = `${from ?? "the first sale"} to ${to ?? "the newest sale"}`;
			const text = !salesRecorded
				? ["This company has no sales on record yet, so there is nothing to answer from. Don't read this as zero revenue."]
				: [
						`${question}, ${period} (US dollars):`,
						...(rows.length > 0 ? rows.map(line) : [QUESTIONS[question].whenEmpty]),
						...(output.more ? ["There are more rows: ask again with a higher limit or a shorter period."] : []),
						`Sales on record run from ${salesRecorded.first} to ${salesRecorded.last}.`,
					];
			return { content: [{ type: "text", text: text.join("\n") }], structuredContent: output };
		}),
	);
}
