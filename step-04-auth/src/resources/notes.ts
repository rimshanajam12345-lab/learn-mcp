import { type McpServer, ProtocolError, ProtocolErrorCode, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import type { Identity } from "../auth/identity.ts";
import { getNote, listNotes, type Note, NoteId, type NoteSummary } from "../notes/store.ts";

// One template covers every note: note://<id>. Hosts list the notes with
// resources/list (through the template's list callback) and read one with
// resources/read. Resources are chosen by the app or the user, not by the model,
// so the same notes stay reachable through the tools as well.
export const NOTE_URI_TEMPLATE = "note://{id}";
export const noteUri = (id: string): string => `note://${id}`;

// KV returns at most 1000 keys per call. resources/list has no cursor for a
// template's list callback, so we follow KV's cursor until the list is complete.
const KV_PAGE = 1000;

async function listAllNotes(who: Identity): Promise<NoteSummary[]> {
	const all: NoteSummary[] = [];
	let cursor: string | undefined;
	do {
		const page = await listNotes(who, KV_PAGE, cursor);
		all.push(...page.notes);
		cursor = page.nextCursor;
	} while (cursor !== undefined);
	return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The note as markdown: the title as a heading, when it was saved, then the text. */
function toMarkdown(note: Note): string {
	return `# ${note.title}\n\nSaved ${note.createdAt}\n\n${note.body}`;
}

/** A KV failure becomes a plain internal error; the real error goes to the logs. */
function storeUnavailable(error: unknown): ProtocolError {
	console.error("note resource: notes store error", error);
	return new ProtocolError(ProtocolErrorCode.InternalError, "The notes store could not be reached just now. Try again in a moment.");
}

export function registerNoteResources(server: McpServer, identity: Identity): void {
	server.registerResource(
		"note",
		new ResourceTemplate(NOTE_URI_TEMPLATE, {
			list: async () => {
				let notes: NoteSummary[];
				try {
					notes = await listAllNotes(identity);
				} catch (error) {
					throw storeUnavailable(error);
				}
				return {
					resources: notes.map((note) => ({
						uri: noteUri(note.id),
						name: note.title,
						title: note.title,
						description: `A saved note, created ${note.createdAt}.`,
						mimeType: "text/markdown",
						annotations: { lastModified: note.createdAt },
					})),
				};
			},
		}),
		{
			title: "Saved note",
			description: "One note from the user's notes server: its title, when it was saved, and its full text.",
			mimeType: "text/markdown",
		},
		async (uri, variables) => {
			// The id comes from the URI the client sent, so check it before using it as a KV key.
			const parsed = NoteId.safeParse(variables.id);
			if (!parsed.success) throw new ResourceNotFoundError(uri.href, `No note at ${uri.href}: the id is not a valid note id.`);

			let note: Note | null;
			try {
				note = await getNote(identity, parsed.data);
			} catch (error) {
				throw storeUnavailable(error);
			}
			// The spec forbids an empty contents array for a missing resource, so answer "not found".
			if (note === null) throw new ResourceNotFoundError(uri.href, `No note at ${uri.href}. It may have been deleted.`);

			return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: toMarkdown(note) }] };
		},
	);
}
