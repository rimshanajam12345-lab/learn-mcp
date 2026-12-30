import { beforeAll, describe, expect, it } from "vitest";
import { migrate } from "./auth.ts";
import { connect, mockClaude, newPerson } from "./connect.ts";
import { callTool } from "./mcp.ts";
import { demoSalesFor, secretSalesFor, useOwnDatabase } from "./sales.ts";

let demoToken: string;
let secretToken: string;

beforeAll(async () => {
	await migrate();
	mockClaude();
	const [one, two] = [await newPerson("one@example.com"), await newPerson("two@example.com")];
	await useOwnDatabase(async (db) => {
		await demoSalesFor(`personal-${one.id}`)(db);
		await secretSalesFor(db, `personal-${two.id}`);
	});
	demoToken = await connect(one);
	secretToken = await connect(two);
});

describe("the server keeps no state between requests", () => {
	it("answers 20 calls at once from two companies, each from its own data", async () => {
		// Fire all 20 at once, so they run at the same time in one isolate.
		const results = await Promise.all(
			Array.from({ length: 20 }, (_, i) => callTool("answer_business_question", { question: "average_order_value" }, i % 2 ? secretToken : demoToken)),
		);
		results.forEach((result, i) => {
			const [row] = result.structuredContent?.rows as { orders: number; revenue: number }[];
			expect(row).toMatchObject(i % 2 ? { orders: 1, revenue: 99999 } : { orders: 74, revenue: 12971.8 });
		});
	});
});
