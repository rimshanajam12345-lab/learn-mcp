// Which of Better Auth's addresses this server answers, and how much data each may be sent.

const BASE = "/api/auth";

// Better Auth and its plugins bring about 70 routes, and most are open to anyone who is
// signed in. For example, /organization/list-members shows every colleague's email address
// to a plain member, which goes around the admin check in list_company_members. So only the
// routes listed here are answered. A route added by an update stays closed until we add it.
const OPEN_ROUTES: ReadonlySet<string> = new Set(
	[
		// Used by our own pages (see pages/assets.ts).
		"/sign-up/email",
		"/sign-in/email",
		"/sign-out",
		"/organization/set-active",
		"/organization/accept-invitation",
		"/oauth2/continue",
		"/oauth2/consent",
		// Used by Claude, ChatGPT and other apps. The sign-in details we publish name these.
		"/oauth2/authorize",
		"/oauth2/token",
		"/oauth2/register",
		"/oauth2/revoke",
		"/oauth2/introspect",
		"/oauth2/userinfo",
		"/oauth2/end-session",
		"/oauth2/end-session/confirm",
		"/jwks",
		"/.well-known/oauth-authorization-server",
		"/.well-known/openid-configuration",
		// Where a person lands when a sign-in request is wrong.
		"/error",
	].map((route) => BASE + route),
);

/** The most data one sign-in request may carry. Real ones are a few kilobytes. */
export const MAX_AUTH_BODY = 16 * 1024;

/** Is this one of the sign-in addresses we answer? The match is exact, so a trailing "/" or different capitals don't get past it. */
export const isOpenAuthPath = (pathname: string): boolean => OPEN_ROUTES.has(pathname) || pathname.startsWith("/.well-known/");

/**
 * Reads the body, up to the limit, and returns the request ready to pass on, or null
 * when it is too large. Signing up and registering an app need no account and are
 * saved in D1, so without a limit a stranger could fill the database.
 *
 * It counts the bytes that arrive, because a Content-Length header may be missing.
 */
export async function withLimitedBody(request: Request): Promise<Request | null> {
	if (!request.body) return request;
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > MAX_AUTH_BODY) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	return new Request(request.url, { method: request.method, headers: request.headers, body: await new Blob(chunks).arrayBuffer() });
}
