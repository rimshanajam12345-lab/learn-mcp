import { beforeAll, describe, expect, it } from "vitest";
import { migrate } from "./auth.ts";
import { connectedToken } from "./connect.ts";
import { rpc, useToken } from "./mcp.ts";

type PromptList = { prompts: { name: string; arguments?: { name: string; required?: boolean }[] }[] };
type PromptGet = { messages: { role: string; content: { type: string; text: string } }[] };

beforeAll(async () => {
	await migrate();
	useToken(await connectedToken("prompts@example.com"));
});

describe("summarize_notes prompt", () => {
	it("is listed with one optional tag argument", async () => {
		const reply = await rpc<PromptList>("prompts/list", {});
		const prompt = reply.result?.prompts.find((p) => p.name === "summarize_notes");
		expect(prompt?.arguments).toEqual([expect.objectContaining({ name: "tag" })]);
		expect(prompt?.arguments?.[0]?.required).not.toBe(true);
	});

	it("tells the model to use the notes tools and resources", async () => {
		const reply = await rpc<PromptGet>("prompts/get", { name: "summarize_notes", arguments: {} }, "summarize_notes");
		const text = reply.result?.messages[0]?.content.text ?? "";
		expect(reply.result?.messages[0]?.role).toBe("user");
		expect(text).toContain("all of my saved notes");
		for (const name of ["list_notes", "nextCursor", "get_note", "note://{id}"]) expect(text).toContain(name);
	});

	it("narrows to a topic keyword when tag is given", async () => {
		const reply = await rpc<PromptGet>("prompts/get", { name: "summarize_notes", arguments: { tag: "Ali Traders" } }, "summarize_notes");
		expect(reply.result?.messages[0]?.content.text).toContain('about "Ali Traders"');
	});

	it("rejects a tag that is too long", async () => {
		const reply = await rpc<PromptGet>("prompts/get", { name: "summarize_notes", arguments: { tag: "x".repeat(51) } }, "summarize_notes");
		expect(reply.result).toBeUndefined();
		expect(reply.error?.code).toBe(-32602);
	});
});
