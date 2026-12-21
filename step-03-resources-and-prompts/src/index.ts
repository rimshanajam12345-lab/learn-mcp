import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

const MCP_ROUTE = "/mcp";

// Created once, when the Worker starts. The handler holds no request data: it
// only knows how to build a server, and it calls createServer for each request.
// It also owns the in-memory event bus behind subscriptions/listen; its
// `notify` controls publish onto that bus, so the tools get it through
// createServer. (The type is written out because the factory refers to the
// handler itself.)
const mcpHandler: StatelessMcpHandler = createMcpHandler(() => createServer(mcpHandler.notify), { route: MCP_ROUTE });

export default {
	fetch(request, env, ctx): Response | Promise<Response> {
		const { pathname } = new URL(request.url);
		if (pathname !== MCP_ROUTE) {
			return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
		}
		return mcpHandler(request, env, ctx);
	},
} satisfies ExportedHandler;
