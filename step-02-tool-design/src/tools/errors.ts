import type { CallToolResult } from "@modelcontextprotocol/server";

/** A tool error the model can read and act on: what went wrong and what to do next. */
export function toolError(text: string): CallToolResult {
	return { isError: true, content: [{ type: "text", text }] };
}

/**
 * For a failure in Workers KV itself (a network fault, or the free plan's daily
 * write limit). The model gets a plain message with a next step; the real error
 * goes to the Worker's logs for the developer, not into the conversation.
 */
export function storeUnavailable(tool: string, error: unknown, extraHint = ""): CallToolResult {
	console.error(`${tool}: notes store error`, error);
	return toolError(`The notes store could not be reached just now. Wait a moment and try again.${extraHint}`);
}
