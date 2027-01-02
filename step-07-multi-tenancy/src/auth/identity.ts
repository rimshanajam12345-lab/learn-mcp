import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { currentRole } from "./companies.ts";

// Ids become parts of storage keys such as org:<orgId>:user:<userId>:..., so an
// id with a ":" in it could point at someone else's keys. Allow plain ids only.
const Id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

/** Who is calling, for this one request. Tools get it as a value and never from their arguments. */
export const Identity = z.object({
	userId: Id,
	orgId: Id,
	role: z.enum(["admin", "member"]),
});
export type Identity = z.infer<typeof Identity>;

/** The parts of a verified token we use. Other claims are ignored. */
const VerifiedClaims = z.object({
	sub: Id,
	org_id: Id,
	azp: z.string().min(1), // the app the token was given to
	scope: z.string(),
	exp: z.number(),
});

/**
 * Turns a token that has ALREADY been verified into the caller's identity, or
 * null when the caller must be refused.
 *
 * This is the only place the user and the company are decided. Both come from
 * the token, which only this server can sign. The role is not in the token: it is
 * read from D1 on every request, so removing or demoting someone takes effect on
 * their next call, even though their token has not expired yet.
 *
 * If D1 fails this throws, and the caller of this function refuses the request.
 */
export async function resolveCaller(db: D1Database, claims: unknown): Promise<AuthInfo | null> {
	const parsed = VerifiedClaims.safeParse(claims);
	if (!parsed.success) return null; // for example, a token without a company
	const { sub: userId, org_id: orgId, azp, scope, exp } = parsed.data;

	const role = await currentRole(db, userId, orgId);
	if (role === null) return null; // no longer in this company

	const identity: Identity = { userId, orgId, role };
	return {
		token: "", // checked already; tools have no use for it, so they never see it
		clientId: azp,
		scopes: scope.split(" "),
		expiresAt: exp,
		extra: { identity },
	};
}

/** Reads the identity back where the MCP server is built. Throws when it is missing, so no server exists without one. */
export function identityOf(authInfo: AuthInfo | undefined): Identity {
	return Identity.parse(authInfo?.extra?.identity);
}
