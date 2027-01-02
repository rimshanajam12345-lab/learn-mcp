import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";

export const ORIGIN = "https://sales.example.com";
export const RESOURCE = `${ORIGIN}/mcp`;
export const PASSWORD = "correct-horse-battery";

/** Creates the sign-in tables in this test file's own empty D1. */
export async function migrate(): Promise<void> {
	await applyD1Migrations(env.DB, (env as Env & { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS);
}

let browsers = 0;

/** One person's browser: it keeps cookies and has its own address, so rate limits don't mix between tests. */
export class Browser {
	#cookies = new Map<string, string>();
	readonly #ip = `198.18.${browsers >> 8}.${browsers++ & 255}`; // never shared: two on one address would share its limits

	async fetch(path: string, init: RequestInit = {}): Promise<Response> {
		const headers = new Headers(init.headers);
		headers.set("cf-connecting-ip", this.#ip);
		headers.set("cookie", [...this.#cookies].map(([k, v]) => `${k}=${v}`).join("; "));
		const response = await exports.default.fetch(new Request(new URL(path, ORIGIN), { redirect: "manual", ...init, headers }));
		for (const cookie of response.headers.getSetCookie()) {
			const [pair = ""] = cookie.split(";");
			const at = pair.indexOf("=");
			this.#cookies.set(pair.slice(0, at), pair.slice(at + 1));
		}
		return response;
	}

	post(path: string, body: unknown): Promise<Response> {
		return this.fetch(`/api/auth${path}`, {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json", origin: ORIGIN },
			body: JSON.stringify(body),
		});
	}

	form(path: string, fields: Record<string, string>): Promise<Response> {
		return this.fetch(`/api/auth${path}`, { method: "POST", body: new URLSearchParams(fields) });
	}
}

export const signUp = (browser: Browser, email: string, extra: Record<string, unknown> = {}): Promise<Response> =>
	browser.post("/sign-up/email", { name: "Sana", email, password: PASSWORD, ...extra });

export async function userId(email: string): Promise<string> {
	return (await env.DB.prepare(`SELECT id FROM "user" WHERE email = ?`).bind(email).first<string>("id"))!;
}

/** Adds a company on the shared tier, or on the enterprise tier when it gets a database of its own. */
export async function addCompany(id: string, name: string, memberId: string, role: string, ownDatabase?: string): Promise<void> {
	await env.DB.batch([
		env.DB.prepare("INSERT INTO tenants (org_id, tier, database_binding) VALUES (?, ?, ?)").bind(id, ownDatabase ? "enterprise" : "shared", ownDatabase ?? "HYPERDRIVE"),
		env.DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?1, ?2, ?1, ?3)").bind(id, name, new Date().toISOString()),
	]);
	await addMember(id, memberId, role);
}

export async function addMember(orgId: string, memberId: string, role: string): Promise<void> {
	await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)")
		.bind(crypto.randomUUID(), orgId, memberId, role, new Date().toISOString())
		.run();
}

/** Gives a company one more admin. D1 refuses to remove or demote the only one, also in a test. */
export async function addOtherAdmin(orgId: string): Promise<void> {
	const id = crypto.randomUUID();
	const now = new Date().toISOString();
	await env.DB.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?1, 'Other Admin', ?1 || '@other-admin.example', 0, ?2, ?2)`).bind(id, now).run();
	await addMember(orgId, id, "admin");
}
