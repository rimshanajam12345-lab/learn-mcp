import { exports } from "cloudflare:workers";

// Every request under the 2026-07-28 spec describes itself: the protocol version
// goes in a header and in _meta, with the client's capabilities and info.
export const PROTOCOL_VERSION = "2026-07-28";

export type ToolResult = {
	content: { type: string; text: string }[];
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
};

export type RpcReply<T> = { id: number; result?: T; error?: { code: number; message: string; data?: unknown } };

let nextId = 1;

/** The standard headers for one request. Mcp-Name mirrors params.name (tools/call) or params.uri (resources/read). */
export function mcpHeaders(method: string, name?: string): Record<string, string> {
	return {
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
		"MCP-Protocol-Version": PROTOCOL_VERSION,
		"Mcp-Method": method,
		...(name === undefined ? {} : { "Mcp-Name": name }),
	};
}

/** The JSON-RPC body for one request, with the required _meta. */
export function mcpBody(id: number, method: string, params: Record<string, unknown>): string {
	return JSON.stringify({
		jsonrpc: "2.0",
		id,
		method,
		params: {
			...params,
			_meta: {
				"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
				"io.modelcontextprotocol/clientCapabilities": {},
				"io.modelcontextprotocol/clientInfo": { name: "notes-test", version: "1.0.0" },
			},
		},
	});
}

/** Sends one JSON-RPC request to the Worker, inside the Workers runtime, and returns the whole reply (result or error). */
export async function rpc<T>(method: string, params: Record<string, unknown>, name?: string): Promise<RpcReply<T>> {
	const id = nextId++;
	const response = await exports.default.fetch(
		new Request("https://example.com/mcp", { method: "POST", headers: mcpHeaders(method, name), body: mcpBody(id, method, params) }),
	);
	if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
	const reply = (await response.json()) as RpcReply<T>;
	if (reply.id !== id) throw new Error(`Reply ${reply.id} answered request ${id}`);
	return reply;
}

/** Sends one tools/call and returns its result. */
export async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
	const reply = await rpc<ToolResult>("tools/call", { name, arguments: args }, name);
	if (!reply.result) throw new Error(`JSON-RPC error: ${reply.error?.message}`);
	return reply.result;
}
