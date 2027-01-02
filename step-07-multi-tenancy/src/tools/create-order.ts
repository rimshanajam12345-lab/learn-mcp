import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context.ts";
import { forTenant } from "../db/for-tenant.ts";
import { OrderProblem, saveOrder } from "../sales/new-order.ts";
import { ADDS_ONLY, logDatabaseError, toolError } from "./errors.ts";
import { logged } from "./log.ts";

/** The latest date it already is somewhere on Earth, so nobody's "today" is refused. */
const latestToday = (): string => new Date(Date.now() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);

// Strict: an unknown field, such as a price or a company, is refused and not silently ignored.
const CreateOrderInput = z
	.object({
		order_key: z
			.guid()
			.describe("A new random UUID that you make for this order. If you don't get an answer, or send the order again for any reason, use the same key, so it can't be saved twice. Use a new key for every new order, even one with the same products."),
		customer: z.string().trim().min(1).max(320).describe("The customer's full name or email, as it is on record."),
		order_date: z.iso
			.date()
			.refine((day) => day >= "2000-01-01" && day <= latestToday(), "The order date can't be in the future or before 2000.")
			.optional()
			.describe("The day of the order, as YYYY-MM-DD. Leave out for today. It can't be in the future."),
		items: z
			.array(
				z
					.object({
						product: z.string().trim().min(1).max(200).describe("The product's full name in the catalog."),
						quantity: z.number().int().min(1).max(10_000).describe("How many units, from 1 to 10,000."),
					})
					.strict(),
			)
			.min(1)
			.max(50)
			.refine((items) => new Set(items.map((i) => i.product.toLowerCase())).size === items.length, "A product is on the list twice. Put it there once, with the quantities added up.")
			.describe("What was ordered, each product once, up to 50. Prices come from the catalog, so there is no price here."),
	})
	.strict();

const CreateOrderOutput = z.object({
	already_saved: z.boolean().describe("True when this order_key was saved before. This is that order, and nothing new was added."),
	currency: z.literal("USD").describe("Every price is in US dollars."),
	order_number: z.string(),
	order_date: z.string(),
	customer: z.string(),
	items: z.array(z.object({ product: z.string(), quantity: z.number().int(), unit_price: z.number().describe("The catalog price when the order was saved."), line_total: z.number() })),
	total: z.number(),
});

export function registerCreateOrder(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"create_order",
		{
			title: "Record a new order",
			description:
				"Save one new order for the user's own company, with its customer, products and quantities. Use this only when the user asks to record, add or place an order. Before you call it, make sure the customer, every product and every quantity came from the user, and ask about anything missing: never guess. The server sets the order number and takes today's price from the catalog, so it can't give a discount or a special price. It can't add customers or products, and there is no tool to change or delete an order. Afterwards, tell the user the order number and the total.",
			inputSchema: CreateOrderInput,
			outputSchema: CreateOrderOutput,
			annotations: ADDS_ONLY,
		},
		logged(tenant, "create_order", async (wanted) => {
			let result: Awaited<ReturnType<typeof saveOrder>>;
			try {
				result = await forTenant(tenant, (db) => saveOrder(db, tenant, wanted), "write");
			} catch (error) {
				if (error instanceof OrderProblem) return toolError(error.message);
				logDatabaseError(tenant, "create_order", error);
				// The connection can drop after Postgres saved the order but before it said so.
				return toolError("The sales database didn't answer, so it isn't certain whether the order was saved. Send exactly the same order again with the same order_key: it can't be saved twice.");
			}
			const { order, alreadySaved } = result;
			const text = [
				alreadySaved ? `This order was already saved as ${order.order_number}. Nothing new was added.` : `Saved order ${order.order_number}.`,
				`${order.customer}, ${order.order_date} (US dollars):`,
				...order.items.map((i) => `- ${i.quantity} x ${i.product} at ${i.unit_price.toFixed(2)} = ${i.line_total.toFixed(2)}`),
				`Total: ${order.total.toFixed(2)}`,
			];
			return { content: [{ type: "text", text: text.join("\n") }], structuredContent: { already_saved: alreadySaved, currency: "USD" as const, ...order } };
		}),
	);
}
