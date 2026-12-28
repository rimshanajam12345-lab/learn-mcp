import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { createAuth } from "./auth/auth.ts";
import { identityOf } from "./auth/identity.ts";
import { protectMcp } from "./auth/protect.ts";
import { isOpenAuthPath, withLimitedBody } from "./auth/routes.ts";
import { handlePage } from "./pages/pages.ts";
import { createServer } from "./server.ts";

const MCP_ROUTE = "/mcp";

// Created once, when the Worker starts. The handler holds no request data: it
// only knows how to build a server, and it calls createServer for each request,
// with the identity that came in with that request.
// It also owns the in-memory event bus behind subscriptions/listen; its
// `notify` controls publish onto that bus, so the tools get it through
// createServer. (The type is written out because the factory refers to the
// handler itself.)
const mcpHandler: StatelessMcpHandler = createMcpHandler(
	({ authInfo }) => createServer(mcpHandler.notify, identityOf(authInfo)),
	{ route: MCP_ROUTE },
);

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const { pathname } = new URL(request.url);
		// Better Auth is built again for each request that needs it (see createAuth).
		const getAuth = () => createAuth(env, ctx);

		if (pathname === MCP_ROUTE) {
			// A browser asks "may I send this request?" first, and never sends a token with
			// that question. The answer holds no data and runs no tool.
			if (request.method === "OPTIONS") return mcpHandler.fetch(request);
			return protectMcp(getAuth(), env, request, (req, authInfo) => mcpHandler.fetch(req, { authInfo }));
		}

		// Everything else is about signing in. Better Auth answers its own API and the /.well-known/
		// documents, where Claude and ChatGPT look up how to sign someone in.
		// Only the addresses listed in auth/routes.ts are answered; the rest fall through to the 404 below.
		if (isOpenAuthPath(pathname)) {
			const limited = await withLimitedBody(request);
			return limited ? getAuth().handler(limited) : Response.json({ message: "That request is too large." }, { status: 413 });
		}

		const page = await handlePage(getAuth, env.DB, request);
		return page ?? new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
	},
} satisfies ExportedHandler<Env>;
