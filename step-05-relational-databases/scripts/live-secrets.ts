import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectionStringFor } from "./target.ts";

// npm run secrets:file   writes the live Worker's two secrets to .env.live.json, for its first deploy:
//                        npm run deploy -- --secrets-file .env.live.json
// Git ignores the file. Delete it after the deploy: Cloudflare keeps the values, and
// a later deploy doesn't need them. It shows only the names, never a value.
const FILE = ".env.live.json";

try {
	// The Worker uses Neon's pooled address: the same one, with "-pooler" after the first part of the host.
	const url = new URL(connectionStringFor("step-05"));
	url.hostname = url.hostname.replace(/^([^.]+?)(-pooler)?\./, "$1-pooler.");

	const secrets = {
		DATABASE_URL: url.href,
		// New, and different from the local one. Make it once: a new value would lock
		// the token-signing keys that are already saved in D1.
		BETTER_AUTH_SECRET: randomBytes(32).toString("base64url"),
	};
	// "wx" refuses to replace a file that is already there, and 0600 lets only you read it.
	writeFileSync(join(import.meta.dirname, "..", FILE), JSON.stringify(secrets), { flag: "wx", mode: 0o600 });
	console.log(`Wrote ${Object.keys(secrets).join(" and ")} to ${FILE}. Delete it after the deploy.`);
} catch (error) {
	const { code, message } = error as NodeJS.ErrnoException;
	console.error(`Stopped: ${code === "EEXIST" ? `${FILE} already exists. Use it, or delete it first.` : message}`);
	process.exitCode = 1;
}
