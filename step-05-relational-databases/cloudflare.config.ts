import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Where cf dev serves this step (the port is fixed in vite.config.ts).
const LOCAL_URL = "http://localhost:5205";
const DEPLOYED_URL = "https://learn-mcp-step-05.rimshaammar-mcp.workers.dev";

export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-05",
		// The newest date the pinned local runtime supports (this step was created 2026-12-28, UTC).
		// No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-24",
		entrypoint,
		env: {
			// Sign-in data only (users, sessions, companies) lives in D1; the business data is in Neon.
			// This step's own database (learn-mcp-step-05-auth), never shared with another step.
			DB: bindings.d1({ id: "e0105df3-6ab3-4e40-a6f8-aa3e49d0f005" }),
			// This server's public address. Tokens are issued by it and only for its /mcp.
			// "development" is what cf dev uses; a build or deploy gets the real address.
			BETTER_AUTH_URL: bindings.text<string>(mode === "development" ? LOCAL_URL : DEPLOYED_URL),
			// Signs cookies and encrypts the token-signing keys. The value is never in this
			// file: it comes from .dev.vars locally, and from a Worker secret once deployed.
			BETTER_AUTH_SECRET: bindings.secret(),
			// The Neon connection string for the business data. It holds a password, so it
			// is a secret too: the dev branch in .dev.vars, the step-05 branch once deployed.
			DATABASE_URL: bindings.secret(),
		},
	},
}));
