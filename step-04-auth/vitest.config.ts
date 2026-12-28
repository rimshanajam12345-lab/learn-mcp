import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

// Runs the tests inside the Workers runtime (workerd), reading the Worker's
// settings from cloudflare.config.ts, so tests see what production sees.
export default defineConfig(async () => ({
	plugins: [
		cloudflareTest({
			config: true,
			miniflare: {
				bindings: {
					// Test-only values, so the tests don't need (or use) anyone's .dev.vars.
					BETTER_AUTH_URL: "https://notes.example.com",
					BETTER_AUTH_SECRET: "test-only-secret-never-used-outside-vitest",
					// The real migration files, applied to an empty local D1 by the sign-in tests.
					TEST_MIGRATIONS: await readD1Migrations("./migrations"),
				},
			},
		}),
	],
}));
