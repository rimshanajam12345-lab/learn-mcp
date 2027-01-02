import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createAuth } from "../src/auth/auth.ts";
import { isOpenAuthPath, MAX_AUTH_BODY } from "../src/auth/routes.ts";
import { displayName } from "../src/pages/pages.ts";
import { addCompany, addMember, Browser, migrate, ORIGIN, PASSWORD, RESOURCE, signUp } from "./auth.ts";
import { authorize, CALLBACK, CLAUDE, claimsOf, connect, mockClaude, newPerson, type Person, redeem, signed, type Tokens, urlOf } from "./connect.ts";

let boss: Person;
let worker: Person;

beforeAll(async () => {
	await migrate();
	mockClaude();
	boss = await newPerson("boss@example.com");
	worker = await newPerson("worker@example.com");
	await addCompany("acme", "Acme", boss.id, "admin");
	await addMember("acme", worker.id, "member");
});

const register = (metadata: Record<string, unknown>): Promise<Response> =>
	new Browser().post("/oauth2/register", { client_name: "App", redirect_uris: ["https://app.example/cb"], token_endpoint_auth_method: "none", ...metadata });
const count = (table: string): Promise<number | null> => env.DB.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).first<number>("n");

describe("Better Auth's own routes", () => {
	it("doesn't let a member list colleagues around the admin-only tool", async () => {
		for (const route of ["list-members", "get-full-organization", "get-active-member-role", "get-organization"]) {
			const response = await worker.browser.fetch(`/api/auth/organization/${route}?organizationId=acme`);
			expect(response.status, route).toBe(404);
			expect(await response.text()).not.toContain("@example.com");
		}
	});

	it("doesn't let anyone change a company or its members over HTTP", async () => {
		const members = () => env.DB.prepare("SELECT * FROM member ORDER BY id").all().then((r) => r.results);
		const before = await members();
		const memberId = await env.DB.prepare("SELECT id FROM member WHERE userId = ? AND organizationId = 'acme'").bind(worker.id).first<string>("id");
		for (const { browser } of [boss, worker]) {
			const tries: [string, object][] = [
				["update-member-role", { memberId, role: "admin", organizationId: "acme" }],
				["remove-member", { memberIdOrEmail: worker.email, organizationId: "acme" }],
				["add-member", { userId: boss.id, role: "admin", organizationId: "acme" }],
				["leave", { organizationId: "acme" }],
				["update", { organizationId: "acme", data: { name: "Renamed" } }],
				["delete", { organizationId: "acme" }],
			];
			for (const [route, body] of tries) expect((await browser.post(`/organization/${route}`, body)).status, route).toBe(404);
		}
		expect(await members()).toEqual(before);
		expect(await env.DB.prepare("SELECT name FROM organization WHERE id = 'acme'").first("name")).toBe("Acme");
	});

	it("answers no route except the ones we listed, however it is spelled", async () => {
		const endpoints = Object.values(createAuth(env, createExecutionContext()).api) as { path?: string }[];
		const closed = [...new Set(endpoints.flatMap(({ path }) => (path ? [`/api/auth${path}`] : [])))].filter((path) => !isOpenAuthPath(path));
		expect(closed.length).toBeGreaterThan(40);
		for (const path of closed) {
			for (const method of ["GET", "POST"]) expect((await boss.browser.fetch(path, { method })).status, `${method} ${path}`).toBe(404);
		}
		for (const path of ["/organization/list-members/", "//organization/list-members", "/organization//list-members", "/Organization/list-members", "/%6frganization/list-members", "/jwks/../organization/list-members"]) {
			expect((await boss.browser.fetch(`/api/auth${path}?organizationId=acme`)).status, path).toBe(404);
		}
	});

	it("still answers every address in the sign-in details we publish", async () => {
		const metadata = (await (await new Browser().fetch("/api/auth/.well-known/openid-configuration")).json()) as Record<string, unknown>;
		const published = Object.entries(metadata).filter(([key]) => /(_endpoint|_uri)$/.test(key));
		expect(published.length).toBeGreaterThan(5);
		for (const [key, value] of published) expect(isOpenAuthPath(new URL(String(value)).pathname), key).toBe(true);
	});
});

