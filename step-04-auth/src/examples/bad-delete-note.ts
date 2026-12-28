// ⚠️ TEACHING EXAMPLE: a deliberately badly designed version of delete_note.
// Nothing registers or imports it, so it never reaches Claude or ChatGPT and is
// not in the deployed bundle. Never register it. Compare it with
// src/tools/delete-note.ts; TOOL-DESIGN.md explains every difference.

import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadDeleteNote(server: McpServer): void {
	server.registerTool(
		// Bad: a vague name. Remove what? From where? Users say "delete my note",
		// so a client that searches tool names for the user's words may never find it.
		"remove",
		{
			// Bad: no title, no description, and no annotations, so the host must
			// assume the worst and nothing tells it this tool destroys data.
			// Bad: a loose schema. "data" says nothing, any string is accepted,
			// and there is no .describe() to tell the model what to pass.
			inputSchema: z.object({ data: z.string() }),
		},
		async ({ data }) => {
			// Bad: the key names no user or company, so anyone could delete anyone's note.
			await env.NOTES.delete(`note:${data}`);
			// Bad: a bare "ok", even when no note had that id, with no id or title
			// to confirm what was deleted, and no structured content.
			return { content: [{ type: "text", text: "ok" }] };
		},
	);
}
