import { exports } from "cloudflare:workers";
import { RESOURCE } from "./auth.ts";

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

// The token used when a test doesn't name one. Each test file sets it once, before its tests.
let defaultToken: string | undefined;
export const useToken = (token: string): void => {
	defaultToken = token;
};

/** The standard headers for one request. Mcp-Name mirrors params.name (tools/call) or params.uri (resources/read). */
export function mcpHeaders(method: string, name?: string, token = defaultToken): Record<string, string> {
	return {
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
		"MCP-Protocol-Version": PROTOCOL_VERSION,
		"Mcp-Method": method,
		...(name === undefined ? {} : { "Mcp-Name": name }),
		...(token ? { authorization: `Bearer ${token}` } : {}),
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
export async function rpc<T>(method: string, params: Record<string, unknown>, name?: string, token?: string): Promise<RpcReply<T>> {
	const id = nextId++;
	const response = await exports.default.fetch(
		new Request(RESOURCE, { method: "POST", headers: mcpHeaders(method, name, token), body: mcpBody(id, method, params) }),
	);
	if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
	const reply = (await response.json()) as RpcReply<T>;
	if (reply.id !== id) throw new Error(`Reply ${reply.id} answered request ${id}`);
	return reply;
}

/** Sends one tools/call and returns its result. */
export async function callTool(name: string, args: Record<string, unknown>, token?: string): Promise<ToolResult> {
	const reply = await rpc<ToolResult>("tools/call", { name, arguments: args }, name, token);
	if (!reply.result) throw new Error(`JSON-RPC error: ${reply.error?.message}`);
	return reply.result;
}
