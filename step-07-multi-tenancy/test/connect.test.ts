import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { addOtherAdmin, addCompany, Browser, migrate, ORIGIN, RESOURCE, signUp, userId } from "./auth.ts";
import { authorize, CALLBACK, CLAUDE, claimsOf, mockClaude, redeem, signed, type Tokens, urlOf } from "./connect.ts";

const refresh = (token: string): Promise<Response> =>
	new Browser().form("/oauth2/token", { grant_type: "refresh_token", refresh_token: token, client_id: CLAUDE.client_id, resource: RESOURCE });

beforeAll(async () => {
	await migrate();
	mockClaude();
});

describe("connecting an app", () => {
	it("goes from Claude's metadata document to a token for /mcp and one company", async () => {
		const browser = new Browser();
		const signIn = await authorize(browser);
		expect(signIn.pathname).toBe("/sign-in");

		const consent = await urlOf(await signUp(browser, "sana@example.com", { name: "Sana <b>", ...signed(signIn) }));
		expect(consent.pathname).toBe("/consent"); // one company, so no company question

		const html = await (await browser.fetch(consent.href)).text();
		for (const text of ["claude.ai", "Sana &lt;b&gt;&#39;s company", "sana@example.com", "See your company&#39;s sales and add new orders"]) expect(html).toContain(text);
		expect(html).not.toContain("<b>");

		const done = await urlOf(await browser.post("/oauth2/consent", { accept: true, ...signed(consent) }));
		expect(done.origin + done.pathname).toBe(CALLBACK);
		expect(done.searchParams.get("state")).toBe("state-123");

		const response = await redeem(done.searchParams.get("code")!);
		const tokens = (await response.json()) as Tokens;
		expect(response.status, JSON.stringify(tokens)).toBe(200);
		const id = await userId("sana@example.com");
		const claims = claimsOf(tokens.access_token);
		expect([claims.aud].flat()).toContain(RESOURCE);
		expect(claims).toMatchObject({ iss: `${ORIGIN}/api/auth`, sub: id, org_id: `personal-${id}` });

		// A refresh works while the person belongs to the company, and stops when they don't.
		const again = await refresh(tokens.refresh_token!);
		expect(again.status).toBe(200);
		const next = (await again.json()) as Tokens;
		expect(claimsOf(next.access_token).org_id).toBe(`personal-${id}`);

		await addOtherAdmin(`personal-${id}`);
		await env.DB.prepare("DELETE FROM member WHERE userId = ?").bind(id).run();
		const refused = await refresh(next.refresh_token!);
		expect(refused.status).toBe(400);
		expect(await refused.json()).toMatchObject({ error: "invalid_grant" });
	});

	it("asks which company when there are two, and puts the chosen one in the token", async () => {
		const browser = new Browser();
		await signUp(browser, "two@example.com");
		await addCompany("ali-traders", "Ali Traders", await userId("two@example.com"), "member");
		await addCompany("not-yours", "Not Yours", await userId("two@example.com"), "member");
		await env.DB.prepare("DELETE FROM member WHERE organizationId = 'not-yours'").run();

		const choose = await authorize(browser);
		expect(choose.pathname).toBe("/choose-company");
		const html = await (await browser.fetch(choose.href)).text();
		expect(html).toContain("Ali Traders (member)");
		expect(html).not.toContain("Not Yours");

		// Someone else's company is refused, and going on without a choice asks again.
		expect((await browser.post("/organization/set-active", { organizationId: "not-yours" })).status).toBe(403);
		expect((await urlOf(await browser.post("/oauth2/continue", { postLogin: true, ...signed(choose) }))).pathname).toBe("/choose-company");

		expect((await browser.post("/organization/set-active", { organizationId: "ali-traders" })).status).toBe(200);
		const consent = await urlOf(await browser.post("/oauth2/continue", { postLogin: true, ...signed(choose) }));
		expect(consent.pathname).toBe("/consent");
		const done = await urlOf(await browser.post("/oauth2/consent", { accept: true, ...signed(consent) }));
		const tokens = (await (await redeem(done.searchParams.get("code")!)).json()) as Tokens;
		expect(claimsOf(tokens.access_token).org_id).toBe("ali-traders");
	});

	it("sends the person back without a code when they cancel", async () => {
		const browser = new Browser();
		await signUp(browser, "cancel@example.com");
		const consent = await authorize(browser);
		const done = await urlOf(await browser.post("/oauth2/consent", { accept: false, ...signed(consent) }));
		expect(done.searchParams.get("error")).toBe("access_denied");
		expect(done.searchParams.has("code")).toBe(false);
	});

	it("lets an app without a metadata document register itself, and works to the end", async () => {
		const redirectUri = "http://127.0.0.1/callback";
		const registered = await new Browser().post("/oauth2/register", {
			client_name: "Older app",
			redirect_uris: [redirectUri],
			token_endpoint_auth_method: "none",
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
		});
		expect(registered.status).toBe(201);
		const { client_id } = (await registered.json()) as { client_id: string };

		const browser = new Browser();
		await signUp(browser, "older@example.com");
		const consent = await authorize(browser, client_id, redirectUri);
		expect(await (await browser.fetch(consent.href)).text()).toContain("not verified");
		const done = await urlOf(await browser.post("/oauth2/consent", { accept: true, ...signed(consent) }));
		const response = await redeem(done.searchParams.get("code")!, client_id, redirectUri);
		expect(response.status).toBe(200);
		expect([claimsOf(((await response.json()) as Tokens).access_token).aud].flat()).toContain(RESOURCE);
	});

	it("refuses a metadata document from any other site", async () => {
		const query = new URLSearchParams({
			response_type: "code",
			client_id: "https://evil.example/client.json",
			redirect_uri: "https://evil.example/callback",
			resource: RESOURCE,
		});
		const response = await new Browser().fetch(`/api/auth/oauth2/authorize?${query}`);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "invalid_client" });
		// Refused before any request was made to that site.
		expect(vi.mocked(fetch).mock.calls.every(([input]) => String(input) === CLAUDE.client_id)).toBe(true);
	});
});
