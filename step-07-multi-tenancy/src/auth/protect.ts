import { requireMcpAuth } from "@better-auth/mcp";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { type Auth, mcpResource } from "./auth.ts";
import { type Refusal, resolveTenant } from "../tenant/context.ts";

/** What a token must allow before it can be used on /mcp. */
export const REQUIRED_SCOPE = "sales";

// Both are a plain 403: signing in again would not help, so the app isn't sent back to sign-in.
const REFUSALS: Record<Refusal, string> = {
	not_a_member: "403 Forbidden: you do not belong to the company this connection was made for. Ask a company admin to add you, then connect again.",
	not_set_up: "403 Forbidden: your company's setup is not complete, please contact your admin.",
};

/** A refusal in the JSON-RPC shape MCP clients expect. */
function refuse(status: number, message: string, headers: Record<string, string> = {}): Response {
	return Response.json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }, { status, headers });
}

/** Lets a browser-based client, such as the MCP Inspector, read a refusal and find where to sign in. */
function readableByBrowsers(response: Response): Response {
	const headers = new Headers(response.headers);
	headers.set("access-control-allow-origin", "*");
	headers.set("access-control-expose-headers", "WWW-Authenticate");
	return new Response(response.body, { status: response.status, headers });
}

/**
 * The guard in front of /mcp. `serve` runs only for a caller who passed every check:
 *
 * 1. requireMcpAuth checks the token in the Authorization header: our signature,
 *    not expired, made for exactly this /mcp address, with the "sales" scope. It
 *    answers 401 (or 403 for the scope) and says where to sign in.
 * 2. resolveTenant checks that the person still belongs to the token's company, and that the
 *    server knows which database holds its data.
 *
 * Anything unexpected, such as D1 being down, is a refusal too.
 */
export async function protectMcp(
	auth: Auth,
	env: Env,
	request: Request,
	serve: (request: Request, authInfo: AuthInfo) => Promise<Response>,
): Promise<Response> {
	let admitted: AuthInfo | undefined;
	let refusal: Response;
	try {
		const guard = requireMcpAuth(
			auth,
			async (_request, claims) => {
				const caller = await resolveTenant(env.DB, claims);
				if (typeof caller === "string") return refuse(403, REFUSALS[caller]);
				admitted = caller;
				return new Response(null, { status: 204 }); // never sent: the request goes on to serve() below
			},
			// Without `resource`, the check would expect a token for the sign-in address instead of /mcp.
			{ resource: mcpResource(env.BETTER_AUTH_URL), requiredScopes: [REQUIRED_SCOPE] },
		);
		refusal = await guard(request);
	} catch (error) {
		// The message only: a whole error can hold more than a log should.
		console.error("/mcp: could not check the caller:", error instanceof Error ? error.message : "unknown error");
		return readableByBrowsers(refuse(503, "Sign-in could not be checked just now. Try again in a moment.", { "retry-after": "5" }));
	}
	// Called outside the try block, so a fault in the MCP server is not reported as a sign-in problem.
	return admitted ? serve(request, admitted) : readableByBrowsers(refusal);
}
