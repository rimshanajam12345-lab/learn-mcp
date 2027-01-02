import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { asConnector, CONNECTOR_ROLE, setConnectorPassword } from "../db/connector.ts";
import { DATABASES } from "../db/databases.ts";
import { withDatabase } from "../src/db/client.ts";
import { connectionStringFor } from "./target.ts";

// Gives the server's role a new random password on one database, and saves it only in
// a file that git ignores. It never shows the password.
//
// npm run db:connector                    the shared dev database: adds a line to .env, which npm run dev reads
// npm run db:connector -- retailer-dev    the same for the retailer's own dev database
// npm run db:connector -- retailer        a live database: writes hyperdrive.json, for this command:
//                                         npx cf hyperdrive create --body "$(cat hyperdrive.json)"
//
// Run it once for each database. A second run replaces the password, so a Hyperdrive
// config that was made with the old one can't connect until it is updated too.
async function main(): Promise<void> {
	const [target = "dev", ...rest] = parseArgs({ allowPositionals: true }).positionals;
	if (rest.length > 0) throw new Error("Give one database only.");
	const owner = connectionStringFor(target);
	const password = randomBytes(32).toString("base64url");
	const { use, binding } = DATABASES[target]!;
	const file = use === "dev" ? ".env" : "hyperdrive.json";
	const path = join(import.meta.dirname, "..", file);
	const before = existsSync(path) ? readFileSync(path, "utf8") : undefined;

	// 0600 lets only you read the file.
	if (use === "dev") {
		const name = `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`;
		if (before?.includes(`${name}=`)) throw new Error(`.env already has ${name}. Use it, or delete that line first.`);
		const kept = before && !before.endsWith("\n") ? `${before}\n` : (before ?? "");
		writeFileSync(path, `${kept}${name}="${asConnector(owner, password)}"\n`, { mode: 0o600 });
	} else {
		if (before !== undefined) throw new Error(`${file} already exists. Use it, or delete it first.`);
		writeFileSync(path, hyperdriveRequest(target, owner, password), { mode: 0o600 });
	}
	try {
		await withDatabase(owner, (db) => setConnectorPassword(db, password));
	} catch (error) {
		// The new password was never set, so put the file back as it was.
		if (before === undefined) rmSync(path);
		else writeFileSync(path, before);
		throw error;
	}
	console.log(`Database: ${target}`);
	console.log(`${CONNECTOR_ROLE} has a new password, saved in ${file}. Git ignores that file.`);
}

/** Hyperdrive keeps its own pool, so it gets Neon's direct address, not the pooled one. */
function hyperdriveRequest(target: string, owner: string, password: string): string {
	const url = new URL(owner);
	const request = {
		name: target === "step-07" ? "learn-mcp-step-07" : `learn-mcp-step-07-${target}`,
		origin: {
			scheme: "postgres",
			host: url.hostname,
			port: Number(url.port || 5432),
			database: decodeURIComponent(url.pathname.slice(1)),
			user: CONNECTOR_ROLE,
			password,
		},
		// Off: a cached answer can be a minute old, and the cache doesn't know which company
		// a transaction was set to, so it could hand one company another's rows.
		caching: { disabled: true },
	};
	return `${JSON.stringify(request, null, "\t")}\n`;
}

main().catch((error: Error) => {
	console.error(`Stopped: ${error.message}`);
	process.exitCode = 1;
});
