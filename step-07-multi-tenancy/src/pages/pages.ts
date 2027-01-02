import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { type Auth, PAGES } from "../auth/auth.ts";
import { chosenCompany, listMemberships, type Membership } from "../auth/companies.ts";
import { findInvitation } from "../auth/members.ts";
import { SCRIPT, STYLE } from "./assets.ts";
import { escapeHtml, page, SCRIPT_PATH, STYLE_PATH } from "./html.ts";

const SCOPE_TEXT: Record<string, string> = {
	openid: "Know which account you are",
	profile: "See your name",
	email: "See your email address",
	offline_access: "Stay connected until you disconnect it",
	sales: "See your company's sales and add new orders (it can't change or delete existing ones), and see its settings and the names of your companies. If you are an admin: also change the settings, see the members, invite and remove people, and change their roles",
};

function signInPage(search: string): Response {
	return page(
		"Sign in to see your sales",
		`<form data-action="sign-in">
<label>Email <input name="email" type="email" autocomplete="username" required></label>
<label>Password <input name="password" type="password" autocomplete="current-password" required></label>
<button class="primary">Sign in</button>
</form>
<p>New here? <a href="${PAGES.signUp}${escapeHtml(search)}">Create an account</a></p>`,
	);
}

function signUpPage(search: string): Response {
	return page(
		"Create your account",
		`<form data-action="sign-up">
<label>Name <input name="name" autocomplete="name" maxlength="100" required></label>
<label>Email <input name="email" type="email" autocomplete="username" required></label>
<label>Password (8 characters or more) <input name="password" type="password" autocomplete="new-password" minlength="8" maxlength="128" required></label>
<button class="primary">Create account</button>
</form>
<p>You also get your own company, with you as its admin.</p>
<p>Already have an account? <a href="${PAGES.signIn}${escapeHtml(search)}">Sign in</a></p>`,
	);
}

function chooseCompanyPage(memberships: Membership[]): Response {
	const buttons = memberships.map(
		(m) => `<button data-company="${escapeHtml(m.orgId)}">${escapeHtml(m.name)} (${escapeHtml(m.role)})</button>`,
	);
	return page("Choose a company", `<p>The app will work with this company only.</p>\n<div class="choices">${buttons.join("\n")}</div>`);
}

/** Where the person goes after approving: the host, or the whole address for an app link that has no web host. */
export function describeRedirect(redirectUri: string): string {
	if (!URL.canParse(redirectUri)) return redirectUri;
	const url = new URL(redirectUri);
	return url.protocol === "https:" || url.protocol === "http:" ? url.host : redirectUri;
}

/**
 * An app's name, safe to show beside our own words. Invisible characters are removed,
 * because some reverse the text after them and could scramble "this name is not verified".
 * A very long name is cut, so it can't push the rest of the page out of sight.
 */
export function displayName(name: string | undefined): string {
	const clean = [...(name ?? "").replace(/\p{C}/gu, "").trim()];
	if (clean.length === 0) return "An app with no name";
	return clean.length > 60 ? `${clean.slice(0, 60).join("")}…` : clean.join("");
}

/** The signed parameters of the sign-in request, or null if they were changed or have expired. */
async function verifiedQuery(auth: Auth, params: URLSearchParams): Promise<URLSearchParams | null> {
	const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
	const query = new URLSearchParams([...params].filter(([key]) => signed.has(key)));
	const { secret } = await auth.$context;
	return (await verifyOAuthQueryParams(query.toString(), secret)) ? query : null;
}

const expired = (): Response =>
	page("This sign-in link is not valid", "<p>It has expired or was changed. Go back to Claude or ChatGPT and connect again.</p>", 400);

