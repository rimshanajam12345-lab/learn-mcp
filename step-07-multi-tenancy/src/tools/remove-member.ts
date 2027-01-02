import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type MemberChange, removeMember } from "../auth/members.ts";
import type { TenantContext } from "../tenant/context.ts";
import { adminsOnly, CHANGES, logDatabaseError, toolError } from "./errors.ts";
import { Email } from "./invite-member.ts";
import { logged } from "./log.ts";

const RemoveMemberInput = z
	.object({ email: Email.describe("The member's email address. Use list_company_members if the user gave only a name.") })
	.strict();

const RemoveMemberOutput = z.object({ removed: z.string().describe("The address of the person who was removed.") });

export function registerRemoveMember(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"remove_member",
		{
			title: "Remove someone from my company (admins only)",
			description:
				"Remove one person from the user's own company. They lose access on their next call, in every app, and open invitations for their address stop working. The orders they recorded stay. Use this only when the user asks for it, and check with the user first if more than one person could be meant. The company must keep at least one admin, so its only admin can't be removed: another member has to be made an admin first, with change_member_role. Only company admins can use it; anyone else gets a 403 error.",
			inputSchema: RemoveMemberInput,
			outputSchema: RemoveMemberOutput,
			annotations: CHANGES,
		},
		logged(tenant, "remove_member", async ({ email }) => {
			if (tenant.role !== "admin") return adminsOnly("remove people");
			let result: MemberChange;
			try {
				result = await removeMember(tenant.orgId, email);
			} catch (error) {
				logDatabaseError(tenant, "remove_member", error);
				return toolError("The person could not be removed just now. Wait a moment and try again.");
			}
			if (result === "not_a_member") return toolError(`${email} is not in the company. Check the address with list_company_members.`);
			if (result === "only_admin") {
				return toolError(
					`${email} is the company's only admin, so they can't be removed: nobody could invite or remove people any more. Make another member an admin first with change_member_role, then try again. Ask the user who that should be, and don't choose for them.`,
				);
			}
			return { content: [{ type: "text", text: `${email} was removed. They lose access on their next call.` }], structuredContent: { removed: email } };
		}),
	);
}
