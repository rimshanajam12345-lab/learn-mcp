import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";

// cf builds and runs the Worker through Cloudflare's Vite plugin; tsc only type-checks.
export default defineConfig({
	plugins: [cloudflare()],
});
