import { env } from "cloudflare:workers";
import { z } from "zod";

// Why KV and not memory: Cloudflare runs many copies of this Worker, any copy may
// answer the next call, and a copy can be thrown away at any moment. A note kept
// in a variable would exist in one copy only, for a while, and the next call
// would usually not find it. Workers KV is readable from every copy. It is
// eventually consistent: a change can take up to a minute to reach other regions.
//
// `env` holds the Worker's bindings (configuration), not request data, so
// importing it at module level keeps nothing about any request in module scope.

export const NOTE_TITLE_MAX = 100;
export const NOTE_BODY_MAX = 10_000;

/** A note's id: a UUID that create_note generates. */
export const NoteId = z.string().uuid().describe("The note's id, as returned by list_notes or create_note.");

/** One schema for a stored note: the TypeScript type, the check on read, and the tools' output schema. */
export const Note = z.object({
	id: z.string().describe("The note's id. Pass it to get_note or delete_note."),
	title: z.string().describe("The note's short title."),
	body: z.string().describe("The note's full text."),
	createdAt: z.string().describe("When the note was created, in UTC, as ISO 8601."),
});
export type Note = z.infer<typeof Note>;

/** What list_notes shows for each note: no body, to keep the list small. */
export const NoteSummary = Note.pick({ id: true, title: true, createdAt: true });
export type NoteSummary = z.infer<typeof NoteSummary>;

// One key per note. The prefix keeps notes apart from anything else this
// namespace may hold later (from step 4, keys will also carry the user).
const PREFIX = "note:";
const keyFor = (id: string): string => `${PREFIX}${id}`;

export async function createNote(title: string, body: string): Promise<Note> {
	const note: Note = { id: crypto.randomUUID(), title, body, createdAt: new Date().toISOString() };
	// The summary also goes in the key's metadata, so listing needs one KV call, not one per note.
	const metadata: NoteSummary = { id: note.id, title: note.title, createdAt: note.createdAt };
	await env.NOTES.put(keyFor(note.id), JSON.stringify(note), { metadata });
	return note;
}

/** Returns the note, or null if there is no note with that id. */
export async function getNote(id: string): Promise<Note | null> {
	const stored = await env.NOTES.get(keyFor(id), "json");
	return stored === null ? null : Note.parse(stored);
}

/** Deletes the note and returns what was deleted, or null if there was no such note. */
export async function deleteNote(id: string): Promise<Note | null> {
	const note = await getNote(id);
	if (note === null) return null;
	await env.NOTES.delete(keyFor(id));
	return note;
}

/** One page of note summaries, newest first within the page, plus a cursor for the next page. */
export async function listNotes(
	limit: number,
	cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
	const page = await env.NOTES.list({ prefix: PREFIX, limit, cursor });
	const notes = page.keys
		.map((key) => NoteSummary.safeParse(key.metadata))
		.flatMap((parsed) => (parsed.success ? [parsed.data] : []))
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	return page.list_complete ? { notes } : { notes, nextCursor: page.cursor };
}
