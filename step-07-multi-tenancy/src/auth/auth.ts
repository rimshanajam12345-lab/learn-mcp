import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadata, isAllowedMetadataUrl } from "./client-metadata.ts";
import { chosenCompany, currentRole, ensurePersonalCompany, listMemberships, needsCompanyChoice } from "./companies.ts";

export const PAGES = {
	signIn: "/sign-in",
	signUp: "/sign-up",
	chooseCompany: "/choose-company",
	consent: "/consent",
	acceptInvitation: "/accept-invitation",
} as const;

/** The exact address every token is made for. Issuing and checking tokens both use this one function, so they can't drift apart. */
export const mcpResource = (baseURL: string): string => `${baseURL}/mcp`;

type AuthConfig = {
	/** What Better Auth stores its tables in: D1 in the Worker, an in-memory SQLite in the schema CLI. */
	database: BetterAuthOptions["database"];
	/** The same D1 database, for our own company queries. */
	db: D1Database;
	baseURL: string;
	secret: string;
};

export function buildAuth({ database, db, baseURL, secret }: AuthConfig) {
	return betterAuth({
		appName: "Stockroom sales",
		baseURL,
		basePath: "/api/auth",
		secret,
		database,

		// No email is sent in this step, so an address is never proven to belong to the person.
		emailAndPassword: { enabled: true },

		// /token would hand out a session JWT signed with the same key as access tokens.
		// Invitations are made by the invite_member tool, so only accepting one is open here.
		// This is a second lock: auth/routes.ts already answers only the routes we use.
		disabledPaths: [
			"/token",
			"/organization/invite-member",
			"/organization/reject-invitation",
			"/organization/cancel-invitation",
		],

		hooks: {
			before: createAuthMiddleware(async (ctx) => {
				// An app that registers itself may name an address to be told when someone signs out.
				// Our server would then send requests to any address a stranger picked, so refuse it.
				if (ctx.path === "/oauth2/register" && ctx.body?.backchannel_logout_uri !== undefined) {
					throw new APIError("BAD_REQUEST", {
						error: "invalid_client_metadata",
						error_description: "backchannel_logout_uri is not supported.",
					});
				}
			}),
		},

		databaseHooks: {
			session: {
				create: {
					// Runs at every sign-in, on the server, so a page can't skip it.
					before: async (session) => {
						const user = await db
							.prepare(`SELECT id, name FROM "user" WHERE id = ?`)
							.bind(session.userId)
							.first<{ id: string; name: string }>();
						if (!user) return;
						await ensurePersonalCompany(db, user);
						const memberships = await listMemberships(db, user.id);
						// With one company there is nothing to choose, so start in it.
						return { data: { ...session, activeOrganizationId: memberships.length === 1 ? memberships[0]?.orgId : null } };
					},
				},
			},
		},

		rateLimit: {
			enabled: true,
			storage: "database", // every request builds a new instance, so counts kept in memory would be lost
			window: 60,
			max: 100,
			customRules: {
				"/sign-in/email": { window: 60, max: 5 }, // slows down password guessing
				"/sign-up/email": { window: 60, max: 3 },
			},
		},
		advanced: {
			// Cloudflare sets this header itself, so a caller can't fake an address to dodge the limits.
			ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
		},

		plugins: [
			// Companies and roles. The person who creates a company is its admin, so only
			// "admin" and "member" are used. Personal companies are made in the hook above.
			organization({
				creatorRole: "admin",
				allowUserToCreateOrganization: false,
				// Anyone can sign up with someone else's address, so an address alone proves nothing.
				requireEmailVerificationOnInvitation: true,
				organizationHooks: {
					beforeAcceptInvitation: async ({ invitation, user }) => {
						// An admin who was removed or demoted must not let people in with an old invitation.
						const sender = await currentRole(db, invitation.inviterId, invitation.organizationId);
						const receiver = await currentRole(db, user.id, invitation.organizationId);
						if (sender !== "admin" || receiver !== null) throw new APIError("FORBIDDEN", { message: "This invitation can't be used any more. Ask a company admin for a new one." });
					},
				},
			}),

			// Signs access tokens and publishes the public keys that check them.
			jwt({ disableSettingJwtHeader: true }),

			// The OAuth server for this MCP server (so there is no separate oauthProvider()).
			mcp({
				resource: mcpResource(baseURL), // every token is for this exact address and no other
				loginPage: PAGES.signIn,
				signup: { page: PAGES.signUp },
				consentPage: PAGES.consent,
				scopes: ["openid", "profile", "email", "offline_access", "sales"],
				grantTypes: ["authorization_code", "refresh_token"], // a person is always behind a token
				resourceSeedScope: "process", // don't re-check the resource row on every request

				// The older way for an app to register itself, kept as a fallback for apps
				// without a metadata document. Anyone can call it, so it is rate limited.
				allowDynamicClientRegistration: true,
				allowUnauthenticatedClientRegistration: true,
				clientRegistrationDefaultApplicationType: "infer",
				rateLimit: { register: { window: 60, max: 5 } },

				// Signed-in people can't create or edit app registrations or resources themselves.
				clientPrivileges: () => false,
				resourcePrivileges: () => false,

				postLogin: {
					page: PAGES.chooseCompany,
					shouldRedirect: async ({ user, session, isContinuation }) =>
						needsCompanyChoice(await listMemberships(db, user.id), session.activeOrganizationId, isContinuation),
					// Approval is stored per company, and this id comes back below as referenceId.
					consentReferenceId: async ({ user, session }) =>
						chosenCompany(await listMemberships(db, user.id), session.activeOrganizationId).orgId,
				},

				// Runs each time a token is issued or refreshed. A person who has left the
				// company gets no new token.
				customAccessTokenClaims: async ({ user, referenceId }) => {
					const memberships = user ? await listMemberships(db, user.id) : [];
					if (!referenceId || !memberships.some((m) => m.orgId === referenceId)) {
						throw new APIError("BAD_REQUEST", {
							error: "invalid_grant",
							error_description: "This person no longer belongs to the company this connection was made for.",
						});
					}
					return { org_id: referenceId };
				},
			}),

			// Lets Claude and ChatGPT identify themselves with a public metadata document.
			cimd({
				metadataProfile: "mcp-2026-07-28",
				fetchClientMetadataResource: fetchClientMetadata,
				isMetadataDocumentUrlAllowed: isAllowedMetadataUrl,
			}),
		],
	});
}

export type Auth = ReturnType<typeof buildAuth>;

/**
 * Builds Better Auth for one request. Never keep the result in a module-level
 * variable: on Workers, a database call started by one request can't be waited
 * on by another, so a shared instance can hang.
 *
 * It starts working (reading D1) as soon as it is built. waitUntil lets that
 * finish even if the visitor closes the page: in our tests, a start that was cut
 * off halfway left the next request hanging.
 */
export function createAuth(env: Env, ctx: Pick<ExecutionContext, "waitUntil">): Auth {
	const auth = buildAuth({ database: env.DB, db: env.DB, baseURL: env.BETTER_AUTH_URL, secret: env.BETTER_AUTH_SECRET });
	ctx.waitUntil(auth.$context.catch(() => {})); // a real failure is reported by the request that uses it
	return auth;
}
