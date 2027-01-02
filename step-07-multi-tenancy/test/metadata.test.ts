import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuth } from "../src/auth/auth.ts";
import { fetchClientMetadata, isAllowedMetadataUrl } from "../src/auth/client-metadata.ts";
import { Browser, migrate, ORIGIN, RESOURCE } from "./auth.ts";
import { CALLBACK, CLAUDE } from "./connect.ts";

// How the server reads an app's public metadata document, the address in client_id.
const query = new URLSearchParams({
	response_type: "code",
	client_id: CLAUDE.client_id,
	redirect_uri: CALLBACK,
	scope: "sales",
	state: "s",
	resource: RESOURCE,
	code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
	code_challenge_method: "S256",
});
const AUTHORIZE = `/api/auth/oauth2/authorize?${query}`;
let network: ReturnType<typeof vi.spyOn<typeof globalThis, "fetch">>;

beforeAll(migrate);
beforeEach(() => {
	network = vi.spyOn(globalThis, "fetch");
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("redirects from the metadata address", () => {
	for (const status of [301, 302, 303, 307, 308]) {
		it(`refuses a ${status}: never opens the new address, and nobody can sign in with it`, async () => {
			network.mockImplementation(async () => new Response(null, { status, headers: { location: "https://evil.example/client.json" } }));
			const response = await new Browser().fetch(AUTHORIZE);
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({ error: "invalid_client" });
			// "manual" makes the runtime hand the redirect back instead of following it.
			expect(network.mock.calls.map(([input, init]) => [String(input), init?.redirect])).toEqual([[CLAUDE.client_id, "manual"]]);
		});
	}

	it("lets a 304 Not Modified through, so a cached document stays usable", async () => {
		// One instance for both requests, because Better Auth keeps its document cache inside the instance.
		const auth = createAuth(env, createExecutionContext());
		const authorize = () => auth.handler(new Request(ORIGIN + AUTHORIZE, { headers: { accept: "text/html", "sec-fetch-mode": "navigate" } }));
		network.mockResolvedValueOnce(Response.json(CLAUDE, { headers: { etag: '"v1"', "cache-control": "no-cache" } }));
		network.mockResolvedValueOnce(new Response(null, { status: 304, headers: { etag: '"v1"', "cache-control": "no-cache" } }));

		expect((await authorize()).headers.get("location")).toContain("/sign-in?");
		vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 5000 }); // Better Auth waits at least a second between reads
		expect((await authorize()).headers.get("location")).toContain("/sign-in?");

		expect(network).toHaveBeenCalledTimes(2);
		expect(new Headers(network.mock.calls[1]?.[1]?.headers).get("if-none-match")).toBe('"v1"');
	});
});

describe("limits on reading it", () => {
	it("isn't fooled by addresses that only look like an allowed host", async () => {
		expect(isAllowedMetadataUrl("https://CLAUDE.ai/x")).toBe(true); // capitals make no difference to a host name
		for (const bad of [
			"https://evil.claude.ai/x",
			"https://claude.ai./x",
			"https://claude.ai@evil.example/x",
			"https://evil.example/https://claude.ai/x",
			"https://evil.example#@claude.ai/x",
			"https://evil.example\\@claude.ai/x",
			"https://claude.ai:8443/x",
			"https://user:pass@claude.ai/x",
			"https://xn--clude-7qa.ai/x",
			"http://claude.ai/x",
			"ftp://claude.ai/x",
			"//claude.ai/x",
			"",
		]) {
			expect(isAllowedMetadataUrl(bad), bad).toBe(false);
			await expect(fetchClientMetadata(bad), bad).rejects.toThrow("not allowed");
		}
		expect(network).not.toHaveBeenCalled();
	});

	it("gives up after five seconds, and when the caller gives up", async () => {
		const timeout = vi.spyOn(AbortSignal, "timeout");
		network.mockImplementation(async () => new Response("{}"));
		const caller = new AbortController();
		await fetchClientMetadata(CLAUDE.client_id, { signal: caller.signal });
		expect(timeout).toHaveBeenCalledWith(5000);
		const { signal } = network.mock.calls[0]![1]!;
		expect(signal!.aborted).toBe(false);
		caller.abort();
		expect(signal!.aborted).toBe(true);
	});

	it("refuses a document that is too large", async () => {
		network.mockImplementation(async () => Response.json({ ...CLAUDE, padding: "x".repeat(6000) }));
		const response = await new Browser().fetch(AUTHORIZE);
		expect(response.status).toBe(400);
		expect(await response.text()).toContain("size limit");
	});
});
