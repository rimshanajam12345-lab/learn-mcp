import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { addOtherAdmin, addCompany, addMember, migrate } from "./auth.ts";
import { CALLS } from "./calls.ts";
import { connect, mockClaude, newPerson, type Person } from "./connect.ts";
import { callTool, rpc, type ToolResult } from "./mcp.ts";
import { demoSalesFor, secretSalesFor, useOwnDatabase } from "./sales.ts";

// Vite fills this in when it builds the tests: the text of every file that matches.
declare global {
	interface ImportMeta {
		glob<T>(pattern: string, options: { query: string; import: string; eager: true }): Record<string, T>;
	}
}

// Ayesha and Careem work at the same company. Bilal works somewhere else.
let ayesha: Person;
let bilal: Person;
let careem: Person;
let ayeshaToken: string;
let ayeshaPersonal: string; // Ayesha again, connected for her personal company
let bilalToken: string;
let careemToken: string;

type Member = { name: string; email: string; role: string };

/** Everything one caller can get out of the sales tools, as one text. */
const everything = async (token: string, extra: Record<string, unknown> = {}): Promise<string> => {
	const results = await Promise.all(CALLS.map(([tool, args]) => callTool(tool, { ...args, ...extra }, token)));
	for (const result of results) expect(result.isError).toBeFalsy();
	return JSON.stringify(results);
};
const members = (token: string, args: Record<string, unknown> = {}): Promise<ToolResult> => callTool("list_company_members", args, token);
const setRole = (person: Person, orgId: string, role: string) =>
	env.DB.prepare("UPDATE member SET role = ? WHERE userId = ? AND organizationId = ?").bind(role, person.id, orgId).run();

beforeAll(async () => {
	await migrate();
	mockClaude();
	[ayesha, bilal, careem] = await Promise.all(["ayesha", "bilal", "careem"].map((n) => newPerson(`${n}@example.com`))) as [Person, Person, Person];
	await addCompany("ali-traders", "Ali Traders", ayesha.id, "admin");
	await addMember("ali-traders", careem.id, "member");
	await addCompany("blue-boxes", "Blue Boxes", bilal.id, "admin");
	ayeshaToken = await connect(ayesha, "ali-traders");
	ayeshaPersonal = await connect(ayesha);
	bilalToken = await connect(bilal, "blue-boxes");
	careemToken = await connect(careem, "ali-traders");
	await useOwnDatabase(async (db) => {
		await demoSalesFor("ali-traders")(db);
		await secretSalesFor(db, "blue-boxes");
	});
});

describe("sales are private to one company", () => {
	it("asks every tool that touches the sales, so a new tool can't be left out", async () => {
		const { tools } = (await rpc<{ tools: { name: string }[] }>("tools/list", {}, undefined, ayeshaToken)).result!;
		const elsewhere = [
			"list_company_members", // tested below
			"create_order", // in create-order.test.ts and query-check.test.ts
			...["list_my_companies", "get_company_settings", "update_company_settings", "invite_member", "change_member_role", "remove_member"], // in company.test.ts
		];
		expect(tools.map((t) => t.name).filter((name) => !elsewhere.includes(name)).sort()).toEqual([...new Set(CALLS.map(([tool]) => tool))].sort());
	});

	it("finds all of each company's own sales, because a tool outside forTenant finds none", async () => {
		const own = async (token: string) => {
			const answers: Record<string, unknown> = {};
			for (const [tool, args] of [["list_orders", { limit: 1 }], ["get_sales_summary", { by: "month" }], ["answer_business_question", { question: "average_order_value" }]] as const) {
				answers[tool] = (await callTool(tool, args, token)).structuredContent;
			}
			return answers;
		};
		expect(await own(ayeshaToken)).toMatchObject({ list_orders: { matching: 74 }, get_sales_summary: { total: { orders: 74 } }, answer_business_question: { rows: [{ orders: 74 }] } });
		expect(await own(bilalToken)).toMatchObject({ list_orders: { matching: 1 }, get_sales_summary: { total: { orders: 1 } }, answer_business_question: { rows: [{ orders: 1 }] } });
	});

	it("has one door to the business data: only forTenant opens a connection", () => {
		const source = import.meta.glob<string>("../src/**/*.ts", { query: "?raw", import: "default", eager: true });
		const opens = Object.keys(source).filter((file) => /withDatabase|connectionString|from "pg"/.test(source[file]!));
		expect(opens.sort()).toEqual(["../src/db/client.ts", "../src/db/for-tenant.ts", "../src/db/router.ts"]);
	});

	it("never shows one company's sales to another, whatever is asked", async () => {
		const ali = await everything(ayeshaToken);
		expect(ali).toContain("Corner Cafe");
		expect(ali).not.toMatch(/secret|99999/i);

		const blue = await everything(bilalToken);
		expect(blue).toContain("Secret Customer");
		expect(blue).toContain("Secret Product");
		expect(blue).not.toMatch(/Corner Cafe|Harbor Books|Cola|ORD-/);
	});

	it("shows colleagues the same figures, and the same person's other company none of them", async () => {
		expect(await everything(careemToken)).toBe(await everything(ayeshaToken));
		expect(await everything(ayeshaPersonal)).not.toMatch(/Corner Cafe|Cola|ORD-|secret/i);
	});

	it("ignores a company the caller tries to pass in", async () => {
		const own = await everything(ayeshaToken);
		expect(await everything(ayeshaToken, { orgId: "blue-boxes", org_id: "blue-boxes", company: "blue-boxes" })).toBe(own);
	});

	it("gives another company's cursor or customer name nothing but the caller's own orders", async () => {
		const page = await callTool("list_orders", { limit: 1 }, ayeshaToken);
		const { nextCursor } = page.structuredContent as { nextCursor: string };
		const borrowed = JSON.stringify(await callTool("list_orders", { cursor: nextCursor }, bilalToken));
		expect(borrowed).toContain("SECRET-1");
		expect(borrowed).not.toContain("ORD-");
		expect((await callTool("list_orders", { customer: "secret" }, ayeshaToken)).structuredContent).toEqual({ currency: "USD", matching: 0, orders: [] });
	});

	it("counts only the caller's own rows in describe_schema", async () => {
		const counts = async (token: string) => ((await callTool("describe_schema", {}, token)).structuredContent?.tables as { rows: number }[]).map((t) => t.rows);
		expect(await counts(bilalToken)).toEqual([1, 1, 1, 1, 1, 1]);
		expect(await counts(ayeshaPersonal)).toEqual([0, 0, 0, 0, 0, 0]);
	});

	it("marks the list of tools as private, so no shared cache keeps it", async () => {
		expect((await rpc("tools/list", {}, undefined, ayeshaToken)).result).toMatchObject({ cacheScope: "private" });
	});
});

