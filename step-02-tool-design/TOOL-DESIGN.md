# Tool design: a bad `delete_note` and a good one

The same job, deleting one note, written twice:

- **Bad:** [`src/examples/bad-delete-note.ts`](src/examples/bad-delete-note.ts), a tool called `remove`. A teaching example only: nothing registers it, so it never reaches Claude or ChatGPT.
- **Good:** [`src/tools/delete-note.ts`](src/tools/delete-note.ts), the `delete_note` tool the server actually offers.

Both work, and both delete the note from Workers KV. The difference is what the model and the host can learn from them.

## Side by side

| | Bad: `remove` | Good: `delete_note` |
| --- | --- | --- |
| Name | `remove`: remove what, from where? | `delete_note`: the action and the thing, in the user's words |
| Title | none | "Delete a note" |
| Description | none | Says what it does, that it can't be undone, when to use it, and to call `list_notes` first if the id is unknown |
| Input | `data`: any string, no hint | `id`: a UUID, described as "The note's id, as returned by list_notes or create_note." |
| Annotations | none, so the host must assume the worst | `destructiveHint: true`, `readOnlyHint: false`, `idempotentHint: true`, `openWorldHint: false` |
| Success reply | `ok` | `Deleted note "Call Ali Traders" (id …).` plus `structuredContent` `{ id, title, deleted: true }` |
| Unknown id | `ok`, although nothing was deleted | `isError: true`: "No note with id …, so nothing was deleted. Call list_notes to see the ids of the existing notes." |

## What the model actually sees

This is what each tool sends in `tools/list`, taken from a running copy of the server. The model chooses tools from this and nothing else; it never sees the code.

**Bad:**

```json
{
  "name": "remove",
  "inputSchema": {
    "type": "object",
    "properties": { "data": { "type": "string" } },
    "required": ["data"]
  }
}
```

**Good** (the output schema is left out here):

```json
{
  "name": "delete_note",
  "title": "Delete a note",
  "description": "Permanently delete one saved note by its id. Use this only when the user asks to delete or remove a note; it cannot be undone. If you don't have the id, call list_notes first and check the title with the user.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "id": {
        "type": "string",
        "format": "uuid",
        "pattern": "^([0-9a-fA-F]{8}-…)$",
        "description": "The note's id, as returned by list_notes or create_note."
      }
    },
    "required": ["id"]
  },
  "annotations": { "readOnlyHint": false, "destructiveHint": true, "idempotentHint": true, "openWorldHint": false }
}
```

## Why the good version gets called correctly more often

1. **It can be found.** Some clients, claude.ai among them, search a connector's tools for words from the user's request and show the model only the matches. "Delete my note about Ali Traders" matches `delete_note` and "Delete a note". It matches nothing in `remove`, so that tool may never even be offered.
2. **The model knows when to use it, and when not to.** With no description, `remove` is a guess: remove a note, a reminder, a person from a list? The good description says what it deletes, that it can't be undone, and to use it only when the user asks.
3. **The model knows what to pass.** `data` invites anything: a title, "the last one", a whole sentence. The good schema asks for an `id` in UUID format and says where ids come from, so the model calls `list_notes` first instead of inventing one, and a made-up value is rejected before the tool runs.
4. **The host can protect the user.** Without annotations, nothing tells Claude or ChatGPT that `remove` destroys data. `destructiveHint: true` is the signal hosts use to ask the user before running a tool.
5. **The reply tells the truth.** `remove` says `ok` even when there was no such note, so the model would tell the user "Done" for a delete that never happened. The good tool confirms which note went, with its id and title, and when the id is wrong it says so and names the next step (`list_notes`), so the model can recover on its own.

The short version: the model chooses tools from their name, title, description and schema, and the host decides on confirmations from the annotations. Leave those out and both are working blind.

## Finding: Claude used its own memory instead of `create_note`

**What happened.** In claude.ai, with only the `learn-mcp-step-02` connector turned on, the prompt "Jot this down for me: call Ali Traders on Monday..." did not call `create_note`. Claude saved the reminder to its own built-in memory instead. The tool worked; the model simply didn't choose it.

**Why.** The old title was "Save a new note" and the description said "Use this when the user asks to write down, note, save or remember something". That reads well to a person, but:

- "Jot this down" was not one of its words, so a tool search on the user's request had little to match.
- "Remember" and "save" also describe Claude's built-in memory, and nothing told the model that this tool was the better place. Given two ways to remember something, the model picked the one it always has.

**The fix** (titles and descriptions only; names, schemas and behaviour are unchanged):

| | Before | After |
| --- | --- | --- |
| `create_note` title | Save a new note | Jot down a note (save to my notes) |
| `create_note` description | "…Use this when the user asks to write down, note, save or remember something…" | Says it saves to **the user's notes server (this connector)**, lists the user's phrasings ("jot this down", "note this", "make a note", "write down", "take a note", "save this", "remember that"), and says to use it **instead of the assistant's built-in memory**, because these notes can be listed, read and deleted later |
| `list_notes` title | List notes | List my notes (what have I written down) |
| `list_notes` description | "List the saved notes…" | Lists the user's phrasings ("what have I written down", "what did I jot down", "show my notes", "what did I ask you to remember") and says to check here, **not built-in memory or the conversation**, because notes saved with `create_note` live only here |

**Lesson.** A tool competes with the host's own features, not just with other tools. When the client already has a built-in way to do something close (memory, web search, file creation), the description has to say in the user's own words when this tool is the right one, and why. Retest the same prompt in claude.ai and ChatGPT after each change: a typecheck and tests can't tell you which tool a model will pick.
