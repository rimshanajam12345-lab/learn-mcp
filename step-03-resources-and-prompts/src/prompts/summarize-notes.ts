import type { GetPromptResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Prompt arguments arrive as strings, and this one is pasted into the message
// text, so keep it short and single-line.
const SummarizeNotesArgs = z.object({
	tag: z
		.string()
		.trim()
		.max(50)
		.regex(/^[^\r\n]*$/, "Use a single line.")
		.optional()
		.describe('Optional topic keyword, such as "Ali Traders" or "stock". Only notes whose title or text mention it are summarized. Leave empty for all notes.'),
});

/** The instructions the prompt puts in the conversation. It reads no data itself: the model uses the tools and resources. */
export function summarizeNotesText(tag?: string): string {
	const scope =
		tag === undefined || tag === ""
			? "all of my saved notes"
			: `my saved notes about "${tag}" (only notes whose title or text mention "${tag}", ignoring case)`;
	return [
		`Summarize ${scope} from my notes server (this connector), not from your built-in memory or this conversation.`,
		"",
		"1. Call list_notes. If the result has a nextCursor, call list_notes again with it until there are no more pages.",
		"2. Read each note you need with get_note, or from its note://{id} resource if one is already attached. Titles alone are not enough to filter by topic.",
		"3. Write a short summary grouped by theme. Then list any action items with their dates or people, and mention each note's title so I can find it.",
		"",
		"If there are no notes, or none match, say so plainly and don't invent any. Don't create, change or delete notes while doing this.",
	].join("\n");
}

export function registerSummarizeNotes(server: McpServer): void {
	server.registerPrompt(
		"summarize_notes",
		{
			title: "Summarize my notes",
			description:
				"Summarize the notes saved on this notes server, optionally only those about one topic keyword. The assistant reads them with the notes tools and resources.",
			argsSchema: SummarizeNotesArgs,
		},
		({ tag }): GetPromptResult => ({
			description: tag ? `Summarize my notes about "${tag}"` : "Summarize all my notes",
			messages: [{ role: "user", content: { type: "text", text: summarizeNotesText(tag) } }],
		}),
	);
}
