import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { addCompany, addMember, migrate } from "./auth.ts";
import { connect, mockClaude, newPerson, type Person } from "./connect.ts";
import { callTool, rpc, type ToolResult } from "./mcp.ts";

// Ayesha and Careem work at the same company. Bilal works somewhere else.
let ayesha: Person;
let bilal: Person;
let careem: Person;
let ayeshaToken: string;
let ayeshaPersonal: string; // Ayesha again, connected for her personal company
let bilalToken: string;
let careemToken: string;

type Listed = { notes: { id: string; title: string }[]; nextCursor?: string };
type Resources = { resources: { uri: string }[] };
type Member = { name: string; email: string; role: string };

const create = async (token: string, title: string): Promise<string> =>
	String((await callTool("create_note", { title, body: `Body of ${title}` }, token)).structuredContent?.id);
const list = async (token: string, args: Record<string, unknown> = {}): Promise<Listed> =>
	(await callTool("list_notes", args, token)).structuredContent as Listed;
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
});

describe("notes are private to one user in one company", () => {
	it("stores each note under its company and user", async () => {
		const id = await create(ayeshaToken, "Key test");
		expect(await env.NOTES.get(`org:ali-traders:user:${ayesha.id}:note:${id}`)).toContain("Key test");
	});

	it("hides a note from another company, a colleague, and the same person's other company", async () => {
		const id = await create(ayeshaToken, "Secret price list");
		const uri = `note://${id}`;
		const missing = "00000000-0000-4000-8000-000000000000";

		for (const token of [bilalToken, careemToken, ayeshaPersonal]) {
			for (const tool of ["get_note", "delete_note"]) {
				const refused = await callTool(tool, { id }, token);
				expect(refused.isError).toBe(true);
				// Exactly the answer for a note that never existed, so it doesn't reveal that this one does.
				const never = await callTool(tool, { id: missing }, token);
				expect(JSON.stringify(refused).replaceAll(id, missing)).toBe(JSON.stringify(never));
			}

			expect((await list(token)).notes.some((note) => note.id === id)).toBe(false);
			const resources = await rpc<Resources>("resources/list", {}, undefined, token);
			expect(resources.result?.resources.some((r) => r.uri === uri)).toBe(false);

			const read = await rpc("resources/read", { uri }, uri, token);
			const never = await rpc("resources/read", { uri: `note://${missing}` }, `note://${missing}`, token);
			expect(read.result).toBeUndefined();
			expect(read.error?.code).toBe(-32602);
			expect(JSON.stringify(read.error).replaceAll(id, missing)).toBe(JSON.stringify(never.error));
		}

		// After all those tries the owner still has the note.
		expect((await callTool("get_note", { id }, ayeshaToken)).structuredContent).toMatchObject({ id, title: "Secret price list" });
	});

	it("gives nothing away when someone uses another person's list cursor", async () => {
		for (const n of [1, 2, 3]) await create(ayeshaToken, `Cursor note ${n}`);
		const own = await create(bilalToken, "Bilal's own note");
		const { nextCursor } = await list(ayeshaToken, { limit: 1 });
		expect(nextCursor).toBeTruthy();

		const result = await callTool("list_notes", { cursor: nextCursor, limit: 50 }, bilalToken);
		const notes = (result.structuredContent as Listed | undefined)?.notes ?? [];
		expect(notes.every((note) => note.id === own)).toBe(true);
		expect(JSON.stringify(result)).not.toContain("Cursor note");
	});

	it("keeps one person's notes apart in their two companies", async () => {
		const work = await create(ayeshaToken, "Work note");
		const home = await create(ayeshaPersonal, "Home note");
		expect((await list(ayeshaPersonal)).notes.map((note) => note.id)).toEqual([home]);
		expect((await list(ayeshaToken)).notes.map((note) => note.id)).toContain(work);
		expect((await list(ayeshaToken)).notes.map((note) => note.id)).not.toContain(home);
	});

	it("marks lists and reads as private, so no shared cache keeps them", async () => {
		const uri = `note://${await create(ayeshaToken, "Cache test")}`;
		for (const [method, params, name] of [["tools/list", {}], ["resources/list", {}], ["resources/read", { uri }, uri]] as const) {
			expect((await rpc(method, params, name, ayeshaToken)).result).toMatchObject({ cacheScope: "private" });
		}
	});

	it("has no tool, resource or prompt that takes a user or company as input", async () => {
		const inputs = await Promise.all([
			rpc<{ tools: { inputSchema: { properties?: object } }[] }>("tools/list", {}, undefined, ayeshaToken).then((r) => r.result!.tools.flatMap((t) => Object.keys(t.inputSchema.properties ?? {}))),
			rpc<{ prompts: { arguments?: { name: string }[] }[] }>("prompts/list", {}, undefined, ayeshaToken).then((r) => r.result!.prompts.flatMap((p) => (p.arguments ?? []).map((a) => a.name))),
			rpc<{ resourceTemplates: { uriTemplate: string }[] }>("resources/templates/list", {}, undefined, ayeshaToken).then((r) => r.result!.resourceTemplates.map((t) => t.uriTemplate)),
		]);
		expect(inputs.every((names) => names.length > 0)).toBe(true);
		for (const input of inputs.flat()) expect(input).not.toMatch(/org|user|company|tenant/i);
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
		await setRole(bilal, "blue-boxes", "member");
		expect((await members(bilalToken)).content[0]?.text).toContain("403 Forbidden");
		expect((await list(bilalToken)).notes).toBeDefined(); // still a member, so notes still work

		await env.DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = 'blue-boxes'").bind(bilal.id).run();
		await expect(callTool("list_notes", {}, bilalToken)).rejects.toThrow("HTTP 403");
	});
});