async function consentPage(auth: Auth, db: D1Database, request: Request, user: { id: string; email: string }, active: unknown): Promise<Response> {
	const query = await verifiedQuery(auth, new URL(request.url).searchParams);
	const clientId = query?.get("client_id");
	const redirectUri = query?.get("redirect_uri");
	if (!query || !clientId || !redirectUri) return expired();

	let company: Membership;
	try {
		company = chosenCompany(await listMemberships(db, user.id), active);
	} catch {
		return page("No company to connect", "<p>Your account doesn't belong to a company right now, so no app can be connected.</p>", 403);
	}
	const client = await auth.api.getOAuthClientPublic({ query: { client_id: clientId }, headers: request.headers }).catch(() => null);
	if (!client) return expired();

	// The name is whatever the app calls itself. The web address of its metadata document is what we actually checked.
	const verifiedHost = URL.canParse(clientId) ? new URL(clientId).host : null;
	const name = displayName(client.client_name);
	const scopes = (query.get("scope") ?? "").split(" ").filter(Boolean);
	const org = escapeHtml(company.orgId);
	return page(
		"Allow this app to see your sales and add orders?",
		`<dl>
<dt>App</dt><dd>${escapeHtml(name)} ${verifiedHost ? `(from ${escapeHtml(verifiedHost)})` : "(this name is not verified)"}</dd>
<dt>You will be sent to</dt><dd>${escapeHtml(describeRedirect(redirectUri))}</dd>
<dt>Company</dt><dd>${escapeHtml(company.name)}</dd>
<dt>Signed in as</dt><dd>${escapeHtml(user.email)}</dd>
<dt>It will be able to</dt><dd><ul>${scopes.map((s) => `<li>${escapeHtml(SCOPE_TEXT[s] ?? s)}</li>`).join("")}</ul></dd>
</dl>
<p>Only allow this if you started it yourself and you recognize the address above.</p>
<div class="choices">
<button class="primary" data-accept="true" data-org="${org}">Allow</button>
<button data-accept="false">Cancel</button>
<button id="switch-account">Use a different account</button>
</div>`,
	);
}

/** Where someone who was invited joins the company. They must be signed in with the address the invitation is for. */
async function invitationPage(auth: Auth, db: D1Database, search: string, user: { email: string; emailVerified: boolean }): Promise<Response> {
	const account = `<p>You are signed in as ${escapeHtml(user.email)}.</p>\n<div class="choices"><button id="switch-account">Use a different account</button></div>`;
	const invitation = await findInvitation(auth, db, new URLSearchParams(search).get("invitation") ?? "", user.email);
	// The same answer in every case, so a link in the wrong hands tells nothing about the company.
	if (!invitation) return page("This invitation can't be used", `<p>It is for another address, or it was used, replaced or is too old. Ask a company admin for a new one.</p>\n${account}`, 404);
	if (!user.emailVerified) {
		return page("Your address isn't confirmed yet", `<p>This server sends no email, so Stockroom has to confirm that this address is yours. Ask Stockroom, then open this link again.</p>\n${account}`, 403);
	}
	return page(
		`Join ${displayName(invitation.company)}?`,
		`<section>
<p>You were invited as ${invitation.role === "admin" ? "an admin" : "a member"}. ${invitation.role === "admin" ? "You will be able to see its sales, change its settings and manage its people." : "You will be able to see its sales and add orders."}</p>
<div class="choices"><button class="primary" data-invitation="${escapeHtml(invitation.id)}">Join</button></div>
${account}
</section>`,
	);
}

/**
 * Serves the sign-in pages and their two files. Returns null for any other path.
 * `getAuth` builds Better Auth, and is called only by the pages that need it.
 */
export async function handlePage(getAuth: () => Auth, db: D1Database, request: Request): Promise<Response | null> {
	const { pathname, search } = new URL(request.url);
	const paths: string[] = [...Object.values(PAGES), SCRIPT_PATH, STYLE_PATH];
	if (!paths.includes(pathname)) return null;
	if (request.method !== "GET" && request.method !== "HEAD") {
		return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
	}

	const file = (body: string, type: string): Response =>
		new Response(body, { headers: { "content-type": type, "x-content-type-options": "nosniff", "cache-control": "no-cache" } });
	if (pathname === SCRIPT_PATH) return file(SCRIPT, "text/javascript; charset=utf-8");
	if (pathname === STYLE_PATH) return file(STYLE, "text/css; charset=utf-8");
	if (pathname === PAGES.signIn) return signInPage(search);
	if (pathname === PAGES.signUp) return signUpPage(search);

	// The other pages are for someone who is signed in.
	const auth = getAuth();
	const current = await auth.api.getSession({ headers: request.headers });
	if (!current) return new Response(null, { status: 302, headers: { location: PAGES.signIn + search, "cache-control": "no-store" } });
	if (pathname === PAGES.chooseCompany) return chooseCompanyPage(await listMemberships(db, current.user.id));
	if (pathname === PAGES.acceptInvitation) return invitationPage(auth, db, search, current.user);
	return consentPage(auth, db, request, current.user, current.session.activeOrganizationId);
}
