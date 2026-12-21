import { McpServer } from "@modelcontextprotocol/server";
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
 */
export function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-02",
		version: "0.2.0",
	});

	registerListNotes(server);
	registerGetNote(server);
	registerCreateNote(server);
	registerDeleteNote(server);

	return server;
}
