import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { currentRole } from "../auth/companies.ts";
import { findTenantDatabase, TenantDatabase } from "../db/router.ts";

// Ids become parts of names such as org:<orgId>:settings, so an id with a ":" in it
// could point at someone else's. Allow plain ids only.
export const Id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

/** Who is calling, and for which company, for this one request. Tools get it as a value and never from their arguments. */
export const TenantContext = z.object({
	orgId: Id,
	userId: Id,
	/** What the person may do in this company right now. The company decides which data they reach. */
	role: z.enum(["admin", "member"]),
	/** Where the company's data lives. For the router only: a tool must not behave differently because of it. */
	...TenantDatabase.shape,
	/** A new id for each request, so its log lines and its background work can be found together. */
	requestId: z.uuid(),
	/** The app the token was given to, such as Claude or ChatGPT. */
	app: z.string().min(1),
});
export type TenantContext = z.infer<typeof TenantContext>;

/** The parts of a verified token we use. Other claims are ignored. */
const VerifiedClaims = z.object({
	sub: Id,
	org_id: Id,
	azp: z.string().min(1), // the app the token was given to
	scope: z.string(),
	exp: z.number(),
});

/** Why a caller with a good token is still refused. */
export type Refusal = "not_a_member" | "not_set_up";

/**
 * Turns a token that has ALREADY been verified into the tenant context, or says why
 * the caller must be refused. It runs once for each request.
 *
 * This is the only place the user and the company are decided. Both come from
 * the token, which only this server can sign, so a token speaks for one company for
 * its whole life. The role is not in the token: it is read from D1 on every request, so
 * removing or demoting someone takes effect on their next call, even though their token
 * has not expired yet.
 *
 * A company without a working row in the tenants table is refused too. The server doesn't know where
 * its data belongs, and a guess could put it among other companies' data.
 *
 * If D1 fails this throws, and the caller of this function refuses the request.
 */
export async function resolveTenant(db: D1Database, claims: unknown): Promise<AuthInfo | Refusal> {
	const parsed = VerifiedClaims.safeParse(claims);
	if (!parsed.success) return "not_a_member"; // for example, a token without a company
	const { sub: userId, org_id: orgId, azp: app, scope, exp } = parsed.data;

	const role = await currentRole(db, userId, orgId);
	if (role === null) return "not_a_member"; // no longer in this company

	const requestId = crypto.randomUUID();
	const home = await findTenantDatabase(db, orgId);
	if (home === null) {
		// The company's id is what an operator needs to add or correct the row.
		console.error({ event: "tenant_not_set_up", requestId, orgId, fix: "Check this company's row in the tenants table, and that its database_binding is in cloudflare.config.ts." });
		return "not_set_up";
	}

	const tenant: TenantContext = { orgId, userId, role, ...home, requestId, app };
	return {
		token: "", // checked already; tools have no use for it, so they never see it
		clientId: app,
		scopes: scope.split(" "),
		expiresAt: exp,
		extra: { tenant },
	};
}

/** Reads the context back where the MCP server is built. Throws when it is missing, so no server exists without one. */
export function tenantOf(authInfo: AuthInfo | undefined): TenantContext {
	return TenantContext.parse(authInfo?.extra?.tenant);
}
