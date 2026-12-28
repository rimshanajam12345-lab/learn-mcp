import type { McpServer, ServerNotifier } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../auth/identity.ts";
import { deleteNote, type Note, NoteId } from "../notes/store.ts";
import { storeUnavailable, toolError } from "./errors.ts";

const DeleteNoteInput = z.object({ id: NoteId });

const DeleteNoteOutput = z.object({
	id: z.string().describe("The id of the deleted note."),
	title: z.string().describe("The title of the deleted note."),
	deleted: z.literal(true),
});

export function registerDeleteNote(server: McpServer, notify: ServerNotifier, identity: Identity): void {
	server.registerTool(
		"delete_note",
		{
			title: "Delete a note",
			description:
				"Permanently delete one saved note by its id. Use this only when the user asks to delete or remove a note; it cannot be undone. If you don't have the id, call list_notes first and check the title with the user.",
			inputSchema: DeleteNoteInput,
			outputSchema: DeleteNoteOutput,
			annotations: {
				readOnlyHint: false,
				destructiveHint: true, // the note is gone for good, so hosts ask before running it
				idempotentHint: true, // deleting the same note again changes nothing more
				openWorldHint: false,
			},
		},
		async ({ id }) => {
			let deleted: Note | null;
			try {
				deleted = await deleteNote(identity, id);
			} catch (error) {
				return storeUnavailable("delete_note", error, " Call get_note to check whether the note still exists.");
			}
			if (deleted === null) {
				return toolError(
					`No note with id ${id}, so nothing was deleted. Call list_notes to see the ids of the existing notes.`,
				);
			}
			// The note's note:// resource is gone, so tell listening clients to list again.
			notify.resourcesChanged();
			const output = { id: deleted.id, title: deleted.title, deleted: true as const };
			return {
				content: [{ type: "text", text: `Deleted note "${deleted.title}" (id ${deleted.id}).` }],
				structuredContent: output,
			};
		},
	);
}
