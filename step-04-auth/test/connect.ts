import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, vi } from "vitest";
import { createAuth } from "../src/auth/auth.ts";
import { Browser, ORIGIN, RESOURCE, signUp, userId } from "./auth.ts";

// Connects an app the way Claude does: authorize, choose a company, approve,
// swap the code for a token. The tokens in the tests are real ones from this flow.

// Claude's own published document (https://claude.ai/oauth/mcp-oauth-client-metadata), copied on 2026-12-23.
export const CLAUDE = {
	client_id: "https://claude.ai/oauth/mcp-oauth-client-metadata",
	client_name: "Claude",
	client_uri: "https://claude.ai",
	redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
	grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
	response_types: ["code"],
	token_endpoint_auth_method: "none",
};
export const CALLBACK = CLAUDE.redirect_uris[0]!;
const VERIFIER = "a-test-verifier-that-is-at-least-43-characters-long";

export type Tokens = { access_token: string; refresh_token?: string };
export type Claims = { aud: string | string[]; org_id?: string; sub: string; iss: string; scope: string };

const base64url = (bytes: ArrayBuffer): string => Buffer.from(bytes).toString("base64url");
export const claimsOf = (token: string): Claims => JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as Claims;
export const urlOf = async (response: Response): Promise<URL> => {
	const body = (await response.json()) as { url?: string };
	expect(body.url, JSON.stringify(body)).toBeTruthy();
	return new URL(body.url!, ORIGIN);
};

/** What the app opens in the person's browser. Returns the page the person lands on. */
export async function authorize(browser: Browser, clientId = CLAUDE.client_id, redirectUri = CALLBACK, scope = "openid offline_access notes"): Promise<URL> {
	const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER)));
	const query = new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: redirectUri,
		scope,
		state: "state-123",
		resource: RESOURCE,
		code_challenge: challenge,
		code_challenge_method: "S256",
	});
	const response = await browser.fetch(`/api/auth/oauth2/authorize?${query}`, { headers: { accept: "text/html", "sec-fetch-mode": "navigate" } });
	expect(response.status).toBe(302);
	return new URL(response.headers.get("location")!, ORIGIN);
}

export const signed = (page: URL) => ({ oauth_query: page.search.slice(1) });

export function redeem(code: string, clientId = CLAUDE.client_id, redirectUri = CALLBACK): Promise<Response> {
	return new Browser().form("/oauth2/token", {
		grant_type: "authorization_code",
		code,
		client_id: clientId,
		redirect_uri: redirectUri,
		code_verifier: VERIFIER,
		resource: RESOURCE,
	});
}

/** Answers requests for Claude's document without using the network, and refuses any other. */
export function mockClaude(): void {
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
		if (String(input) !== CLAUDE.client_id) throw new Error(`Unexpected request to ${String(input)}`);
		return Response.json(CLAUDE);
	});
}

export type Person = { browser: Browser; id: string; email: string };

/** A new person with an account and, like everyone, a personal company they are the admin of. */
export async function newPerson(email: string): Promise<Person> {
	const browser = new Browser();
	expect((await signUp(browser, email)).status).toBe(200);
	return { browser, id: await userId(email), email };
}

/** Connects the app for one of the person's companies and returns the access token. */
export async function connect({ browser, id }: Person, orgId = `personal-${id}`, scope?: string): Promise<string> {
	let page = await authorize(browser, CLAUDE.client_id, CALLBACK, scope);
	if (page.pathname === "/choose-company") {
		expect((await browser.post("/organization/set-active", { organizationId: orgId })).status).toBe(200);
		page = await urlOf(await browser.post("/oauth2/continue", { postLogin: true, ...signed(page) }));
	}
	if (page.pathname === "/consent") page = await urlOf(await browser.post("/oauth2/consent", { accept: true, ...signed(page) }));
	const response = await redeem(page.searchParams.get("code")!);
	const tokens = (await response.json()) as Tokens;
	expect(response.status, JSON.stringify(tokens)).toBe(200);
	expect(claimsOf(tokens.access_token)).toMatchObject({ sub: id, org_id: orgId });
	return tokens.access_token;
}

/** Signs up one person and connects the app: all a test needs when it isn't about sign-in. */
export async function connectedToken(email: string): Promise<string> {
	mockClaude();
	return connect(await newPerson(email));
}

/** Signs a changed copy of a real token with the server's own key, so only the change can be the reason it is refused. */
export async function resign(token: string, changes: Record<string, unknown>): Promise<string> {
	const auth = createAuth(env, createExecutionContext());
	const payload = { ...claimsOf(token), ...changes };
	return (await auth.api.signJWT({ body: { payload } })).token;
}
