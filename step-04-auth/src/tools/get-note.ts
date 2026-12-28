import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../auth/identity.ts";
import { getNote, Note, NoteId } from "../notes/store.ts";
import { storeUnavailable, toolError } from "./errors.ts";

const GetNoteInput = z.object({ id: NoteId });

export function registerGetNote(server: McpServer, identity: Identity): void {
	server.registerTool(
		"get_note",
		{
			title: "Read a note",
			description:
				"Read one saved note in full: its title, text and creation time. Needs the note's id; if you don't have it, call list_notes first to find the note by its title.",
			inputSchema: GetNoteInput,
			outputSchema: Note,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ id }) => {
			let note: Note | null;
			try {
				note = await getNote(identity, id);
			} catch (error) {
				return storeUnavailable("get_note", error);
			}
			if (note === null) {
				// Recoverable: the model can list the notes and try again with a real id.
				return toolError(`No note with id ${id}. Call list_notes to see the ids of the existing notes.`);
			}
			return {
				content: [{ type: "text", text: `${note.title} (created ${note.createdAt})\n\n${note.body}` }],
				structuredContent: note,
			};
		},
	);
}
