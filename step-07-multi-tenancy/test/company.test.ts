import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { withDatabase } from "../src/db/client.ts";
import { addCompany, addMember, Browser, migrate, ORIGIN, PASSWORD, signUp } from "./auth.ts";
import { connect, mockClaude, newPerson, type Person } from "./connect.ts";
import { callTool, rpc, type ToolResult } from "./mcp.ts";
import { useDatabaseAs, useOwnDatabase } from "./sales.ts";

// Amna runs Ali Traders, where Danish is a member. Bilal runs Blue Boxes, on the shared tier too.
// Rida runs Big Retail, which has a database of its own.
let amna: Person, danish: Person, bilal: Person, rida: Person;
let asAmna: string, asDanish: string, asBilal: string, asRida: string;
let sharedUrl: string, dedicatedUrl: string;

beforeAll(async () => {
	await migrate();
	mockClaude();
	[amna, danish, bilal, rida] = (await Promise.all(["amna", "danish", "bilal", "rida"].map((n) => newPerson(`${n}@example.com`)))) as [Person, Person, Person, Person];
	await addCompany("ali-traders", "Ali Traders", amna.id, "admin");
	await addMember("ali-traders", danish.id, "member");
	await addCompany("blue-boxes", "Blue Boxes", bilal.id, "admin");
	await addCompany("big-retail", "Big Retail", rida.id, "admin", "HYPERDRIVE_RETAILER");
	asAmna = await connect(amna, "ali-traders");
	asDanish = await connect(danish, "ali-traders");
	asBilal = await connect(bilal, "blue-boxes");
	asRida = await connect(rida, "big-retail");
	sharedUrl = await useOwnDatabase(async () => {});
	dedicatedUrl = await useOwnDatabase(async () => {}, "HYPERDRIVE_RETAILER");
});

afterEach(() => {
	vi.restoreAllMocks();
	mockClaude();
});

const text = (result: ToolResult): string => result.content[0]!.text;
const settings = async (token: string) => (await callTool("get_company_settings", {}, token)).structuredContent;
const update = (args: Record<string, unknown>, token: string) => callTool("update_company_settings", args, token);
const rolesIn = async (orgId: string) =>
	Object.fromEntries((await env.DB.prepare(`SELECT u.email, m.role FROM member m JOIN "user" u ON u.id = m.userId WHERE m.organizationId = ?`).bind(orgId).all<{ email: string; role: string }>()).results.map((r) => [r.email, r.role]));
const settingsIn = async (url: string) => (await withDatabase(url, (db) => db.query("SELECT org_id, currency FROM company_settings ORDER BY 1"))).rows;

describe("company settings", () => {
	const START = { currency: "USD", fiscal_year_start: 1, sales_threshold: null };

	it("start with the same values for everyone, and a member may read them", async () => {
		for (const token of [asAmna, asDanish, asBilal, asRida]) expect(await settings(token)).toEqual(START);
	});

	it("change for the whole company at once, and for no other company", async () => {
		expect((await update({ currency: "PKR", fiscal_year_start: 7 }, asAmna)).structuredContent).toEqual({ currency: "PKR", fiscal_year_start: 7, sales_threshold: null });
		// Everyone had a copy in KV from the test before, so this also shows that Ali Traders' copy was deleted.
		for (const token of [asAmna, asDanish]) expect(await settings(token)).toEqual({ currency: "PKR", fiscal_year_start: 7, sales_threshold: null });
		for (const token of [asBilal, asRida]) expect(await settings(token)).toEqual(START);
	});

	it("keep what isn't mentioned, and can be emptied again", async () => {
		expect((await update({ sales_threshold: 2500.5 }, asAmna)).structuredContent).toEqual({ currency: "PKR", fiscal_year_start: 7, sales_threshold: 2500.5 });
		expect((await update({ sales_threshold: null }, asAmna)).structuredContent).toEqual({ currency: "PKR", fiscal_year_start: 7, sales_threshold: null });
	});

	it("say in the text that a currency converts nothing", async () => {
		expect(text(await callTool("get_company_settings", {}, asAmna))).toContain("PKR (sales are still saved and shown in US dollars, and nothing is converted)");
	});

	it("go to the company's own database, whichever that is", async () => {
		await update({ currency: "EUR" }, asRida);
		expect(await settingsIn(dedicatedUrl)).toEqual([{ org_id: "big-retail", currency: "EUR" }]);
		expect(await settingsIn(sharedUrl)).toEqual([{ org_id: "ali-traders", currency: "PKR" }]);
	});

	it("refuse a member with a 403, and change nothing", async () => {
		const refused = await update({ currency: "GBP" }, asDanish);
		expect(refused.isError).toBe(true);
		expect(text(refused)).toContain("403 Forbidden: only company admins can change the company's settings");
		expect(await settings(asDanish)).toMatchObject({ currency: "PKR" });
	});

	it("refuse values that make no sense, an empty change, and a company in the input", async () => {
		for (const bad of [{}, { currency: "usd" }, { currency: "ZZZ" }, { fiscal_year_start: 13 }, { fiscal_year_start: 1.5 }, { sales_threshold: 0 }, { sales_threshold: 1.001 }, { currency: "GBP", org_id: "blue-boxes" }]) {
			expect((await update(bad, asAmna)).isError, JSON.stringify(bad)).toBe(true);
		}
		expect(await settings(asAmna)).toMatchObject({ currency: "PKR" });
		expect(await settings(asBilal)).toEqual(START);
	});

	it("name the company in their own query, and don't lean on row-level security", async () => {
		useDatabaseAs("owner", sharedUrl); // this role skips the policies
		try {
			await env.SETTINGS.delete("org:blue-boxes:settings");
			expect(await settings(asBilal)).toEqual(START);
			await update({ currency: "GBP" }, asBilal);
			expect(await settingsIn(sharedUrl)).toEqual([{ org_id: "ali-traders", currency: "PKR" }, { org_id: "blue-boxes", currency: "GBP" }]);
		} finally {
			useDatabaseAs("connector", sharedUrl);
		}
	});
});

