import { env } from "cloudflare:workers";
import { z } from "zod";
import type { Identity } from "../auth/identity.ts";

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

/**
 * The start of every key this caller can reach: org:<orgId>:user:<userId>:note:
 *
 * This is what keeps notes private. Company and user come from the verified
 * identity, so a guessed note id only ever looks among the caller's own notes, and
 * someone else's note looks exactly like one that doesn't exist. Every key in this
 * file is built here. A ":" inside an id would shift the parts, so it is refused.
 */
function prefixFor({ orgId, userId }: Identity): string {
	if (!orgId || !userId || orgId.includes(":") || userId.includes(":")) throw new Error("Not a valid company or user id for a storage key.");
	return `org:${orgId}:user:${userId}:note:`;
}
const keyFor = (who: Identity, id: string): string => `${prefixFor(who)}${NoteId.parse(id)}`;

export async function createNote(who: Identity, title: string, body: string): Promise<Note> {
	const note: Note = { id: crypto.randomUUID(), title, body, createdAt: new Date().toISOString() };
	// The summary also goes in the key's metadata, so listing needs one KV call, not one per note.
	const metadata: NoteSummary = { id: note.id, title: note.title, createdAt: note.createdAt };
	await env.NOTES.put(keyFor(who, note.id), JSON.stringify(note), { metadata });
	return note;
}

/** Returns the note, or null if this caller has no note with that id. */
export async function getNote(who: Identity, id: string): Promise<Note | null> {
	const stored = await env.NOTES.get(keyFor(who, id), "json");
	return stored === null ? null : Note.parse(stored);
}

/** Deletes the note and returns what was deleted, or null if there was no such note. */
export async function deleteNote(who: Identity, id: string): Promise<Note | null> {
	const note = await getNote(who, id);
	if (note === null) return null;
	await env.NOTES.delete(keyFor(who, id));
	return note;
}

/** One page of this caller's note summaries, newest first within the page, plus a cursor for the next page. */
export async function listNotes(
	who: Identity,
	limit: number,
	cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
	const prefix = prefixFor(who);
	const page = await env.NOTES.list({ prefix, limit, cursor });
	const notes = page.keys
		.filter((key) => key.name.startsWith(prefix)) // the cursor comes from outside, so don't rely on KV alone
		.map((key) => NoteSummary.safeParse(key.metadata))
		.flatMap((parsed) => (parsed.success ? [parsed.data] : []))
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	return page.list_complete ? { notes } : { notes, nextCursor: page.cursor };
}
