import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { envelopeOf, TenantEnvelope } from "../src/tenant/envelope.ts";
import type { TenantContext } from "../src/tenant/context.ts";
import { tenantKey, tenantObjectName } from "../src/tenant/names.ts";
import { addCompany, addMember, migrate } from "./auth.ts";
import { connect, mockClaude, newPerson, type Person } from "./connect.ts";
import { callTool, rpc } from "./mcp.ts";
import { demoSalesFor, useOwnDatabase } from "./sales.ts";

// Amna runs Ali Traders, and Danish works there. Both also have a personal company.
let amna: Person;
let danish: Person;
let amnaToken: string;
let danishToken: string;

const ORDER = { order_key: "0b5e55ed-0000-4000-8000-000000000001", customer: "Corner Cafe", items: [{ product: "Cola 24-pack", quantity: 1 }] };

beforeAll(async () => {
	await migrate();
	mockClaude();
	[amna, danish] = [await newPerson("amna@example.com"), await newPerson("danish@example.com")];
	await addCompany("ali-traders", "Ali Traders", amna.id, "admin");
	await addMember("ali-traders", danish.id, "admin");
	amnaToken = await connect(amna, "ali-traders");
	danishToken = await connect(danish, "ali-traders");
	await useOwnDatabase(demoSalesFor("ali-traders"));
});

afterEach(() => {
	vi.restoreAllMocks();
});

/** Every property name in a tool's input, also inside lists and objects. */
function inputNames(schema: unknown): string[] {
	if (typeof schema !== "object" || schema === null) return [];
	const { properties } = schema as { properties?: Record<string, unknown> };
	return [...Object.keys(properties ?? {}), ...Object.values(schema).flatMap(inputNames)];
}

describe("the company and the person come from the token only", () => {
	it("has no tool that takes a company, a user or a role as input", async () => {
		const { tools } = (await rpc<{ tools: { name: string; inputSchema: unknown }[] }>("tools/list", {}, undefined, amnaToken)).result!;
		expect(tools.length).toBeGreaterThan(5);
		const names = tools.flatMap((tool) => inputNames(tool.inputSchema).map((name) => `${tool.name}.${name}`));
		expect(names).toContain("create_order.product"); // the search does look inside lists
		// The two roles are what an admin gives to somebody else. The caller's own role is never an input.
		expect(names.filter((name) => /\.(.*(org|tenant|compan|user|member|role|tier).*)$/i.test(name))).toEqual(["invite_member.role", "change_member_role.role"]);
	});

	it("refuses to save an order for a company named in the input", async () => {
		for (const extra of [{ org_id: "blue-boxes" }, { orgId: "blue-boxes" }, { user_id: amna.id }]) {
			expect((await callTool("create_order", { ...ORDER, ...extra }, amnaToken)).isError, JSON.stringify(extra)).toBe(true);
		}
		expect((await callTool("list_orders", { limit: 1 }, amnaToken)).structuredContent).toMatchObject({ matching: 74 });
	});

	it("works out the caller once for each request, with one look at the membership", async () => {
		const prepare = env.DB.prepare.bind(env.DB);
		const asked: string[] = [];
		vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
			if (sql.includes("FROM member")) asked.push(sql);
			return prepare(sql);
		});
		await callTool("describe_schema", {}, amnaToken);
		expect(asked).toHaveLength(1);
		await callTool("describe_schema", {}, amnaToken);
		expect(asked).toHaveLength(2); // nothing is remembered from the request before
	});
});