describe("the copy of the settings in KV", () => {
	it("is under the company's own key, for five minutes at most, and saves a trip to the database", async () => {
		await env.SETTINGS.delete("org:ali-traders:settings");
		const put = vi.spyOn(env.SETTINGS, "put");
		await settings(asAmna);
		expect(put.mock.calls.map(([key, , options]) => [key, options])).toEqual([["org:ali-traders:settings", { expirationTtl: 300 }]]);

		const { HYPERDRIVE } = env;
		(env as { HYPERDRIVE: unknown }).HYPERDRIVE = { connectionString: "postgresql://nobody@127.0.0.1:1/none" };
		try {
			expect(await settings(asDanish)).toMatchObject({ currency: "PKR" });
		} finally {
			(env as { HYPERDRIVE: unknown }).HYPERDRIVE = HYPERDRIVE;
		}
	});

	it("is ignored when it is broken, and when KV is down", async () => {
		await env.SETTINGS.put("org:ali-traders:settings", '{"currency":7}');
		expect(await settings(asAmna)).toMatchObject({ currency: "PKR" });
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		for (const method of ["get", "put", "delete"] as const) vi.spyOn(env.SETTINGS, method).mockRejectedValue(new Error("KV is down"));
		expect(await settings(asAmna)).toMatchObject({ currency: "PKR" });
		expect((await update({ fiscal_year_start: 4 }, asAmna)).structuredContent).toMatchObject({ fiscal_year_start: 4 }); // it was saved, so it isn't called a failure
		expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: "settings_cache_problem", orgId: "ali-traders" }));
	});
});

describe("list_my_companies", () => {
	it("shows only the caller's own companies, and which one is connected", async () => {
		expect((await callTool("list_my_companies", {}, asAmna)).structuredContent).toEqual({
			companies: [
				{ name: "Ali Traders", role: "admin", connected: true },
				{ name: "Sana's company", role: "admin", connected: false },
			],
		});
		expect((await callTool("list_my_companies", {}, asDanish)).structuredContent).toMatchObject({ companies: [{ name: "Ali Traders", role: "member" }, {}] });
	});

	it("says to connect again, because no tool can switch", async () => {
		expect(text(await callTool("list_my_companies", {}, asAmna))).toContain("connect it again and choose that company");
		const { tools } = (await rpc<{ tools: { name: string }[] }>("tools/list", {}, undefined, asAmna)).result!;
		expect(tools.map((t) => t.name).filter((name) => /switch|select|set_company/.test(name))).toEqual([]);
	});
});

const invite = (email: string, token: string, role?: string) => callTool("invite_member", { email, ...(role ? { role } : {}) }, token);
const idIn = (result: ToolResult): string => new URL(String(result.structuredContent!.link)).searchParams.get("invitation")!;
const accept = (browser: Browser, invitationId: string) => browser.post("/organization/accept-invitation", { invitationId });
/** What an operator at Stockroom does after checking that the address is really the person's. */
const confirm = (email: string) => env.DB.prepare(`UPDATE "user" SET emailVerified = 1 WHERE email = ?`).bind(email).run();

