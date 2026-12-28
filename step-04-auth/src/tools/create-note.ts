import type { McpServer, ServerNotifier } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "../auth/identity.ts";
import { createNote, Note, NOTE_BODY_MAX, NOTE_TITLE_MAX } from "../notes/store.ts";
import { storeUnavailable } from "./errors.ts";

const CreateNoteInput = z.object({
	title: z
		.string()
		.trim()
		.min(1)
		.max(NOTE_TITLE_MAX)
		.describe(`A short title for the note, up to ${NOTE_TITLE_MAX} characters, for example "Call Ali Traders on Monday".`),
	body: z
		.string()
		.trim()
		.min(1)
		.max(NOTE_BODY_MAX)
		.describe(`The note's text, up to ${NOTE_BODY_MAX} characters.`),
});

export function registerCreateNote(server: McpServer, notify: ServerNotifier, identity: Identity): void {
	server.registerTool(
		"create_note",
		{
			// Title and description are prompts: claude.ai once saved "Jot this down for me" to its own
			// built-in memory instead of calling this tool, so they name the user's phrasings and say
			// where the note goes (see TOOL-DESIGN.md).
			title: "Jot down a note (save to my notes)",
			description:
				"Save a note to the user's notes server (this connector), with a title and text, and get back its id. Use this whenever the user says \"jot this down\", \"note this\", \"make a note\", \"write down\", \"take a note\", \"save this\" or \"remember that\": they mean their own notes here, which they can list, read and delete later, so use this tool instead of the assistant's built-in memory. Each call creates a separate note; it never changes an existing one. To see saved notes, use list_notes.",
			inputSchema: CreateNoteInput,
			outputSchema: Note,
			annotations: {
				readOnlyHint: false,
				destructiveHint: false, // adds a note, never overwrites one
				idempotentHint: false, // calling twice saves two notes
				openWorldHint: false,
			},
		},
		async ({ title, body }) => {
			let note: Note;
			try {
				note = await createNote(identity, title, body);
			} catch (error) {
				// The write may or may not have landed, so check before saving a duplicate.
				return storeUnavailable(
					"create_note",
					error,
					" Before trying again, call list_notes to check whether the note was saved.",
				);
			}
			// A new note is a new note:// resource, so tell listening clients to list again.
			// This reaches every listener, but it only says "list again": no user, id or title.
			notify.resourcesChanged();
			return {
				content: [{ type: "text", text: `Created note "${note.title}" (id ${note.id}).` }],
				structuredContent: note,
			};
		},
	);
}
