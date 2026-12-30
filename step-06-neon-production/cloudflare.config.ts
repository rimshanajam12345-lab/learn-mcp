import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Where cf dev serves this step (the port is fixed in vite.config.ts).
const LOCAL_URL = "http://localhost:5206";
const DEPLOYED_URL = "https://learn-mcp-step-06.rimshaammar-mcp.workers.dev";

export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-06",
		// The newest date the pinned local runtime supports (this step was created 2026-12-30, UTC).
		// No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-24",
		entrypoint,
		env: {
			// Sign-in data only (users, sessions, companies) lives in D1; the business data is in Neon.
			// This step's own database (learn-mcp-step-06-auth), never shared with another step.
			DB: bindings.d1({ id: "ad2edfe9-ed1c-410d-bd76-71d9401d1f3d" }),
			// This server's public address. Tokens are issued by it and only for its /mcp.
			// "development" is what cf dev uses; a build or deploy gets the real address.
			BETTER_AUTH_URL: bindings.text<string>(mode === "development" ? LOCAL_URL : DEPLOYED_URL),
			// Signs cookies and encrypts the token-signing keys. The value is never in this
			// file: it comes from .dev.vars locally, and from a Worker secret once deployed.
			BETTER_AUTH_SECRET: bindings.secret(),
			// The business data in Neon, through Hyperdrive, which keeps connections open and shares
			// them between requests. Cloudflare holds the password, so none is needed here.
			// cf dev skips Hyperdrive and connects to the step-06-dev branch, with the address in .env.
			HYPERDRIVE: bindings.hyperdrive({ id: "985e343099a5442f86a9f61a977644a6" }),
		},
	},
}));