describe("inviting someone", () => {
	it("gives the admin a link, and the person joins on a signed-in page", async () => {
		const sara = await newPerson("sara@example.com");
		await confirm(sara.email);
		const invited = await invite("Sara@Example.com", asAmna);
		expect(invited.structuredContent).toMatchObject({ email: "sara@example.com", role: "member", link: expect.stringMatching(/^https:\/\/sales\.example\.com\/accept-invitation\?invitation=\w{20,}$/) });
		expect(await rolesIn("ali-traders")).not.toHaveProperty(sara.email); // nothing happens until she accepts

		const html = await (await sara.browser.fetch(`/accept-invitation?invitation=${idIn(invited)}`)).text();
		expect(html).toContain("Join Ali Traders?");
		expect(html).toContain(`data-invitation="${idIn(invited)}"`);
		expect((await accept(sara.browser, idIn(invited))).status).toBe(200);
		expect(await rolesIn("ali-traders")).toMatchObject({ [sara.email]: "member" });

		const token = await connect(sara, "ali-traders");
		expect(await settings(token)).toMatchObject({ currency: "PKR" });
		expect((await accept(sara.browser, idIn(invited))).status).toBe(400); // a link works once
	});

	it("sends someone who isn't signed in to the sign-in page, and keeps the invitation", async () => {
		const response = await new Browser().fetch("/accept-invitation?invitation=abc");
		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe("/sign-in?invitation=abc");
		const signIn = await (await new Browser().fetch("/sign-in?invitation=abc")).text();
		expect(signIn).toContain('href="/sign-up?invitation=abc"');
	});

	it("doesn't work for somebody else with the link, and tells them nothing", async () => {
		const id = idIn(await invite("somebody@example.com", asAmna));
		await confirm(bilal.email);
		const page = await bilal.browser.fetch(`/accept-invitation?invitation=${id}`);
		expect(page.status).toBe(404);
		expect(await page.text()).not.toMatch(/Ali Traders|somebody@/);
		expect((await accept(bilal.browser, id)).status).toBe(403);
		expect(await rolesIn("ali-traders")).not.toHaveProperty(bilal.email);
	});

	it("doesn't work for an address nobody has confirmed, which anyone could have signed up with", async () => {
		const id = idIn(await invite("unproven@example.com", asAmna));
		const browser = new Browser();
		// A person can't say so themselves while signing up.
		await signUp(browser, "unproven@example.com", { emailVerified: true });
		if ((await browser.fetch("/accept-invitation?invitation=x")).status === 302) await signUp(browser, "unproven@example.com");
		const page = await browser.fetch(`/accept-invitation?invitation=${id}`);
		expect(page.status).toBe(403);
		expect(await page.text()).not.toContain("Ali Traders");
		expect((await accept(browser, id)).status).toBe(403);
		expect(await rolesIn("ali-traders")).not.toHaveProperty("unproven@example.com");

		await confirm("unproven@example.com");
		expect((await accept(browser, id)).status).toBe(200);
	});

	it("stops working when it is too old or replaced, and when its sender is no longer an admin", async () => {
		const omar = await newPerson("omar@example.com");
		await confirm(omar.email);
		const tryIt = async (id: string) => {
			expect((await omar.browser.fetch(`/accept-invitation?invitation=${id}`)).status).toBe(404);
			expect((await accept(omar.browser, id)).status).toBeGreaterThanOrEqual(400);
			expect(await rolesIn("blue-boxes")).not.toHaveProperty(omar.email);
		};
		const asAdmin = idIn(await invite(omar.email, asBilal, "admin"));
		const newest = idIn(await invite(omar.email, asBilal));
		await tryIt(asAdmin); // replaced

		await env.DB.prepare("UPDATE invitation SET expiresAt = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), newest).run();
		await tryIt(newest); // too old

		const last = idIn(await invite(omar.email, asBilal));
		await addMember("blue-boxes", rida.id, "admin");
		await env.DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = 'blue-boxes'").bind(bilal.id).run();
		await tryIt(last); // the sender was demoted
		await env.DB.prepare("UPDATE member SET role = 'admin' WHERE userId = ? AND organizationId = 'blue-boxes'").bind(bilal.id).run();
	});

	it("refuses a member, and someone who is in the company already", async () => {
		const before = await env.DB.prepare("SELECT COUNT(*) AS n FROM invitation").first("n");
		expect(text(await invite("friend@example.com", asDanish))).toContain("403 Forbidden: only company admins can invite people");
		expect(text(await invite(danish.email, asAmna))).toContain("already in the company");
		expect((await callTool("invite_member", { email: "x@example.com", org_id: "blue-boxes" }, asAmna)).isError).toBe(true);
		expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM invitation").first("n")).toBe(before);
	});
});

const remove = (email: string, token: string) => callTool("remove_member", { email }, token);
const setRole = (email: string, role: string, token: string) => callTool("change_member_role", { email, role }, token);

describe("removing someone and changing roles", () => {
	it("refuses a member, and reaches nobody in another company", async () => {
		expect(text(await remove(amna.email, asDanish))).toContain("403 Forbidden: only company admins can remove people");
		expect(text(await setRole(danish.email, "admin", asDanish))).toContain("403 Forbidden: only company admins can change roles");
		expect(text(await remove(bilal.email, asAmna))).toContain("is not in the company");
		expect(text(await setRole(bilal.email, "member", asAmna))).toContain("is not in the company");
		expect(await rolesIn("blue-boxes")).toMatchObject({ [bilal.email]: "admin" });
		expect(await rolesIn("ali-traders")).toMatchObject({ [amna.email]: "admin", [danish.email]: "member" });
	});

	it("keeps the only admin, until another member is made an admin", async () => {
		for (const refused of [await remove(amna.email, asAmna), await setRole(amna.email, "member", asAmna)]) {
			expect(refused.isError).toBe(true);
			expect(text(refused)).toContain("only admin");
			expect(text(refused)).toContain("Make another member an admin first");
		}
		expect(await rolesIn("ali-traders")).toMatchObject({ [amna.email]: "admin" });

		expect((await setRole(danish.email, "admin", asAmna)).isError).toBeFalsy();
		expect((await callTool("list_company_members", {}, asDanish)).isError).toBeFalsy(); // from the next call, with the same token
		expect((await remove(amna.email, asAmna)).isError).toBeFalsy();
		expect(await rolesIn("ali-traders")).not.toHaveProperty(amna.email);
		await expect(callTool("list_my_companies", {}, asAmna)).rejects.toThrow("HTTP 403");
		await addMember("ali-traders", amna.id, "admin");
	});

	it("keeps one admin when two remove each other at the same moment", async () => {
		const results = await Promise.all([remove(danish.email, asAmna), remove(amna.email, asDanish)].map((p) => p.catch(() => null))); // the slower one may be refused at the door
		expect(results.filter((r) => r && !r.isError)).toHaveLength(1);
		expect(Object.values(await rolesIn("ali-traders"))).toContain("admin");
		for (const person of [amna, danish]) if (!(person.email in (await rolesIn("ali-traders")))) await addMember("ali-traders", person.id, "admin");
	});

	it("shuts a removed person out on their next call, and their open invitation with them", async () => {
		const open = crypto.randomUUID();
		await env.DB.prepare("INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId) VALUES (?, 'ali-traders', ?, 'admin', 'pending', ?, ?, ?)")
			.bind(open, danish.email, new Date(Date.now() + 86_400_000).toISOString(), new Date().toISOString(), amna.id)
			.run();
		await confirm(danish.email);
		expect((await callTool("get_company_settings", {}, asDanish)).isError).toBeFalsy();
		expect(text(await remove(danish.email, asAmna))).toContain("was removed");
		for (const tool of ["get_company_settings", "list_orders", "list_my_companies"]) await expect(callTool(tool, {}, asDanish), tool).rejects.toThrow("HTTP 403");
		expect((await accept(danish.browser, open)).status).toBe(400);
		await new Browser().post("/sign-in/email", { email: danish.email, password: PASSWORD });
		expect(await rolesIn("ali-traders")).not.toHaveProperty(danish.email);
	});

	it("still lets a whole company be closed", async () => {
		const closer = await newPerson("closer@example.com");
		await addCompany("closing", "Closing", closer.id, "admin");
		await env.DB.prepare("DELETE FROM organization WHERE id = 'closing'").run();
		expect(await rolesIn("closing")).toEqual({});
	});
});

it("opens only one of Better Auth's invitation routes: accepting", async () => {
	for (const route of ["invite-member", "cancel-invitation", "reject-invitation", "list-invitations", "get-invitation"]) {
		expect((await amna.browser.fetch(`/api/auth/organization/${route}`, { method: "POST", headers: { origin: ORIGIN } })).status, route).toBe(404);
	}
});
