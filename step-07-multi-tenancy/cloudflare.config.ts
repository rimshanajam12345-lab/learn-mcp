import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Where cf dev serves this step (the port is fixed in vite.config.ts).
const LOCAL_URL = "http://localhost:5207";
const DEPLOYED_URL = "https://learn-mcp-step-07.rimshaammar-mcp.workers.dev";

export default defineConfig(({ mode }) => ({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-07",
		// The newest date the pinned local runtime supports (this step was created 2027-01-01, UTC).
		// No nodejs_compat flag: Node.js compatibility is on by default from 2026-08-04.
		compatibilityDate: "2026-12-24",
		entrypoint,
		env: {
			// Sign-in data only (users, sessions, companies) lives in D1; the business data is in Neon.
			// This step's own database (learn-mcp-step-07-auth), never shared with another step.
			DB: bindings.d1({ id: "40afc3b1-ab8d-4572-99b6-d30db6b69b07" }),
			// This server's public address. Tokens are issued by it and only for its /mcp.
			// "development" is what cf dev uses; a build or deploy gets the real address.
			BETTER_AUTH_URL: bindings.text<string>(mode === "development" ? LOCAL_URL : DEPLOYED_URL),
			// Signs cookies and encrypts the token-signing keys. The value is never in this
			// file: it comes from .dev.vars locally, and from a Worker secret once deployed.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Copies of each company's settings, under org:<orgId>:settings. The settings themselves are in
			// Neon. Locally this is a store on your own computer, not this namespace.
			SETTINGS: bindings.kv({ id: "70a608ec95fd4d53bfb0fc3862396d69" }),
			// The business data in Neon, through Hyperdrive, which keeps connections open and shares
			// them between requests. Cloudflare holds the password, so none is needed here.
			// cf dev skips Hyperdrive and connects to the step-07-dev branch, with the address in .env.
			HYPERDRIVE: bindings.hyperdrive({ id: "1be7fadd0cc745828a507cb74613a87a" }),
			// The big retailer's own database, in its own Neon project. Only a company whose tenants row
			// names this binding is sent here (src/db/router.ts). Locally it is that project's dev branch.
			HYPERDRIVE_RETAILER: bindings.hyperdrive({ id: "f4a2beb7eeac44d992711a12e0373ea7" }),
		},
	},
}));
