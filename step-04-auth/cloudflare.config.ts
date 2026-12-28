import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Where cf dev serves this step (the port is fixed in vite.config.ts).
const LOCAL_URL = "http://localhost:5204";
const DEPLOYED_URL = "https://learn-mcp-step-04.rimshaammar-mcp.workers.dev";

export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-04",
		// The day this step was created, in UTC (a local date ahead of UTC is rejected).
		// No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-23",
		entrypoint,
		env: {
			// The notes live in Workers KV, which every copy of the Worker can read.
			// This step's own namespace (learn-mcp-step-04-notes), never an earlier step's.
			NOTES: bindings.kv({ id: "c398651fec914c758574398d5bb22bc9" }),
			// Sign-in data only (users, sessions, companies) lives in D1; the notes stay in KV.
			// This step's own database (learn-mcp-step-04-auth), never shared with another step.
			DB: bindings.d1({ id: "c3b071e6-ed0d-4820-a34e-e34ec4eb7c23" }),
			// This server's public address. Tokens are issued by it and only for its /mcp.
			// "development" is what cf dev uses; a build or deploy gets the real address.
			BETTER_AUTH_URL: bindings.text<string>(mode === "development" ? LOCAL_URL : DEPLOYED_URL),
			// Signs cookies and encrypts the token-signing keys. The value is never in this
			// file: it comes from .dev.vars locally, and from a Worker secret once deployed.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
}));
