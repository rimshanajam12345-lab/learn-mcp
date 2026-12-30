import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/server";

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

/** A tool error the model can read and act on: what went wrong and what to do next. */
export function toolError(text: string): CallToolResult {
	return { isError: true, content: [{ type: "text", text }] };
}

/** Says what is wrong with a period that ends before it starts, or gives null. */
export function backwardsPeriod({ from, to }: { from?: string; to?: string }): string | null {
	return from && to && from > to ? `from (${from}) is after to (${to}). Swap the two dates and try again.` : null;
}

/**
 * For a failure in Postgres itself. The model gets a plain message with a next step;
 * the real error goes to the Worker's logs for the developer, not into the conversation.
 */
export function databaseUnavailable(tool: string, error: unknown): CallToolResult {
	console.error(`${tool}: Postgres error`, error);
	return toolError("The sales database could not be reached just now. Wait a moment and try again. Don't guess the answer.");
}
