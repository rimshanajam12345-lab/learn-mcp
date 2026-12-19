import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Each Zod schema does three jobs: it is the TypeScript type, the runtime check
// of the arguments, and the JSON Schema the model reads in tools/list.
const GreetInput = z.object({
	name: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.describe("The name of the person to greet, for example \"Ayesha\"."),
});

const GreetOutput = z.object({
	greeting: z.string().describe("The greeting, ready to show to the user."),
});

export function registerGreet(server: McpServer): void {
	server.registerTool(
		"greet",
		{
			title: "Greet someone",
			description:
				"Say hello to a person by name. Use this when the user asks you to greet, welcome or say hello to someone. Returns one friendly sentence.",
			inputSchema: GreetInput,
			outputSchema: GreetOutput,
			annotations: {
				readOnlyHint: true, // changes nothing anywhere
				idempotentHint: true, // the same name always gives the same greeting
				openWorldHint: false, // talks to no outside system
			},
		},
		({ name }) => {
			const output = { greeting: `Hello, ${name}! It's great to meet you.` };
			return {
				content: [{ type: "text", text: output.greeting }],
				structuredContent: output,
			};
		},
	);
}
