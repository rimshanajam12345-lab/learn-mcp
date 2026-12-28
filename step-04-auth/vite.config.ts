import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";

// cf builds and runs the Worker through Cloudflare's Vite plugin; tsc only type-checks.
export default defineConfig({
	plugins: [cloudflare()],
	// Sign-in only works at the exact local address in cloudflare.config.ts, so this
	// step has its own port and stops with an error if something else is using it.
	server: { port: 5204, strictPort: true },
});
