import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addOtherAdmin, migrate, ORIGIN, RESOURCE } from "./auth.ts";
import { connect, mockClaude, newPerson, type Person, resign } from "./connect.ts";
import { mcpBody, mcpHeaders } from "./mcp.ts";

const METADATA = `${ORIGIN}/.well-known/oauth-protected-resource/mcp`;

let sana: Person;
let token: string;
let withoutSales: string;

beforeAll(async () => {
	await migrate();
	mockClaude();
	sana = await newPerson("sana@example.com");
	token = await connect(sana);
	withoutSales = await connect(await newPerson("no-scope@example.com"), undefined, "openid offline_access");
});

afterEach(() => {
	vi.restoreAllMocks();
});

/** Calls describe_schema with exactly this Authorization header, or none. */
function call(authorization?: string, url = RESOURCE): Promise<Response> {
	const headers = { ...mcpHeaders("tools/call", "describe_schema"), ...(authorization ? { authorization } : {}) };
	return exports.default.fetch(new Request(url, { method: "POST", headers, body: mcpBody(1, "tools/call", { name: "describe_schema", arguments: {} }) }));
}

async function expectSignInChallenge(response: Response): Promise<void> {
	expect(response.status).toBe(401);
	const challenge = response.headers.get("www-authenticate") ?? "";
	expect(challenge).toMatch(/^Bearer /);
	expect(challenge).toContain(`resource_metadata="${METADATA}"`);
	expect(challenge).toContain('scope="sales"');
	expect(await response.text()).not.toContain("structuredContent");
}

/** The same token contents, signed with a key that isn't ours but claims to be. */
async function forge(real: string): Promise<string> {
	const [header, payload] = real.split(".") as [string, string];
	const { privateKey } = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
	const signature = await crypto.subtle.sign("Ed25519", privateKey, new TextEncoder().encode(`${header}.${payload}`));
	return `${header}.${payload}.${Buffer.from(signature).toString("base64url")}`;
}

describe("/mcp refuses callers without a valid token", () => {
	it("accepts the real token, and a re-signed copy of it", async () => {
		expect((await call(`Bearer ${token}`)).status).toBe(200);
		// Shows that the refusals below come from the one thing each test changes.
		expect((await call(`Bearer ${await resign(token, {})}`)).status).toBe(200);
	});

	it("answers 401 and says where to sign in when there is no token", async () => {
		await expectSignInChallenge(await call());
	});

	it("does not accept a token in the URL", async () => {
		await expectSignInChallenge(await call(undefined, `${RESOURCE}?access_token=${token}`));
	});

	it("answers 401 to a garbage token", async () => {
		await expectSignInChallenge(await call("Bearer not-a-token"));
	});

	it("answers 401 to an expired token", async () => {
		const now = Math.floor(Date.now() / 1000);
		await expectSignInChallenge(await call(`Bearer ${await resign(token, { iat: now - 7200, exp: now - 3600 })}`));
	});

	it("answers 401 to a token made for another server", async () => {
		await expectSignInChallenge(await call(`Bearer ${await resign(token, { aud: "https://other.example.com/mcp" })}`));
		await expectSignInChallenge(await call(`Bearer ${await resign(token, { aud: ORIGIN })}`));
	});

	it("answers 401 to a token signed by someone else", async () => {
		await expectSignInChallenge(await call(`Bearer ${await forge(token)}`));
	});

	it("answers 401 to a token from another issuer", async () => {
		await expectSignInChallenge(await call(`Bearer ${await resign(token, { iss: "https://evil.example" })}`));
	});

	it("answers 401 to a token that isn't signed, or is signed with our public key as a password", async () => {
		const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString("base64url");
		const [header, payload] = token.split(".") as [string, string];
		const { kid } = JSON.parse(Buffer.from(header, "base64url").toString()) as { kid: string };
		await expectSignInChallenge(await call(`Bearer ${encode({ typ: "at+jwt", alg: "none", kid })}.${payload}.`));

		// The public key is public, so a checker that let the token pick HS256 could be fooled with it.
		const { keys } = (await (await exports.default.fetch(`${ORIGIN}/api/auth/jwks`)).json()) as { keys: { kid: string; x: string }[] };
		const secret = Buffer.from(keys.find((key) => key.kid === kid)!.x, "base64url");
		const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
		const input = `${encode({ typ: "at+jwt", alg: "HS256", kid })}.${payload}`;
		const signature = Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(input))).toString("base64url");
		await expectSignInChallenge(await call(`Bearer ${input}.${signature}`));
	});

	it("answers 403 insufficient_scope to a token without the sales scope", async () => {
		const response = await call(`Bearer ${withoutSales}`);
		expect(response.status).toBe(403);
		const challenge = response.headers.get("www-authenticate") ?? "";
		expect(challenge).toContain('error="insufficient_scope"');
		expect(challenge).toContain('scope="sales"');
	});

	it("serves the sign-in details the 401 points to", async () => {
		const response = await exports.default.fetch(METADATA);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ resource: RESOURCE, authorization_servers: [`${ORIGIN}/api/auth`] });
	});

	it("lets a browser's preflight question through without a token", async () => {
		const response = await exports.default.fetch(
			new Request(RESOURCE, { method: "OPTIONS", headers: { origin: "http://localhost:6274", "access-control-request-method": "POST" } }),
		);
		expect(response.ok).toBe(true);
		expect(response.headers.get("access-control-allow-headers")).toContain("Authorization");
	});
});

describe("/mcp refuses a valid token when the caller can't be placed in a company", () => {
	const expectPlainRefusal = async (response: Response, status: number): Promise<void> => {
		expect(response.status).toBe(status);
		expect(response.headers.has("www-authenticate")).toBe(false); // signing in again would not help
	};

	it("refuses a token with no company, or with an id that could reach other keys", async () => {
		await expectPlainRefusal(await call(`Bearer ${await resign(token, { org_id: undefined })}`), 403);
		await expectPlainRefusal(await call(`Bearer ${await resign(token, { org_id: "a:user:b" })}`), 403);
	});

	it("refuses when the database fails, and doesn't show why", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const prepare = env.DB.prepare.bind(env.DB);
		// Only the membership question fails, so the token itself still checks out.
		vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
			if (sql.includes("FROM member")) throw new Error("internal D1 detail");
			return prepare(sql);
		});
		const response = await call(`Bearer ${token}`);
		await expectPlainRefusal(response, 503);
		expect(await response.text()).not.toContain("internal D1 detail");
	});

	it("refuses someone removed from the company on their next call, with the same token", async () => {
		await addOtherAdmin(`personal-${sana.id}`);
		await env.DB.prepare("DELETE FROM member WHERE userId = ?").bind(sana.id).run();
		await expectPlainRefusal(await call(`Bearer ${token}`), 403);
	});
});