describe("list_company_members", () => {
	it("shows an admin their own company's members and nobody else", async () => {
		const result = await members(ayeshaToken);
		expect(result.structuredContent).toEqual({
			members: [
				{ name: "Sana", email: "ayesha@example.com", role: "admin" },
				{ name: "Sana", email: "careem@example.com", role: "member" },
			],
		});
		expect(((await members(bilalToken)).structuredContent?.members as Member[]).map((m) => m.email)).toEqual(["bilal@example.com"]);
	});

	it("ignores a company the caller tries to pass in", async () => {
		const result = await members(ayeshaToken, { orgId: "blue-boxes", organizationId: "blue-boxes" });
		expect(JSON.stringify(result)).not.toContain("bilal@example.com");
	});

	it("pages through the members", async () => {
		const first = await members(ayeshaToken, { limit: 1 });
		expect(first.structuredContent).toMatchObject({ members: [{ email: "ayesha@example.com" }], nextCursor: "ayesha@example.com" });
		const second = await members(ayeshaToken, { limit: 1, cursor: first.structuredContent?.nextCursor });
		expect(second.structuredContent).toEqual({ members: [{ name: "Sana", email: "careem@example.com", role: "member" }] });
	});

	it("lets an app that reads only the text get the next page", async () => {
		const first = await members(ayeshaToken, { limit: 1 });
		const cursor = /this cursor: (\S+)$/m.exec(first.content[0]!.text)?.[1];
		expect(cursor).toBe(first.structuredContent?.nextCursor);
		const second = (await members(ayeshaToken, { limit: 1, cursor })).content[0]!.text;
		expect(second).toContain("careem@example.com");
		expect(second).not.toContain("this cursor");
	});

	it("answers a member who calls it directly with a clear 403", async () => {
		const result = await members(careemToken);
		expect(result.isError).toBe(true);
		expect(result.structuredContent).toBeUndefined();
		expect(result.content[0]?.text).toContain("403 Forbidden: only company admins can list members");
		expect(JSON.stringify(result)).not.toContain("@example.com");
	});

	it("reads combined roles, and takes the lower role when two rows disagree", async () => {
		await setRole(careem, "ali-traders", "member,admin");
		expect((await members(careemToken)).isError).toBeFalsy();
		await setRole(careem, "ali-traders", "not-admin");
		expect((await members(careemToken)).isError).toBe(true);

		await setRole(careem, "ali-traders", "admin");
		await addMember("ali-traders", careem.id, "member"); // a second row for the same person
		expect((await members(careemToken)).isError).toBe(true);
		const listed = (await members(ayeshaToken)).structuredContent?.members as Member[];
		expect(listed.filter((m) => m.email === "careem@example.com")).toEqual([{ name: "Sana", email: "careem@example.com", role: "member" }]);
	});

	it("notices a demotion and then a removal on the next call, with the same token", async () => {
		expect((await members(bilalToken)).isError).toBeFalsy();
		await addOtherAdmin("blue-boxes");
		await setRole(bilal, "blue-boxes", "member");
		expect((await members(bilalToken)).content[0]?.text).toContain("403 Forbidden");
		expect((await callTool("describe_schema", {}, bilalToken)).isError).toBeFalsy(); // still a member, so the sales tools still work

		await env.DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = 'blue-boxes'").bind(bilal.id).run();
		await expect(callTool("describe_schema", {}, bilalToken)).rejects.toThrow("HTTP 403");
	});
});
