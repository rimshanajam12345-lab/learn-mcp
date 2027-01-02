import { APIError } from "better-auth/api";
import { z } from "zod";

/** One company a person belongs to, with their role in it. */
export type Membership = { orgId: string; name: string; role: "admin" | "member" };

/** The companies this person belongs to right now, read fresh from D1 every time. */
export async function listMemberships(db: D1Database, userId: string): Promise<Membership[]> {
	const { results } = await db
		.prepare(
			`SELECT o.id AS orgId, o.name AS name, CASE WHEN ${IS_ADMIN} THEN 'admin' ELSE 'member' END AS role
			 FROM member m JOIN organization o ON o.id = m.organizationId
			 WHERE m.userId = ? GROUP BY o.id ORDER BY o.name, o.id`,
		)
		.bind(userId)
		.all<Membership>();
	return results;
}

// Better Auth may store several roles in one field ("member,admin"), and the table
// allows two rows for the same person and company. So "admin" must be a whole word
// in the list, and when rows disagree the lower role wins.
const IS_ADMIN = `MIN(instr(',' || replace(m.role, ' ', '') || ',', ',admin,') > 0)`;

/** This person's role in this company right now, or null when they are not in it. */
export async function currentRole(db: D1Database, userId: string, orgId: string): Promise<"admin" | "member" | null> {
	const row = await db
		.prepare(`SELECT COUNT(*) AS found, ${IS_ADMIN} AS isAdmin FROM member m WHERE m.userId = ? AND m.organizationId = ?`)
		.bind(userId, orgId)
		.first<{ found: number; isAdmin: number | null }>();
	if (!row || row.found === 0) return null;
	return row.isAdmin === 1 ? "admin" : "member";
}

/** What an admin sees about each person in the company. */
export const CompanyMember = z.object({
	name: z.string().describe("The person's name."),
	email: z.string().describe("The person's email address."),
	role: z.enum(["admin", "member"]).describe("What the person may do in the company."),
});
export type CompanyMember = z.infer<typeof CompanyMember>;

/** One page of a company's members, by email address. The cursor is the last address on the page before. */
export async function listCompanyMembers(
	db: D1Database,
	orgId: string,
	limit: number,
	cursor = "",
): Promise<{ members: CompanyMember[]; nextCursor?: string }> {
	const { results } = await db
		.prepare(
			`SELECT u.name AS name, u.email AS email, CASE WHEN ${IS_ADMIN} THEN 'admin' ELSE 'member' END AS role
			 FROM member m JOIN "user" u ON u.id = m.userId
			 WHERE m.organizationId = ? AND u.email > ?
			 GROUP BY u.id ORDER BY u.email LIMIT ?`,
		)
		.bind(orgId, cursor, limit + 1) // one extra row tells us whether there is another page
		.all<CompanyMember>();
	const members = results.slice(0, limit);
	return results.length > limit ? { members, nextCursor: members.at(-1)!.email } : { members };
}

/**
 * Gives a person their own company the first time they sign in, as its admin.
 *
 * It starts on the shared tier. That is a choice made here, for a new and empty company, and not
 * a guess about one that has lost its row.
 *
 * All ids are built from the user id and the three inserts run as one D1
 * transaction, so two sign-ins at the same moment still make one company.
 * Someone who already belongs to a company gets nothing new. The last condition
 * matters for safety: a person removed from this company by another admin must
 * not get back in just by signing in again.
 */
export async function ensurePersonalCompany(db: D1Database, user: { id: string; name: string }): Promise<void> {
	const orgId = `personal-${user.id}`;
	const now = new Date().toISOString();
	await db.batch([
		db
			.prepare(
				`INSERT INTO tenants (org_id, tier, database_binding)
				 SELECT ?1, 'shared', 'HYPERDRIVE'
				 WHERE NOT EXISTS (SELECT 1 FROM member WHERE userId = ?2)
				   AND NOT EXISTS (SELECT 1 FROM organization WHERE id = ?1)
				 ON CONFLICT DO NOTHING`,
			)
			.bind(orgId, user.id),
		db
			.prepare(
				`INSERT INTO organization (id, name, slug, createdAt)
				 SELECT ?1, ?2, ?1, ?3 WHERE NOT EXISTS (SELECT 1 FROM member WHERE userId = ?4)
				   AND EXISTS (SELECT 1 FROM tenants WHERE org_id = ?1)
				 ON CONFLICT DO NOTHING`,
			)
			.bind(orgId, `${user.name}'s company`, now, user.id),
		db
			.prepare(
				`INSERT INTO member (id, organizationId, userId, role, createdAt)
				 SELECT ?1, ?1, ?2, 'admin', ?3
				 WHERE EXISTS (SELECT 1 FROM organization WHERE id = ?1)
				   AND NOT EXISTS (SELECT 1 FROM member WHERE userId = ?2 OR organizationId = ?1)
				 ON CONFLICT DO NOTHING`,
			)
			.bind(orgId, user.id, now),
	]);
}

/** Does this person still have to pick a company before they can approve the app? */
export function needsCompanyChoice(memberships: Membership[], activeOrgId: unknown, isContinuation: boolean): boolean {
	if (memberships.length <= 1) return false; // nothing to choose
	// Ask on every new connection. After the choose-company page, go on only if the choice is a real membership.
	return !isContinuation || !memberships.some((m) => m.orgId === activeOrgId);
}

/** The company this connection is for. Fails when there is none, so no token can exist without a company. */
export function chosenCompany(memberships: Membership[], activeOrgId: unknown): Membership {
	const chosen = memberships.find((m) => m.orgId === activeOrgId) ?? (memberships.length === 1 ? memberships[0] : undefined);
	if (!chosen) {
		throw new APIError("FORBIDDEN", {
			error: "access_denied",
			error_description: "You need to belong to a company, and choose one, before connecting an app.",
		});
	}
	return chosen;
}