describe("strangers can't use up our storage or make us call other servers", () => {
	it("refuses a sign-up or app registration that is too large, and saves nothing", async () => {
		const [users, apps] = [await count("user"), await count("oauthClient")];
		const big = "x".repeat(MAX_AUTH_BODY);
		expect((await signUp(new Browser(), "big@example.com", { name: big })).status).toBe(413);
		expect((await register({ software_statement: big })).status).toBe(413);

		// Sent in pieces, so there is no Content-Length to go by.
		const body = new Blob([JSON.stringify({ name: big, email: "big@example.com", password: PASSWORD })]).stream();
		const streamed = await new Browser().fetch("/api/auth/sign-up/email", { method: "POST", body, headers: { "content-type": "application/json", origin: ORIGIN } });
		expect(streamed.status).toBe(413);
		expect([await count("user"), await count("oauthClient")]).toEqual([users, apps]);
	});

	it("refuses an app that asks to be called when someone signs out", async () => {
		const response = await register({ backchannel_logout_uri: "https://evil.example/hook" });
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "invalid_client_metadata" });
		expect((await register({})).status).toBe(201); // the same app without it is fine
	});

	it("counts sign-ups and registrations per real address, whatever other headers say", async () => {
		const tries = async (path: string, body: object, times: number): Promise<number[]> => {
			const browser = new Browser();
			const statuses: number[] = [];
			for (let i = 0; i < times; i++) {
				const headers = { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `198.51.100.${i}`, "x-real-ip": `198.51.100.${i}`, forwarded: `for=198.51.100.${i}` };
				statuses.push((await browser.fetch(`/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) })).status);
			}
			return statuses;
		};
		expect((await tries("/sign-up/email", {}, 4)).map((s) => s === 429)).toEqual([false, false, false, true]);
		expect((await tries("/oauth2/register", {}, 6)).map((s) => s === 429)).toEqual([false, false, false, false, false, true]);
		expect((await tries("/sign-in/email", {}, 6)).map((s) => s === 429)).toEqual([false, false, false, false, false, true]);
	});
});

describe("where an approval can be sent", () => {
	const authorizeUrl = (changes: Record<string, string | undefined>): string => {
		const all = {
			response_type: "code",
			client_id: CLAUDE.client_id,
			redirect_uri: CALLBACK,
			scope: "sales",
			state: "s",
			resource: RESOURCE,
			code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
			code_challenge_method: "S256",
			...changes,
		};
		return `/api/auth/oauth2/authorize?${new URLSearchParams(Object.entries(all).filter((e): e is [string, string] => e[1] !== undefined))}`;
	};
	const land = async (changes: Record<string, string | undefined>): Promise<URL> => {
		const response = await new Browser().fetch(authorizeUrl(changes), { headers: { accept: "text/html", "sec-fetch-mode": "navigate" } });
		return new URL(response.headers.get("location")!, ORIGIN);
	};

	it("accepts only the exact address the app registered", async () => {
		expect((await land({})).pathname).toBe("/sign-in");
		for (const redirect_uri of [`${CALLBACK}/`, `${CALLBACK}?x=1`, `${CALLBACK}/../evil`, "https://claude.ai:8443/api/mcp/auth_callback", "https://claude.ai.evil.example/api/mcp/auth_callback", "https://evil.example/", undefined]) {
			const page = await land({ redirect_uri });
			expect(page.origin + page.pathname, redirect_uri).toBe(`${ORIGIN}/api/auth/error`); // our own page, never the address asked for
		}
	});

	it("lets only the port change, and only for an app on the person's own computer", async () => {
		const idOf = async (redirect: string) => ((await (await register({ redirect_uris: [redirect] })).json()) as { client_id: string }).client_id;
		const local = await idOf("http://127.0.0.1:3000/cb");
		expect((await land({ client_id: local, redirect_uri: "http://127.0.0.1:51234/cb" })).pathname).toBe("/sign-in");
		for (const redirect_uri of ["http://127.0.0.1:3000/other", "http://localhost:3000/cb", "http://127.0.0.1.evil.example:3000/cb", "https://127.0.0.1:3000/cb"]) {
			expect((await land({ client_id: local, redirect_uri })).pathname, redirect_uri).toBe("/api/auth/error");
		}
		const web = await idOf("https://app.example/cb");
		expect((await land({ client_id: web, redirect_uri: "https://app.example:8443/cb" })).pathname).toBe("/api/auth/error");
		expect((await register({ redirect_uris: ["http://app.example/cb"] })).status).toBe(400);
	});

	it("requires PKCE with S256", async () => {
		const missing = await land({ code_challenge: undefined, code_challenge_method: undefined });
		const plain = await land({ code_challenge_method: "plain" });
		for (const page of [missing, plain]) {
			expect(page.searchParams.get("error")).toBe("invalid_request");
			expect(page.searchParams.has("code")).toBe(false);
		}
	});

	it("tells the app which server answered, and uses a code only once", async () => {
		const person = await newPerson("once@example.com");
		const consent = await authorize(person.browser);
		const done = await urlOf(await person.browser.post("/oauth2/consent", { accept: true, ...signed(consent) }));
		expect(done.searchParams.get("iss")).toBe(`${ORIGIN}/api/auth`);
		const code = done.searchParams.get("code")!;
		expect((await redeem(code)).status).toBe(200);
		expect((await redeem(code)).status).toBe(400);
	});

	it("refuses an approval whose signed request was changed", async () => {
		const consent = await authorize(boss.browser);
		const changed = new URLSearchParams(consent.search);
		changed.set("redirect_uri", "https://evil.example/");
		expect((await boss.browser.post("/oauth2/consent", { accept: true, oauth_query: changed.toString() })).status).toBe(400);
		expect((await boss.browser.fetch(`/consent?${changed}`)).status).toBe(400);
	});

	it("won't sign someone in and send them to another site", async () => {
		const response = await new Browser().post("/sign-in/email", { email: boss.email, password: PASSWORD, callbackURL: "https://evil.example/" });
		expect(response.status).toBe(403);
	});
});

describe("other websites", () => {
	it("can't act for a signed-in person", async () => {
		const consent = await authorize(boss.browser);
		const tries: [string, object][] = [
			["/oauth2/consent", { accept: true, ...signed(consent) }],
			["/oauth2/continue", { postLogin: true, ...signed(consent) }],
			["/organization/set-active", { organizationId: "acme" }],
			["/sign-out", {}],
			["/sign-in/email", { email: boss.email, password: PASSWORD }],
			["/sign-up/email", { name: "x", email: "csrf@example.com", password: PASSWORD }],
		];
		for (const [path, body] of tries) {
			for (const origin of ["https://evil.example", "null", `${ORIGIN}.evil.example`]) {
				// Signing in or up needs no session, and a new address keeps the rate limit out of this test.
				const browser = path.startsWith("/sign-in") || path.startsWith("/sign-up") ? new Browser() : boss.browser;
				const response = await browser.fetch(`/api/auth${path}`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });
				expect(response.status, `${path} from ${origin}`).toBe(403);
				expect(response.headers.has("access-control-allow-origin")).toBe(false);
			}
		}
	});

	it("can't read the session cookie", async () => {
		const response = await new Browser().post("/sign-in/email", { email: boss.email, password: PASSWORD });
		const [cookie = ""] = response.headers.getSetCookie();
		expect(cookie).toMatch(/^__Secure-/);
		for (const flag of ["HttpOnly", "Secure", "SameSite=Lax"]) expect(cookie).toContain(flag);
	});
});

describe("the consent page", () => {
	it("cleans an app's name, so it can't hide the warning beside it", async () => {
		expect(displayName("Claude\u202e\u200b")).toBe("Claude");
		expect(displayName("\u202e ")).toBe("An app with no name");
		expect(displayName(undefined)).toBe("An app with no name");
		expect(displayName("x".repeat(500))).toBe(`${"x".repeat(60)}…`);

		const registered = await register({ client_name: "Claude \u202e<i>", redirect_uris: ["https://evil.example/cb"] });
		const { client_id } = (await registered.json()) as { client_id: string };
		const consent = await authorize(worker.browser, client_id, "https://evil.example/cb").then(async (page) => {
			if (page.pathname !== "/choose-company") return page;
			await worker.browser.post("/organization/set-active", { organizationId: "acme" });
			return urlOf(await worker.browser.post("/oauth2/continue", { postLogin: true, ...signed(page) }));
		});
		const html = await (await worker.browser.fetch(consent.href)).text();
		expect(html).toContain("Claude &lt;i&gt; (this name is not verified)");
		expect(html).not.toContain("\u202e");
		expect(html).toContain("evil.example"); // where the person would be sent
	});
});

describe("refresh tokens", () => {
	const refresh = async (refresh_token: string): Promise<{ status: number; body: Tokens }> => {
		const response = await new Browser().form("/oauth2/token", { grant_type: "refresh_token", refresh_token, client_id: CLAUDE.client_id, resource: RESOURCE });
		return { status: response.status, body: (await response.json()) as Tokens };
	};

	it("work once, with 30 seconds to repeat a lost answer, and a later reuse ends them all", async () => {
		const person = await newPerson("refresh@example.com");
		const consent = await authorize(person.browser);
		const done = await urlOf(await person.browser.post("/oauth2/consent", { accept: true, ...signed(consent) }));
		const first = (await (await redeem(done.searchParams.get("code")!)).json()) as Tokens;

		const second = await refresh(first.refresh_token!);
		expect(second.status).toBe(200);
		expect(second.body.refresh_token).not.toBe(first.refresh_token);
		// The repeat gets the same answer again, not one more working token.
		expect((await refresh(first.refresh_token!)).body.refresh_token).toBe(second.body.refresh_token);

		vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31_000 });
		try {
			expect((await refresh(first.refresh_token!)).status).toBe(400); // a stolen copy, used later
			expect((await refresh(second.body.refresh_token!)).status).toBe(400); // so the real one stops too
		} finally {
			vi.useRealTimers();
		}
	});

	it("are stored only as a hash", async () => {
		const person = await newPerson("hash@example.com");
		expect(claimsOf(await connect(person)).sub).toBe(person.id);
		const { results } = await env.DB.prepare("SELECT token FROM oauthRefreshToken WHERE userId = ?").bind(person.id).all<{ token: string }>();
		expect(results).toHaveLength(1);
		expect(results[0]!.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
	});
});

describe("passwords", () => {
	it("gives the same answer for a wrong password and an unknown address", async () => {
		const answer = async (email: string) => {
			const response = await new Browser().post("/sign-in/email", { email, password: "wrong-password" });
			return [response.status, await response.text()];
		};
		expect(await answer("nobody@example.com")).toEqual(await answer(boss.email));
	});

	it("checks the length on the server", async () => {
		for (const password of ["1234567", "x".repeat(129)]) expect((await signUp(new Browser(), "length@example.com", { password })).status).toBe(400);
	});
});
