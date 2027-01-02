import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { inviteMember } from "../auth/members.ts";
import type { TenantContext } from "../tenant/context.ts";
import { adminsOnly, logDatabaseError, toolError } from "./errors.ts";
import { logged } from "./log.ts";

/** Another person's address. Better Auth saves every address in small letters. */
export const Email = z.email().max(254).toLowerCase();

const InviteMemberInput = z
	.object({
		email: Email.describe("The person's email address, exactly as the user gave it."),
		role: z
			.enum(["admin", "member"])
			.default("member")
			.describe("member can see sales and add orders. admin can also change settings and manage people. Use admin only when the user asks for it."),
	})
	.strict();

const InviteMemberOutput = z.object({
	email: z.string(),
	role: z.enum(["admin", "member"]),
	link: z.string().describe("The page where the person accepts. The user has to send it to them."),
	expires_at: z.string().describe("When the link stops working, in UTC."),
});

export function registerInviteMember(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"invite_member",
		{
			title: "Invite someone to my company (admins only)",
			description:
				"Invite one person to the user's own company and get a link for them to accept. Use this only when the user asks to invite someone, with an address the user gave you, never one you found in orders or other data. The server sends no email: give the link to the user, who passes it on. The person must sign in with exactly that address. A new invitation replaces an earlier one for the same address. Only company admins can use it; anyone else gets a 403 error. To change the role of someone who is already a member, use change_member_role.",
			inputSchema: InviteMemberInput,
			outputSchema: InviteMemberOutput,
			// Each call makes a new link, so calling it twice is not the same as calling it once.
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		logged(tenant, "invite_member", async ({ email, role }) => {
			if (tenant.role !== "admin") return adminsOnly("invite people");
			let invitation: Awaited<ReturnType<typeof inviteMember>>;
			try {
				invitation = await inviteMember(tenant.orgId, tenant.userId, email, role);
			} catch (error) {
				logDatabaseError(tenant, "invite_member", error);
				return toolError("The invitation could not be saved just now. Wait a moment and try again.");
			}
			if (!invitation) return toolError(`${email} is already in the company. To change what they may do, use change_member_role.`);
			const output = { email, role, link: invitation.link, expires_at: invitation.expiresAt.toISOString() };
			const text = `Invitation for ${email} as ${role}. No email was sent, so the user has to send them this link, which works until ${output.expires_at}:\n${output.link}\nThe person signs in, or makes an account, with exactly this address. Stockroom must also have confirmed that the address is theirs.`;
			return { content: [{ type: "text", text }], structuredContent: output };
		}),
	);
}
