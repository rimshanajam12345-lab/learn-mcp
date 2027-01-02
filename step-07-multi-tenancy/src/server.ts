import { McpServer } from "@modelcontextprotocol/server";
import type { TenantContext } from "./tenant/context.ts";
import { registerAnswerBusinessQuestion } from "./tools/answer-business-question.ts";
import { registerChangeMemberRole } from "./tools/change-member-role.ts";
import { registerCompareDesigns } from "./tools/compare-designs.ts";
import { registerCreateOrder } from "./tools/create-order.ts";
import { registerDescribeSchema } from "./tools/describe-schema.ts";
import { registerGetCompanySettings } from "./tools/get-company-settings.ts";
import { registerGetSalesSummary } from "./tools/get-sales-summary.ts";
import { registerInviteMember } from "./tools/invite-member.ts";
import { registerListCompanyMembers } from "./tools/list-company-members.ts";
import { registerListMyCompanies } from "./tools/list-my-companies.ts";
import { registerListOrders } from "./tools/list-orders.ts";
import { registerRemoveMember } from "./tools/remove-member.ts";
import { registerUpdateCompanySettings } from "./tools/update-company-settings.ts";

/**
 * Builds a brand-new MCP server. createMcpHandler calls this once for every
 * request, so nothing one request does can leak into another: each request gets
 * its own server and its own registered tools, and both are thrown away after the
 * response. Never create the McpServer at module level, and never keep request
 * data in module scope: a Worker isolate serves many requests at once. The sales
 * themselves live in Neon Postgres (see db/for-tenant.ts).
 *
 * `tenant` is who is calling, and for which company, worked out once for this
 * request (see tenant/context.ts). It is handed to each tool here, which is safe
 * only because this server is never shared between requests.
 */
export function createServer(tenant: TenantContext): McpServer {
	const server = new McpServer(
		{ name: "learn-mcp-step-07", version: "0.7.0" },
		// Different callers get different answers, so no shared cache may keep them.
		// "private" is already the SDK's default; it is written out because it matters.
		{ cacheHints: { "tools/list": { ttlMs: 0, cacheScope: "private" } } },
	);

	// Read-only, and always inside the caller's own company.
	registerDescribeSchema(server, tenant);
	registerListOrders(server, tenant);
	registerGetSalesSummary(server, tenant);
	registerAnswerBusinessQuestion(server, tenant);
	registerCompareDesigns(server, tenant);

	// Adds orders, also only inside the caller's own company. Any member may use it: recording
	// orders is everyday work for Stockroom's customers' staff.
	registerCreateOrder(server, tenant);

	// For every member: which companies they are in, and how this one is set up.
	registerListMyCompanies(server, tenant);
	registerGetCompanySettings(server, tenant);

	// Everyone sees these tools, but each one refuses callers who are not company admins.
	registerUpdateCompanySettings(server, tenant);
	registerListCompanyMembers(server, tenant);
	registerInviteMember(server, tenant);
	registerChangeMemberRole(server, tenant);
	registerRemoveMember(server, tenant);

	return server;
}