describe("one log line for each tool call", () => {
	const lines = async (work: () => Promise<unknown>): Promise<Record<string, unknown>[]> => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		await work();
		return log.mock.calls.map(([line]) => line as Record<string, unknown>);
	};

	it("names the company, the person and the app, and holds no input, answer or token", async () => {
		const found = await lines(() => callTool("list_orders", { customer: "Corner Cafe" }, amnaToken));
		expect(found).toEqual([
			{
				event: "tool_call",
				requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
				orgId: "ali-traders",
				userId: amna.id,
				app: "https://claude.ai/oauth/mcp-oauth-client-metadata",
				tool: "list_orders",
				outcome: "ok",
				ms: expect.any(Number),
			},
		]);
		expect(JSON.stringify(found)).not.toMatch(/Corner Cafe|ORD-|example\.com/);
	});

	it("is also written for a call that the tool refuses", async () => {
		const found = await lines(() => callTool("list_orders", { from: "2026-02-01", to: "2026-01-01" }, amnaToken));
		expect(found).toMatchObject([{ orgId: "ali-traders", tool: "list_orders", outcome: "tool_error" }]);
	});

	it("is written by every tool, so a new one can't be left out", async () => {
		const { tools } = (await rpc<{ tools: { name: string }[] }>("tools/list", {}, undefined, amnaToken)).result!;
		const args: Record<string, Record<string, unknown>> = {
			answer_business_question: { question: "average_order_value" },
			get_sales_summary: { by: "month" },
			create_order: { ...ORDER, customer: "nobody at all" }, // refused by the tool, so nothing is saved
			update_company_settings: { currency: "USD" },
			invite_member: { email: amna.email }, // she is in the company already, so this is refused
			change_member_role: { email: "nobody@example.com", role: "member" },
			remove_member: { email: "nobody@example.com" },
		};
		const found = await lines(async () => {
			for (const { name } of tools) await callTool(name, args[name] ?? {}, amnaToken);
		});
		expect(found.map((line) => line.tool)).toEqual(tools.map(({ name }) => name));
	});
});

describe("losing access takes effect on the next call, with the same token", () => {
	it("stops a demoted admin at the admin tool, but not at the sales", async () => {
		expect((await callTool("list_company_members", {}, danishToken)).isError).toBeFalsy();
		await env.DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = 'ali-traders'").bind(danish.id).run();
		expect((await callTool("list_company_members", {}, danishToken)).content[0]?.text).toContain("403 Forbidden");
		expect((await callTool("list_orders", { limit: 1 }, danishToken)).isError).toBeFalsy();
	});

	it("stops a removed member everywhere, also when they still have a company of their own", async () => {
		await env.DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = 'ali-traders'").bind(danish.id).run();
		for (const tool of ["list_orders", "describe_schema", "list_company_members"]) {
			await expect(callTool(tool, {}, danishToken), tool).rejects.toThrow("HTTP 403");
		}
		await expect(callTool("create_order", ORDER, danishToken)).rejects.toThrow("HTTP 403");
		expect((await callTool("list_orders", { limit: 1 }, amnaToken)).structuredContent).toMatchObject({ matching: 74 });
	});
});

describe("names that start with the company", () => {
	const tenant: TenantContext = { orgId: "ali-traders", userId: "amna", role: "admin", tier: "shared", database: "HYPERDRIVE", requestId: "5b1f0c9e-1111-4222-8333-444455556666", app: "test" };
	const other: TenantContext = { ...tenant, orgId: "blue-boxes" };

	it("makes a key in storage that only one company can have", () => {
		expect(tenantKey(tenant, "settings")).toBe("org:ali-traders:settings");
		expect(tenantKey(tenant, "drafts", "42")).toBe("org:ali-traders:drafts:42");
		expect(tenantKey(tenant, "settings")).not.toBe(tenantKey(other, "settings"));
	});

	it("refuses a part that is missing, or that could look like two parts", () => {
		// Without this, ("a:b") and ("a", "b") would be the same key.
		for (const parts of [[], [""], ["a:b"], ["settings", ""], ["a b"], ["a\n"]]) {
			expect(() => tenantKey(tenant, ...parts), JSON.stringify(parts)).toThrow("part of a key");
		}
	});

	it("names a Durable Object after the company and the person", () => {
		expect(tenantObjectName(tenant)).toBe("org:ali-traders:user:amna");
		// The same person in two companies gets two objects.
		expect(tenantObjectName(other)).toBe("org:blue-boxes:user:amna");
	});

	it("puts only the company, the person and the request in a background message", () => {
		// No role: it can change before the work runs, so the handler must look it up again.
		expect(envelopeOf(tenant)).toEqual({ orgId: "ali-traders", userId: "amna", requestId: tenant.requestId });
		expect(TenantEnvelope.parse(envelopeOf(tenant))).toEqual(envelopeOf(tenant));
		for (const bad of [{}, { ...envelopeOf(tenant), orgId: "a:b" }, { ...envelopeOf(tenant), orgId: undefined }, { ...envelopeOf(tenant), role: "admin" }]) {
			expect(TenantEnvelope.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
		}
	});
});
