import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const GetTimeInput = z.object({
	timezone: z
		.string()
		.trim()
		.min(1)
		.max(64)
		.optional()
		.describe(
			"An IANA timezone name such as \"Asia/Karachi\", \"Europe/London\" or \"America/New_York\". Leave it out for UTC.",
		),
});

const GetTimeOutput = z.object({
	timezone: z.string().describe("The IANA timezone the time is shown in."),
	localTime: z.string().describe("Date and 24-hour time in that timezone, as YYYY-MM-DD HH:mm:ss."),
	utcOffset: z.string().describe("The timezone's offset from UTC at this moment, for example GMT+05:00."),
	iso: z.string().describe("The same instant in UTC, in ISO 8601."),
});

/** Formats one instant in a timezone. Throws RangeError for an unknown timezone. */
function describeTime(now: Date, timeZone: string): z.infer<typeof GetTimeOutput> {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hourCycle: "h23",
		timeZoneName: "longOffset",
	}).formatToParts(now);
	const part = (type: Intl.DateTimeFormatPartTypes): string =>
		parts.find((p) => p.type === type)?.value ?? "";

	return {
		timezone: timeZone,
		localTime: `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}:${part("second")}`,
		utcOffset: part("timeZoneName"),
		iso: now.toISOString(),
	};
}

export function registerGetTime(server: McpServer): void {
	server.registerTool(
		"get_time",
		{
			title: "Get the current time",
			description:
				"Get the current date and time, in UTC or in a given IANA timezone. Use this whenever the user asks what time or date it is, anywhere. For a city, pass its IANA timezone (for Lahore, \"Asia/Karachi\").",
			inputSchema: GetTimeInput,
			outputSchema: GetTimeOutput,
			annotations: {
				readOnlyHint: true,
				idempotentHint: false, // the answer changes every second
				openWorldHint: false,
			},
		},
		({ timezone }) => {
			const timeZone = timezone ?? "UTC";
			try {
				const output = describeTime(new Date(), timeZone);
				return {
					content: [
						{ type: "text", text: `It is ${output.localTime} in ${output.timezone} (${output.utcOffset}).` },
					],
					structuredContent: output,
				};
			} catch (error) {
				if (!(error instanceof RangeError)) throw error;
				// A clear, recoverable error: the model can fix the argument and call again.
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `"${timeZone}" is not an IANA timezone. Use a name like "Asia/Karachi" or "Europe/London", or leave timezone out for UTC.`,
						},
					],
				};
			}
		},
	);
}
