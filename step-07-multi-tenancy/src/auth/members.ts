import { env, waitUntil } from "cloudflare:workers";
import { type Auth, createAuth, PAGES } from "./auth.ts";
import { currentRole } from "./companies.ts";

// How a company's admins let people in and out. The tools check that the caller is an admin, and
// the company always comes from their tenant context.
//
// Better Auth's own routes for this need a signed-in browser. A tool call has an access token
// instead, so these functions write to the same tables through Better Auth's database adapter.

export type Role = "admin" | "member";

/** An invitation works for two days. */
const INVITATION_MS = 2 * 24 * 60 * 60 * 1000;

const adapterOf = async (auth: Auth) => (await auth.$context).adapter;
const database = () => adapterOf(createAuth(env, { waitUntil }));

const memberByEmail = (orgId: string, email: string) =>
	env.DB.prepare(`SELECT u.id AS id FROM "user" u JOIN member m ON m.userId = u.id WHERE m.organizationId = ? AND u.email = ?`)
		.bind(orgId, email)
		.first<string>("id");

/** Ends every open invitation of this company for this address. */
async function cancelInvitations(adapter: Awaited<ReturnType<typeof database>>, orgId: string, email: string): Promise<void> {
	await adapter.updateMany({
		model: "invitation",
		where: [
			{ field: "organizationId", value: orgId },
			{ field: "email", value: email },
			{ field: "status", value: "pending" },
		],
		update: { status: "canceled" },
	});
}

/** Makes an invitation and returns the link to it, or null when the person is in the company already. */
export async function inviteMember(orgId: string, inviterId: string, email: string, role: Role): Promise<{ link: string; expiresAt: Date } | null> {
	if (await memberByEmail(orgId, email)) return null;
	const adapter = await database();
	// Only the newest invitation counts, so an older one can't bring back a role the admin no longer wants.
	await cancelInvitations(adapter, orgId, email);
	const expiresAt = new Date(Date.now() + INVITATION_MS);
	const { id } = await adapter.create<Record<string, unknown>, { id: string }>({
		model: "invitation",
		data: { organizationId: orgId, email, role, status: "pending", inviterId, expiresAt, createdAt: new Date() },
	});
	return { link: `${env.BETTER_AUTH_URL}${PAGES.acceptInvitation}?invitation=${encodeURIComponent(id)}`, expiresAt };
}

/** What came of removing someone or changing their role. */
export type MemberChange = "done" | "not_a_member" | "only_admin";

/** Takes someone out of the company. Their connections are refused from the next call on, because membership is read on every request. */
export function removeMember(orgId: string, email: string): Promise<MemberChange> {
	return change(orgId, email, async (adapter, where) => {
		// First, so the person can't come back in with an invitation that is still open.
		await cancelInvitations(adapter, orgId, email);
		await adapter.deleteMany({ model: "member", where });
	});
}

export function changeRole(orgId: string, email: string, role: Role): Promise<MemberChange> {
	return change(orgId, email, async (adapter, where) => {
		await adapter.updateMany({ model: "member", where, update: { role } });
	});
}

type Where = { field: string; value: string }[];

async function change(orgId: string, email: string, write: (adapter: Awaited<ReturnType<typeof database>>, where: Where) => Promise<void>): Promise<MemberChange> {
	const userId = await memberByEmail(orgId, email);
	if (!userId) return "not_a_member";
	try {
		await write(await database(), [
			{ field: "organizationId", value: orgId },
			{ field: "userId", value: userId },
		]);
		return "done";
	} catch (error) {
		// D1 itself refuses to leave a company without an admin (migrations/0003_only_admin.sql).
		if (error instanceof Error && error.message.includes("ONLY_ADMIN")) return "only_admin";
		throw error;
	}
}

/**
 * The invitation as its own receiver may see it, or null when it can't be used: it is unknown, used,
 * canceled or too old, it is for another address, or the person who sent it is no longer an admin.
 */
export async function findInvitation(auth: Auth, db: D1Database, id: string, email: string): Promise<{ id: string; company: string; role: string } | null> {
	const found = await (await adapterOf(auth)).findOne<{ id: string; organizationId: string; email: string; role: string; status: string; expiresAt: Date; inviterId: string }>({
		model: "invitation",
		where: [{ field: "id", value: id }],
	});
	if (!found || found.status !== "pending" || found.expiresAt.getTime() < Date.now() || found.email !== email) return null;
	if ((await currentRole(db, found.inviterId, found.organizationId)) !== "admin") return null;
	const company = await db.prepare("SELECT name FROM organization WHERE id = ?").bind(found.organizationId).first<string>("name");
	return company === null ? null : { id, company, role: found.role };
}
