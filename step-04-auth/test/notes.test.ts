import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { migrate } from "./auth.ts";
import { connectedToken } from "./connect.ts";
import { callTool, useToken } from "./mcp.ts";

beforeAll(async () => {
	await migrate();
	useToken(await connectedToken("notes@example.com"));
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("notes tools", () => {
	it("creates, lists, reads and deletes a note", async () => {
		const created = await callTool("create_note", { title: "Call Ali Traders", body: "Ask about the March order." });
		expect(created.isError).toBeFalsy();
		const id = String(created.structuredContent?.id);
		expect(created.content[0]?.text).toContain(id);

		const listed = await callTool("list_notes", {});
		const summaries = listed.structuredContent?.notes as { id: string; title: string }[];
		expect(summaries.some((note) => note.id === id && note.title === "Call Ali Traders")).toBe(true);

		const read = await callTool("get_note", { id });
		expect(read.structuredContent).toMatchObject({ id, title: "Call Ali Traders", body: "Ask about the March order." });

		const deleted = await callTool("delete_note", { id });
		expect(deleted.structuredContent).toEqual({ id, title: "Call Ali Traders", deleted: true });

		const after = await callTool("get_note", { id });
		expect(after.isError).toBe(true);
	});

	it("returns a recoverable error for an unknown id", async () => {
		const missing = "00000000-0000-4000-8000-000000000000";
		for (const tool of ["get_note", "delete_note"]) {
			const result = await callTool(tool, { id: missing });
			expect(result.isError).toBe(true);
			expect(result.content[0]?.text).toContain("list_notes");
		}
	});

	it("rejects invalid input before the handler runs", async () => {
		const badId = await callTool("get_note", { id: "not-a-uuid" });
		expect(badId.isError).toBe(true);

		const emptyTitle = await callTool("create_note", { title: "   ", body: "text" });
		expect(emptyTitle.isError).toBe(true);
	});

	it("turns a KV failure into a plain, retryable message", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {}); // the real error is logged, not shown
		vi.spyOn(env.NOTES, "get").mockRejectedValue(new Error("internal KV detail"));
		vi.spyOn(env.NOTES, "list").mockRejectedValue(new Error("internal KV detail"));

		const read = await callTool("get_note", { id: "00000000-0000-4000-8000-000000000000" });
		expect(read.isError).toBe(true);
		expect(read.content[0]?.text).toContain("try again");
		expect(read.content[0]?.text).not.toContain("internal KV detail");

		const firstPage = await callTool("list_notes", {});
		expect(firstPage.content[0]?.text).toContain("could not be reached");

		const laterPage = await callTool("list_notes", { cursor: "a-stale-cursor" });
		expect(laterPage.isError).toBe(true);
		expect(laterPage.content[0]?.text).toContain("without a cursor");
	});

	it("pages through notes with a cursor", async () => {
		await Promise.all([1, 2, 3].map((n) => callTool("create_note", { title: `Page test ${n}`, body: "x" })));

		const first = await callTool("list_notes", { limit: 1 });
		expect((first.structuredContent?.notes as unknown[]).length).toBe(1);
		const cursor = first.structuredContent?.nextCursor;
		expect(typeof cursor).toBe("string");

		const second = await callTool("list_notes", { limit: 1, cursor });
		expect((second.structuredContent?.notes as unknown[]).length).toBe(1);
	});
});
