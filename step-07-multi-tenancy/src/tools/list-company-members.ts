import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { CompanyMember, listCompanyMembers } from "../auth/companies.ts";
import type { TenantContext } from "../tenant/context.ts";
import { logDatabaseError, READ_ONLY, toolError } from "./errors.ts";
import { logged } from "./log.ts";

// There is no company argument on purpose. The model fills in arguments, so they
// can be wrong or planted by someone else; the company comes from the token only.
const ListCompanyMembersInput = z.object({
	limit: z.number().int().min(1).max(100).default(50).describe("How many members to return, from 1 to 100. Defaults to 50."),
	cursor: z
		.string()
		.min(1)
		.max(320)
		.optional()
		.describe("Leave out for the first page. To see more, pass the nextCursor from the previous list_company_members result."),
});

const ListCompanyMembersOutput = z.object({
	members: z.array(CompanyMember).describe("The members on this page, in order of email address."),
	nextCursor: z.string().optional().describe("Present when there are more members. Pass it as cursor to get the next page."),
});

export function registerListCompanyMembers(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"list_company_members",
		{
			title: "List my company's members (admins only)",
			description:
				"List the people in the user's own company on this sales server, with each person's name, email and role (admin or member). Use this when a company admin asks who is in their company, who has access, or who the admins are. Only company admins can use it; anyone else gets a 403 error. It always covers the company this connection was made for and can't show another one. These are the people who can sign in, not the customers who buy: for customers, use get_sales_summary.",
			inputSchema: ListCompanyMembersInput,
			outputSchema: ListCompanyMembersOutput,
			annotations: READ_ONLY,
		},
		logged(tenant, "list_company_members", async ({ limit, cursor }) => {
			// The check that matters is here, on every call. Hiding the tool from members
			// would not be enough, because a script can call it by name. The role was read
			// from D1 for this request, so a demoted admin is refused straight away.
			if (tenant.role !== "admin") {
				return toolError(
					"403 Forbidden: only company admins can list members. This connection is signed in as a member. Don't try again; tell the user to ask a company admin for the list, or to make them an admin.",
				);
			}

			let output: Awaited<ReturnType<typeof listCompanyMembers>>;
			try {
				output = await listCompanyMembers(env.DB, tenant.orgId, limit, cursor);
			} catch (error) {
				logDatabaseError(tenant, "list_company_members", error);
				return toolError("The member list could not be reached just now. Wait a moment and try again.");
			}
			const count = output.members.length;
			const header = count > 0 ? `${count} member${count === 1 ? "" : "s"}:` : "There are no more members.";
			const lines = output.members.map((m) => `- ${m.name} <${m.email}>, ${m.role}`);
			// Some apps show the model only this text, so the cursor has to be in here too.
			const more = output.nextCursor ? `\nThere are more members. If the user wants them, call list_company_members again with this cursor: ${output.nextCursor}` : "";
			return {
				content: [{ type: "text", text: [header, ...lines].join("\n") + more }],
				structuredContent: output,
			};
		}),
	);
}
