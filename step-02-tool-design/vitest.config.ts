import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

// Runs the tests inside the Workers runtime (workerd), reading the Worker's
// settings from cloudflare.config.ts, so tests see what production sees.
export default defineConfig({
	plugins: [cloudflareTest({ config: true })],
});
