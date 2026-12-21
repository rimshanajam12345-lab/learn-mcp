import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

const MCP_ROUTE = "/mcp";

// Created once, when the Worker starts. The handler holds no request data: it
// only knows how to build a server, and it calls createServer for each request.
const mcpHandler = createMcpHandler(createServer, { route: MCP_ROUTE });

export default {
	fetch(request, env, ctx): Response | Promise<Response> {
		const { pathname } = new URL(request.url);
		if (pathname !== MCP_ROUTE) {
			return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
		}
		return mcpHandler(request, env, ctx);
	},
} satisfies ExportedHandler;
