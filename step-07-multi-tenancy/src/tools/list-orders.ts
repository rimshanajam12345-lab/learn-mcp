import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.ts";
import { forTenant } from "../db/for-tenant.ts";
import { countOrders, fromCursor, listOrders, type Order, toCursor } from "../sales/orders.ts";
import { backwardsPeriod, databaseUnavailable, READ_ONLY, toolError } from "./errors.ts";
import { logged } from "./log.ts";

const PAGE = 50;

const ListOrdersInput = z.object({
	from: z.iso.date().optional().describe("Only orders on or after this day, as YYYY-MM-DD."),
	to: z.iso.date().optional().describe("Only orders on or before this day, as YYYY-MM-DD."),
	customer: z.string().trim().min(1).max(100).optional().describe("Only orders from customers whose name or email contains this text. Capitals don't matter."),
	product: z.string().trim().min(1).max(100).optional().describe("Only orders with a product whose name contains this text. Capitals don't matter."),
	limit: z.number().int().min(1).max(PAGE).default(PAGE).describe(`How many orders to return, from 1 to ${PAGE}. Defaults to ${PAGE}. Ask for fewer when the user wants only the latest few.`),
	cursor: z.string().min(1).max(400).optional().describe("Leave out for the first page. For the next one, pass nextCursor from the previous result and keep the same filters."),
});

const ListOrdersOutput = z.object({
	currency: z.literal("USD").describe("Every total is in US dollars."),
	matching: z.number().int().describe("How many orders match the filters, on all pages together."),
	orders: z
		.array(
			z.object({
				order_number: z.string(),
				order_date: z.string(),
				customer: z.string(),
				products: z.number().int().describe("How many different products are on the order."),
				units: z.number().int().describe("How many units, all products together."),
				total: z.number().describe("The value of the whole order, also when a product filter is set."),
			}),
		)
		.describe("The orders on this page, newest first."),
	nextCursor: z.string().optional().describe("Present when there are more orders. Pass it as cursor to get the next page."),
});

const line = (o: Order): string => `- ${o.order_number}, ${o.order_date}, ${o.customer}: ${o.total.toFixed(2)} (${o.units} units of ${o.products} products)`;

export function registerListOrders(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"list_orders",
		{
			title: "List my orders",
			description:
				"List single orders of the user's own company, newest first, with number, date, customer, units and total, up to 50 at a time. Filter by period, customer or product. Use this when the user wants to see, find or check orders. Show the first page, say how many orders match, and get the next page only when the user wants more. Don't page through everything to add up totals: use get_sales_summary for those. It changes nothing.",
			inputSchema: ListOrdersInput,
			outputSchema: ListOrdersOutput,
			annotations: READ_ONLY,
		},
		logged(tenant, "list_orders", async ({ limit, cursor, ...filters }) => {
			if (backwardsPeriod(filters)) return toolError(backwardsPeriod(filters)!);
			const after = cursor ? fromCursor(cursor) : null;
			if (cursor && !after) return toolError("That cursor is not valid. Pass nextCursor exactly as the last result gave it, or leave cursor out to start again.");

			let found: Order[];
			let matching: number;
			try {
				[found, matching] = await forTenant(tenant, async (db) => [
					await listOrders(db, filters, after, limit + 1), // one extra row shows whether there is another page
					await countOrders(db, filters),
				]);
			} catch (error) {
				return databaseUnavailable(tenant, "list_orders", error);
			}

			const orders = found.slice(0, limit);
			const last = orders.at(-1);
			const output = { currency: "USD" as const, matching, orders, ...(found.length > limit && last ? { nextCursor: toCursor(last) } : {}) };
			// Some apps show the model only this text, so the cursor has to be in here too.
			const text = [
				orders.length > 0
					? `${orders.length} of ${matching} matching orders, newest first (US dollars):`
					: matching > 0
						? "There are no more orders after this page."
						: "No orders match. Try a longer period or a shorter name, or leave a filter out.",
				...orders.map(line),
				...(output.nextCursor ? [`There are more orders. If the user wants them, call list_orders again with the same filters and this cursor: ${output.nextCursor}`] : []),
			];
			return { content: [{ type: "text", text: text.join("\n") }], structuredContent: output };
		}),
	);
}
