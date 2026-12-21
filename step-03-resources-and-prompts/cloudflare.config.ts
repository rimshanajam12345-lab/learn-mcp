import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-03",
		// The day this step was created, in UTC (a local date ahead of UTC is rejected).
		// No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-21",
		entrypoint,
		env: {
			// The notes live in Workers KV, which every copy of the Worker can read.
			// This step's own namespace (learn-mcp-step-03-notes), never an earlier step's.
			NOTES: bindings.kv({ id: "4c21c7594a4544f2b9c5c5b3852e4bbb" }),
		},
	},
});
