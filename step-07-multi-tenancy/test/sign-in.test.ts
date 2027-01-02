import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { fetchClientMetadata, isAllowedMetadataUrl } from "../src/auth/client-metadata.ts";
import { addOtherAdmin, Browser, migrate, ORIGIN, PASSWORD, RESOURCE, signUp, userId } from "./auth.ts";

beforeAll(migrate);
afterEach(() => {
	vi.restoreAllMocks();
});

describe("discovery", () => {
	it("tells an app which server signs people in for /mcp", async () => {
		for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
			const response = await new Browser().fetch(path);
			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({
				resource: RESOURCE,
				authorization_servers: [`${ORIGIN}/api/auth`],
				scopes_supported: ["sales"],
			});
		}
	});

	it("describes the sign-in server: metadata documents, public apps, PKCE and the fallback", async () => {
		const response = await new Browser().fetch("/.well-known/oauth-authorization-server/api/auth");
		expect(response.status).toBe(200);
		const metadata = (await response.json()) as Record<string, unknown>;
		expect(metadata).toMatchObject({
			issuer: `${ORIGIN}/api/auth`,
			client_id_metadata_document_supported: true,
			code_challenge_methods_supported: ["S256"],
			registration_endpoint: `${ORIGIN}/api/auth/oauth2/register`,
		});
		expect(metadata.token_endpoint_auth_methods_supported).toContain("none");
	});
});

describe("companies", () => {
	const membershipsOf = async (id: string) =>
		(await env.DB.prepare("SELECT organizationId, role FROM member WHERE userId = ?").bind(id).all()).results;

	it("gives a new person exactly one company, as its admin", async () => {
		const email = "one@example.com";
		expect((await signUp(new Browser(), email)).status).toBe(200);
		expect((await new Browser().post("/sign-in/email", { email, password: PASSWORD })).status).toBe(200);
		const id = await userId(email);
		expect(await membershipsOf(id)).toEqual([{ organizationId: `personal-${id}`, role: "admin" }]);
	});

	it("still makes only one when two sign-ins happen at once", async () => {
		const email = "race@example.com";
		await signUp(new Browser(), email);
		const id = await userId(email);
		await env.DB.prepare("DELETE FROM organization WHERE id = ?").bind(`personal-${id}`).run();
		expect(await membershipsOf(id)).toEqual([]);

		await Promise.all([1, 2].map(() => new Browser().post("/sign-in/email", { email, password: PASSWORD })));
		expect(await membershipsOf(id)).toHaveLength(1);
	});

	it("does not let a removed person back into the company by signing in again", async () => {
		const email = "removed@example.com";
		await signUp(new Browser(), email);
		await signUp(new Browser(), "other-admin@example.com");
		const id = await userId(email);
		await addOtherAdmin(`personal-${id}`); // or D1 would refuse to remove the only admin
		await env.DB.batch([
			env.DB.prepare("UPDATE member SET organizationId = ? WHERE userId = ?").bind(`personal-${id}`, await userId("other-admin@example.com")),
			env.DB.prepare("DELETE FROM member WHERE userId = ?").bind(id),
		]);
		await new Browser().post("/sign-in/email", { email, password: PASSWORD });
		expect(await membershipsOf(id)).toEqual([]);
	});
});

describe("reading an app's metadata document", () => {
	const url = "https://claude.ai/oauth/mcp-oauth-client-metadata";

	it("allows only claude.ai and chatgpt.com over https", async () => {
		expect(isAllowedMetadataUrl(url)).toBe(true);
		const spy = vi.spyOn(globalThis, "fetch");
		for (const bad of ["http://claude.ai/x", "https://evil.example/x", "https://claude.ai.evil.example/x", "https://claude.ai:8443/x", "https://a@claude.ai/x"]) {
			expect(isAllowedMetadataUrl(bad)).toBe(false);
			await expect(fetchClientMetadata(bad)).rejects.toThrow("not allowed");
		}
		await expect(fetchClientMetadata(url, { method: "POST" })).rejects.toThrow("GET or HEAD");
		expect(spy).not.toHaveBeenCalled();
	});

	// The redirect and 304 tests are in metadata.test.ts.
});

describe("limits", () => {
	it("stops repeated wrong passwords from one address", async () => {
		const browser = new Browser();
		const statuses: number[] = [];
		for (let i = 0; i < 6; i++) statuses.push((await browser.post("/sign-in/email", { email: "no@example.com", password: "wrong-password" })).status);
		expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
	});

	it("keeps the unused routes closed", async () => {
		const browser = new Browser();
		await signUp(browser, "closed@example.com");
		expect((await browser.fetch("/api/auth/token")).status).toBe(404);
		expect((await browser.post("/organization/invite-member", { email: "x@example.com", role: "admin" })).status).toBe(404);
		expect((await browser.post("/organization/create", { name: "Extra", slug: "extra" })).status).toBe(404);
	});
});

describe("pages", () => {
	it("serves the sign-in page with strict headers and escapes the address", async () => {
		const response = await new Browser().fetch('/sign-in?x="><script>alert(1)</script>');
		const html = await response.text();
		expect(response.status).toBe(200);
		expect(html).toContain('data-action="sign-in"');
		expect(html).not.toContain("<script>alert");
		expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
		expect(response.headers.get("cache-control")).toBe("no-store");
	});

	it("sends someone who is not signed in to the sign-in page", async () => {
		const response = await new Browser().fetch("/consent?a=1");
		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe("/sign-in?a=1");
	});

	it("refuses a consent link that was not signed by this server", async () => {
		const browser = new Browser();
		await signUp(browser, "forged@example.com");
		expect((await browser.fetch("/consent?client_id=x&redirect_uri=https://evil.example&sig=bad")).status).toBe(400);
	});
});
