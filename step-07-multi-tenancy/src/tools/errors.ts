import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/server";
import type { TenantContext } from "../tenant/context.ts";

/** For a tool that only looks things up in our own data. */
export const READ_ONLY: ToolAnnotations = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
};

/** For a tool that adds something to our own data, and never changes or removes what is there. */
export const ADDS_ONLY: ToolAnnotations = {
	readOnlyHint: false,
	destructiveHint: false,
	// Sending the same call again adds nothing more, because of the order key.
	idempotentHint: true,
	openWorldHint: false,
};

/** For a tool that replaces or removes something, where the same call twice changes nothing more. */
export const CHANGES: ToolAnnotations = {
	readOnlyHint: false,
	destructiveHint: true,
	idempotentHint: true,
	openWorldHint: false,
};

/** The answer to a member who calls a tool for admins. */
export function adminsOnly(action: string): CallToolResult {
	return toolError(`403 Forbidden: only company admins can ${action}. This connection is signed in as a member. Don't try again; tell the user to ask a company admin.`);
}

/** A tool error the model can read and act on: what went wrong and what to do next. */
export function toolError(text: string): CallToolResult {
	return { isError: true, content: [{ type: "text", text }] };
}

/** Says what is wrong with a period that ends before it starts, or gives null. */
export function backwardsPeriod({ from, to }: { from?: string; to?: string }): string | null {
	return from && to && from > to ? `from (${from}) is after to (${to}). Swap the two dates and try again.` : null;
}

/**
 * Logs a database failure without anybody's data. A Postgres error can quote a whole row
 * ("Failing row contains ..."), so only its code and the names of the table and rule are kept, with the company and the request.
 */
export function logDatabaseError({ orgId, requestId }: TenantContext, tool: string, error: unknown): void {
	const { code, table, constraint, message } = error as { code?: string; table?: string; constraint?: string; message?: string };
	const fromPostgres = /^[0-9A-Z]{5}$/.test(code ?? "");
	console.error(`${tool}: database error`, { orgId, requestId, ...(fromPostgres ? { code, table, constraint } : { message }) });
}

/**
 * For a failure in Postgres itself. The model gets a plain message with a next step;
 * what happened goes to the Worker's logs for the developer, not into the conversation.
 */
export function databaseUnavailable(tenant: TenantContext, tool: string, error: unknown): CallToolResult {
	logDatabaseError(tenant, tool, error);
	return toolError("The sales database could not be reached just now. Wait a moment and try again. Don't guess the answer.");
}
