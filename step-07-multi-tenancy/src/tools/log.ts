import type { CallToolResult } from "@modelcontextprotocol/server";
import type { TenantContext } from "../tenant/context.ts";

/**
 * Wraps a tool so that each call writes one log line: who called, for which company, from
 * which app, and how it went. It never holds the input, the answer or the token, because logs
 * are read by people who may not see a company's data.
 *
 * A call whose input doesn't fit the schema is refused by the MCP library before it gets here,
 * so it writes no line.
 */
export function logged<Args extends unknown[], Result extends CallToolResult>(
	tenant: TenantContext,
	tool: string,
	run: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result> {
	return async (...args) => {
		const started = Date.now();
		let outcome: "ok" | "tool_error" | "crashed" = "crashed";
		try {
			const result = await run(...args);
			outcome = result.isError ? "tool_error" : "ok";
			return result;
		} finally {
			const { requestId, orgId, userId, app } = tenant;
			console.log({ event: "tool_call", requestId, orgId, userId, app, tool, outcome, ms: Date.now() - started });
		}
	};
}
