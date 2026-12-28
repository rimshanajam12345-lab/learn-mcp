import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../auth/identity.ts";
import { listNotes, NoteSummary } from "../notes/store.ts";
import { storeUnavailable, toolError } from "./errors.ts";

const ListNotesInput = z.object({
	limit: z
		.number()
		.int()
		.min(1)
		.max(50)
		.default(20)
		.describe("How many notes to return, from 1 to 50. Defaults to 20."),
	cursor: z
		.string()
		.min(1)
		.max(1000)
		.optional()
		.describe("Leave out for the first page. To see more, pass the nextCursor from the previous list_notes result."),
});

const ListNotesOutput = z.object({
	notes: z.array(NoteSummary).describe("The notes on this page, newest first: id, title and creation time, without the text."),
	nextCursor: z.string().optional().describe("Present when there are more notes. Pass it as cursor to get the next page."),
});

export function registerListNotes(server: McpServer, identity: Identity): void {
	server.registerTool(
		"list_notes",
		{
			title: "List my notes (what have I written down)",
			description:
				"List the notes saved on the user's notes server (this connector), showing each note's id, title and creation time, newest first. Use this whenever the user asks \"what have I written down\", \"what did I jot down\", \"show my notes\", \"what did I ask you to remember\" or wants to find a note: check here, not the assistant's built-in memory or the conversation, because notes saved with create_note live only here. It does not return a note's text: to read one, pass its id to get_note.",
			inputSchema: ListNotesInput,
			outputSchema: ListNotesOutput,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ limit, cursor }) => {
			let output: Awaited<ReturnType<typeof listNotes>>;
			try {
				output = await listNotes(identity, limit, cursor);
			} catch (error) {
				if (cursor !== undefined) {
					// KV rejects a cursor it didn't issue, or one that is too old.
					console.error("list_notes: cursor rejected", error);
					return toolError("That cursor is not valid any more. Call list_notes without a cursor to start from the first page.");
				}
				return storeUnavailable("list_notes", error);
			}
			const lines = output.notes.map((note) => `- ${note.title} (id ${note.id}, ${note.createdAt})`);
			const header =
				output.notes.length > 0
					? `${output.notes.length} note${output.notes.length === 1 ? "" : "s"}:`
					: cursor !== undefined
						? "There are no more notes."
						: "There are no notes yet. Use create_note to save one.";
			const more = output.nextCursor ? "\nThere are more notes: call list_notes again with the nextCursor." : "";
			return {
				content: [{ type: "text", text: [header, ...lines].join("\n") + more }],
				structuredContent: output,
			};
		},
	);
}
