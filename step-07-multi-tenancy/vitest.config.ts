import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

// Runs the tests inside the Workers runtime (workerd), reading the Worker's
// settings from cloudflare.config.ts, so tests see what production sees.
const signInMigrations = await readD1Migrations("./migrations");

export default defineConfig({
	plugins: [
		cloudflareTest(({ inject }) => ({
			config: true,
			miniflare: {
				bindings: {
					// Test-only values, so the tests don't need (or use) anyone's .dev.vars.
					BETTER_AUTH_URL: "https://sales.example.com",
					BETTER_AUTH_SECRET: "test-only-secret-never-used-outside-vitest",
					// The real migration files, applied to an empty local D1 by the sign-in tests.
					TEST_MIGRATIONS: signInMigrations,
				},
				// Two databases on the throwaway Postgres that test/postgres.ts starts for this run, as the connector role.
				hyperdrives: { HYPERDRIVE: inject("connectorUrl"), HYPERDRIVE_RETAILER: inject("dedicatedUrl") },
			},
		})),
	],
	// silent: the log line of each tool call is shown only when a test fails.
	// Many test files make whole databases of their own, which takes longer on a busy computer.
	test: { globalSetup: "./test/postgres.ts", testTimeout: 20_000, hookTimeout: 40_000, silent: "passed-only" },
});
