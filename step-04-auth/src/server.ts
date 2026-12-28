import { McpServer, type ServerNotifier } from "@modelcontextprotocol/server";
import type { Identity } from "./auth/identity.ts";
import { registerSummarizeNotes } from "./prompts/summarize-notes.ts";
import { registerNoteResources } from "./resources/notes.ts";
import { registerCreateNote } from "./tools/create-note.ts";
import { registerDeleteNote } from "./tools/delete-note.ts";
import { registerGetNote } from "./tools/get-note.ts";
import { registerListCompanyMembers } from "./tools/list-company-members.ts";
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
 *
 * `identity` is who is calling: the user, company and role worked out for this
 * request (see auth/identity.ts). It is handed to each tool here, which is safe
 * only because this server is never shared between requests.
 */
export function createServer(notify: ServerNotifier, identity: Identity): McpServer {
	// Different callers get different answers, so no shared cache may keep them.
	// "private" is already the SDK's default; it is written out because it matters.
	const perCaller = { ttlMs: 0, cacheScope: "private" } as const;
	const server = new McpServer(
		{ name: "learn-mcp-step-04", version: "0.4.0" },
		{ cacheHints: { "tools/list": perCaller, "resources/list": perCaller, "resources/read": perCaller } },
	);

	registerListNotes(server, identity);
	registerGetNote(server, identity);
	registerCreateNote(server, notify, identity);
	registerDeleteNote(server, notify, identity);

	// Everyone sees this tool, but it refuses callers who are not company admins.
	registerListCompanyMembers(server, identity);

	// Each note is also a resource at note://{id}. Registering a resource makes
	// the SDK declare resources: { listChanged: true }.
	registerNoteResources(server, identity);

	// One user-picked prompt. Registering it makes the SDK declare the prompts capability.
	registerSummarizeNotes(server);

	return server;
}
