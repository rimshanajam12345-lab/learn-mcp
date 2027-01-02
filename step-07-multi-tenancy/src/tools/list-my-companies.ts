import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { listMemberships } from "../auth/companies.ts";
import type { TenantContext } from "../tenant/context.ts";
import { logDatabaseError, READ_ONLY, toolError } from "./errors.ts";
import { logged } from "./log.ts";

const MAX = 100;

const ListMyCompaniesOutput = z.object({
	companies: z
		.array(
			z.object({
				name: z.string(),
				role: z.enum(["admin", "member"]).describe("What the user may do in that company."),
				connected: z.boolean().describe("True for the one company this connection works with."),
			}),
		)
		.describe(`The user's companies, by name, up to ${MAX}.`),
});

export function registerListMyCompanies(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"list_my_companies",
		{
			title: "List my companies",
			description:
				"List the companies the user belongs to on this sales server, with their role in each, and show which one this connection works with. Use this when the user asks which company they are in, or wants to work in another one. No tool can switch: to work in another company, the user disconnects this server in Claude or ChatGPT, connects it again and chooses that company. It changes nothing.",
			inputSchema: z.object({}),
			outputSchema: ListMyCompaniesOutput,
			annotations: READ_ONLY,
		},
		logged(tenant, "list_my_companies", async () => {
			let companies: z.infer<typeof ListMyCompaniesOutput>["companies"];
			try {
				const memberships = await listMemberships(env.DB, tenant.userId);
				companies = memberships.slice(0, MAX).map(({ orgId, name, role }) => ({ name, role, connected: orgId === tenant.orgId }));
			} catch (error) {
				logDatabaseError(tenant, "list_my_companies", error);
				return toolError("The list of companies could not be reached just now. Wait a moment and try again.");
			}
			const text = [
				...companies.map((c) => `- ${c.name}, ${c.role}${c.connected ? " (this connection works with this company)" : ""}`),
				"To work in another company, disconnect this server in the app, connect it again and choose that company. No tool can switch companies.",
			];
			return { content: [{ type: "text", text: text.join("\n") }], structuredContent: { companies } };
		}),
	);
}
