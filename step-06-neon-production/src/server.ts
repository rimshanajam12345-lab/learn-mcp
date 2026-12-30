import { McpServer } from "@modelcontextprotocol/server";
import type { Identity } from "./auth/identity.ts";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question.ts";
import { registerCompareDesigns } from "./tools/compare-designs.ts";
import { registerCreateOrder } from "./tools/create-order.ts";
import { registerDescribeSchema } from "./tools/describe-schema.ts";
import { registerGetSalesSummary } from "./tools/get-sales-summary.ts";
import { registerListCompanyMembers } from "./tools/list-company-members.ts";
import { registerListOrders } from "./tools/list-orders.ts";

/**
 * Builds a brand-new MCP server. createMcpHandler calls this once for every
 * request, so nothing one request does can leak into another: each request gets
 * its own server and its own registered tools, and both are thrown away after the
 * response. Never create the McpServer at module level, and never keep request
 * data in module scope: a Worker isolate serves many requests at once. The sales
 * themselves live in Neon Postgres (see db/company-data.ts).
 *
 * `identity` is who is calling: the user, company and role worked out for this
 * request (see auth/identity.ts). It is handed to each tool here, which is safe
 * only because this server is never shared between requests.
 */
export function createServer(identity: Identity): McpServer {
	const server = new McpServer(
		{ name: "learn-mcp-step-06", version: "0.6.0" },
		// Different callers get different answers, so no shared cache may keep them.
		// "private" is already the SDK's default; it is written out because it matters.
		{ cacheHints: { "tools/list": { ttlMs: 0, cacheScope: "private" } } },
	);

	// Read-only, and always inside the caller's own company.
	registerDescribeSchema(server, identity);
	registerListOrders(server, identity);
	registerGetSalesSummary(server, identity);
	registerAnswerBusinessQuestion(server, identity);
	registerCompareDesigns(server, identity);

	// Adds orders, also only inside the caller's own company. Any member may use it: recording
	// orders is everyday work for Stockroom's customers' staff.
	registerCreateOrder(server, identity);

	// Everyone sees this tool, but it refuses callers who are not company admins.
	registerListCompanyMembers(server, identity);

	return server;
}
