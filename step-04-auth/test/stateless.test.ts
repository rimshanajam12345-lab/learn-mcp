import { beforeAll, describe, expect, it } from "vitest";
import { migrate } from "./auth.ts";
import { connectedToken } from "./connect.ts";
import { callTool, useToken } from "./mcp.ts";

beforeAll(async () => {
	await migrate();
	useToken(await connectedToken("stateless@example.com"));
});

describe("the server keeps no state between requests", () => {
	it("answers 20 concurrent create_note calls, each with its own note", async () => {
		// Zero-padded so no title is part of another ("Note 1" is inside "Note 10").
		const titles = Array.from({ length: 20 }, (_, i) => `Note ${String(i + 1).padStart(2, "0")}`);

		// Fire all 20 at once, so they run at the same time in one isolate.
		const results = await Promise.all(
			titles.map((title) => callTool("create_note", { title, body: `Body of ${title}` })),
		);

		const ids = new Set<string>();
		results.forEach((result, i) => {
			const ownTitle = titles[i]!;
			expect(result.isError).toBeFalsy();
			expect(result.structuredContent?.title).toBe(ownTitle);
			expect(result.structuredContent?.body).toBe(`Body of ${ownTitle}`);
			expect(result.content[0]?.text).toContain(ownTitle);
			ids.add(String(result.structuredContent?.id));
		});
		expect(ids.size).toBe(20); // every call made its own note
	});
});
