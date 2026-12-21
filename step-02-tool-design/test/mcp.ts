import { exports } from "cloudflare:workers";

// Every request under the 2026-07-28 spec describes itself: the protocol version
// goes in a header and in _meta, with the client's capabilities and info.
const PROTOCOL_VERSION = "2026-07-28";

export type ToolResult = {
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
};

let nextId = 1;

/** Sends one tools/call to the Worker, inside the Workers runtime, and returns its result. */
export async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const id = nextId++;
	const response = await exports.default.fetch(
		new Request("https://example.com/mcp", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"MCP-Protocol-Version": PROTOCOL_VERSION,
				"Mcp-Method": "tools/call",
				"Mcp-Name": name,
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id,
				method: "tools/call",
				params: {
					name,
					arguments: args,
					_meta: {
						"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
						"io.modelcontextprotocol/clientCapabilities": {},
						"io.modelcontextprotocol/clientInfo": { name: "notes-test", version: "1.0.0" },
					},
				},
			}),
		}),
	);
	if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
	const reply = (await response.json()) as { id: number; result?: ToolResult; error?: { message: string } };
	if (reply.id !== id) throw new Error(`Reply ${reply.id} answered request ${id}`);
	if (!reply.result) throw new Error(`JSON-RPC error: ${reply.error?.message}`);
	return reply.result;
}
