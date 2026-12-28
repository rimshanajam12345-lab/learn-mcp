import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { migrate, RESOURCE } from "./auth.ts";
import { connectedToken } from "./connect.ts";
import { callTool, mcpBody, mcpHeaders, rpc, type RpcReply, type ToolResult, useToken } from "./mcp.ts";

type ListResult = { resources: { uri: string; name: string; mimeType?: string }[] };
type TemplatesResult = { resourceTemplates: { uriTemplate: string }[] };
type ReadResult = { contents: { uri: string; mimeType?: string; text?: string }[] };

beforeAll(async () => {
	await migrate();
	useToken(await connectedToken("resources@example.com"));
});

describe("notes as resources", () => {
	it("offers the note://{id} template", async () => {
		const reply = await rpc<TemplatesResult>("resources/templates/list", {});
		expect(reply.result?.resourceTemplates.map((t) => t.uriTemplate)).toContain("note://{id}");
	});

	it("lists a new note and reads its text", async () => {
		const created = await callTool("create_note", { title: "Stock check", body: "Count the blue boxes on Friday." });
		const id = String(created.structuredContent?.id);
		const uri = `note://${id}`;

		const listed = await rpc<ListResult>("resources/list", {});
		const entry = listed.result?.resources.find((r) => r.uri === uri);
		expect(entry).toMatchObject({ name: "Stock check", mimeType: "text/markdown" });

		const read = await rpc<ReadResult>("resources/read", { uri }, uri);
		const content = read.result?.contents[0];
		expect(content?.uri).toBe(uri);
		expect(content?.text).toContain("# Stock check");
		expect(content?.text).toContain("Count the blue boxes on Friday.");

		await callTool("delete_note", { id });
		const gone = await rpc<ListResult>("resources/list", {});
		expect(gone.result?.resources.some((r) => r.uri === uri)).toBe(false);
	});

	it("answers -32602 for a missing or malformed note, never empty contents", async () => {
		for (const uri of ["note://00000000-0000-4000-8000-000000000000", "note://not-a-uuid"]) {
			const reply = await rpc<ReadResult>("resources/read", { uri }, uri);
			expect(reply.result).toBeUndefined();
			expect(reply.error?.code).toBe(-32602);
		}
	});

	it("sends resources/list_changed to an open subscriptions/listen stream when a note is created", async () => {
		// Unlike a deployed Worker, the Vitest runtime does not let one request wake a
		// read that belongs to another. So this test calls the Worker's fetch directly,
		// which keeps the open stream and the create_note call in the test's own context.
		const send = (method: string, params: Record<string, unknown>, name?: string): Response | Promise<Response> =>
			worker.fetch(
				new Request(RESOURCE, { method: "POST", headers: mcpHeaders(method, name), body: mcpBody(9000, method, params) }),
				env,
				createExecutionContext(),
			);

		const response = await send("subscriptions/listen", { notifications: { resourcesListChanged: true } });
		expect(response.status).toBe(200);
		const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();

		// Read SSE text until `needle` appears, or give up after a few seconds.
		// One read stays pending across timeouts, so no chunk is ever dropped.
		let seen = "";
		let pending: Promise<ReadableStreamReadResult<string>> | undefined;
		const readUntil = async (needle: string): Promise<boolean> => {
			const deadline = Date.now() + 5000;
			while (!seen.includes(needle) && Date.now() < deadline) {
				pending ??= reader.read();
				const tick = new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 250));
				const chunk = await Promise.race([pending, tick]);
				if (chunk === "timeout") continue;
				pending = undefined;
				if (chunk.done) break;
				seen += chunk.value;
			}
			return seen.includes(needle);
		};

		expect(await readUntil("notifications/subscriptions/acknowledged")).toBe(true);
		const created = await send("tools/call", { name: "create_note", arguments: { title: "Listen test", body: "x" } }, "create_note");
		const reply = (await created.json()) as RpcReply<ToolResult>;
		expect(reply.result?.isError).toBeFalsy();
		expect(await readUntil("notifications/resources/list_changed")).toBe(true);

		await reader.cancel();
		await callTool("delete_note", { id: String(reply.result?.structuredContent?.id) });
	});
});
