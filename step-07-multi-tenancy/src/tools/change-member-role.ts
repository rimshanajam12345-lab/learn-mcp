import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { changeRole, type MemberChange } from "../auth/members.ts";
import type { TenantContext } from "../tenant/context.ts";
import { adminsOnly, CHANGES, logDatabaseError, toolError } from "./errors.ts";
import { Email } from "./invite-member.ts";
import { logged } from "./log.ts";

const ChangeMemberRoleInput = z
	.object({
		email: Email.describe("The member's email address. Use list_company_members if the user gave only a name."),
		role: z.enum(["admin", "member"]).describe("The role they get. admin can change settings and manage people; member can see sales and add orders."),
	})
	.strict();

const ChangeMemberRoleOutput = z.object({ email: z.string(), role: z.enum(["admin", "member"]) });

export function registerChangeMemberRole(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"change_member_role",
		{
			title: "Make a member an admin, or an admin a member (admins only)",
			description:
				"Change what one person may do in the user's own company. Use this only when the user asks for it and names the person. It works from that person's next call, also in connections they already have. The company must keep at least one admin, so its only admin can't become a member. Only company admins can use it; anyone else gets a 403 error. For someone who isn't in the company yet, use invite_member.",
			inputSchema: ChangeMemberRoleInput,
			outputSchema: ChangeMemberRoleOutput,
			annotations: CHANGES,
		},
		logged(tenant, "change_member_role", async ({ email, role }) => {
			if (tenant.role !== "admin") return adminsOnly("change roles");
			let result: MemberChange;
			try {
				result = await changeRole(tenant.orgId, email, role);
			} catch (error) {
				logDatabaseError(tenant, "change_member_role", error);
				return toolError("The role could not be changed just now. Wait a moment and try again.");
			}
			if (result === "not_a_member") return toolError(`${email} is not in the company. Check the address with list_company_members.`);
			if (result === "only_admin") return toolError(`${email} is the company's only admin, so nothing was changed. Make another member an admin first, then try again.`);
			return { content: [{ type: "text", text: `${email} is now ${role === "admin" ? "an admin" : "a member"}.` }], structuredContent: { email, role } };
		}),
	);
}
