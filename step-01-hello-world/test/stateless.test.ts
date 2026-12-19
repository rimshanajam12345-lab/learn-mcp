import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Every request under the 2026-07-28 spec describes itself: the protocol version
// goes in a header and in _meta, with the client's capabilities and info.
const PROTOCOL_VERSION = "2026-07-28";

function greetRequest(id: number, name: string): Request {
	return new Request("https://example.com/mcp", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"MCP-Protocol-Version": PROTOCOL_VERSION,
			"Mcp-Method": "tools/call",
			"Mcp-Name": "greet",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method: "tools/call",
			params: {
				name: "greet",
				arguments: { name },
				_meta: {
					"io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
					"io.modelcontextprotocol/clientCapabilities": {},
					"io.modelcontextprotocol/clientInfo": { name: "stateless-test", version: "1.0.0" },
				},
			},
		}),
	});
}

type GreetReply = {
	id: number;
	result?: {
		content: { type: string; text: string }[];
		structuredContent?: { greeting: string };
		isError?: boolean;
	};
	error?: { message: string };
};

describe("the server keeps no state between requests", () => {
	it("answers 20 concurrent greet calls, each with its own name", async () => {
		// Zero-padded so no name is part of another ("Learner-1" is inside "Learner-10").
		const names = Array.from({ length: 20 }, (_, i) => `Learner-${String(i + 1).padStart(2, "0")}`);

		// Fire all 20 at once, so they run at the same time in one isolate.
		const responses = await Promise.all(
			names.map((name, i) => exports.default.fetch(greetRequest(i + 1, name))),
		);

		const replies = await Promise.all(
			responses.map(async (response) => {
				expect(response.status).toBe(200);
				return (await response.json()) as GreetReply;
			}),
		);

		replies.forEach((reply, i) => {
			const ownName = names[i]!;
			expect(reply.id).toBe(i + 1);
			expect(reply.error).toBeUndefined();
			expect(reply.result?.isError).toBeFalsy();

			const text = reply.result?.content[0]?.text ?? "";
			expect(text).toContain(ownName);
			expect(reply.result?.structuredContent?.greeting).toContain(ownName);

			// No other learner's name may appear in this reply.
			for (const otherName of names) {
				if (otherName !== ownName) expect(text).not.toContain(otherName);
			}
		});
	});
});
