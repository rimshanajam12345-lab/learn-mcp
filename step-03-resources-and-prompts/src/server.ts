import { McpServer, type ServerNotifier } from "@modelcontextprotocol/server";
import { registerSummarizeNotes } from "./prompts/summarize-notes.ts";
import { registerNoteResources } from "./resources/notes.ts";
import { registerCreateNote } from "./tools/create-note.ts";
import { registerDeleteNote } from "./tools/delete-note.ts";
import { registerGetNote } from "./tools/get-note.ts";
import { registerListNotes } from "./tools/list-notes.ts";

/**
 * Builds a brand-new MCP server. createMcpHandler calls this once for every
 * request, so nothing one request does can leak into another: each request gets
 * its own server and its own registered tools, and both are thrown away after the
 * response. Never create the McpServer at module level, and never keep request
 * data in module scope: a Worker isolate serves many requests at once. The notes
 * themselves live in Workers KV (see notes/store.ts).
 *
 * `notify` is the handler's notifier. It is made once with the handler (in
 * index.ts) and holds no request data, so passing it in keeps the server
 * per-request while letting create_note and delete_note announce list changes.
 */
export function createServer(notify: ServerNotifier): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-03",
		version: "0.3.0",
	});

	registerListNotes(server);
	registerGetNote(server);
	registerCreateNote(server, notify);
	registerDeleteNote(server, notify);

	// Each note is also a resource at note://{id}. Registering a resource makes
	// the SDK declare resources: { listChanged: true }.
	registerNoteResources(server);

	// One user-picked prompt. Registering it makes the SDK declare the prompts capability.
	registerSummarizeNotes(server);

	return server;
}
