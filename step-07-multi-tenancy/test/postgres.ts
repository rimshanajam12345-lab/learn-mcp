import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import type { TestProject } from "vitest/node";
import { asConnector, setConnectorPassword } from "../db/connector.ts";
import { readMigrations } from "../db/files.ts";
import { migrate } from "../db/migrate.ts";
import { withDatabase } from "../src/db/client.ts";

declare module "vitest" {
	interface ProvidedContext {
		/** As the owner, who makes the tables and the test data. */
		databaseUrl: string;
		/** The same database as the role the Worker uses. */
		connectorUrl: string;
		/** The dedicated database of one enterprise company, as the connector role. */
		dedicatedUrl: string;
	}
}

/** Asks the computer for a port nobody is using, so two test runs never collide. */
function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer().once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address() as AddressInfo;
			server.close(() => resolve(port));
		});
	});
}

/**
 * Runs once before all the tests, in Node: starts a real, empty Postgres that
 * belongs to this run, applies the real migrations, and deletes it all at the end.
 * It never reads .dev.vars or an .env file, so it can't touch a Neon branch.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
	const folder = await mkdtemp(join(tmpdir(), "learn-mcp-test-"));
	const password = randomBytes(16).toString("hex");
	const port = await freePort();
	const log: string[] = [];
	const postgres = new EmbeddedPostgres({
		databaseDir: join(folder, "data"),
		port,
		password,
		persistent: false,
		// One built-in locale, so text sorts the same way on every computer.
		initdbFlags: ["--encoding=UTF8", "--locale-provider=builtin", "--locale=C.UTF-8"],
		// Reachable from this computer only. fsync=off is faster, and safe for data we throw away.
		postgresFlags: ["-c", "listen_addresses=127.0.0.1", "-c", "unix_socket_directories=", "-c", "fsync=off"],
		onLog: (message) => log.push(String(message)),
		onError: (message) => log.push(String(message)),
	});
	const stop = async (): Promise<void> => {
		await postgres.stop();
		await rm(folder, { recursive: true, force: true });
	};

	try {
		await postgres.initialise();
		await postgres.start();
		const address = (name: string): string => `postgresql://postgres:${password}@127.0.0.1:${port}/${name}`;
		// Postgres copies a database only while nobody is connected to it, so the tests
		// share stockroom_test, and stockroom_template is left alone to make copies from.
		for (const name of ["stockroom_template", "stockroom_test", "stockroom_dedicated"]) {
			await postgres.createDatabase(name);
			await migrate(address(name), readMigrations());
		}
		const databaseUrl = address("stockroom_test");
		await withDatabase(databaseUrl, (db) => setConnectorPassword(db, password));
		project.provide("databaseUrl", databaseUrl);
		project.provide("connectorUrl", asConnector(databaseUrl, password));
		project.provide("dedicatedUrl", asConnector(address("stockroom_dedicated"), password));
	} catch (error) {
		await stop();
		throw new Error(`The test Postgres did not start.\n${log.join("")}`, { cause: error });
	}
	return stop;
}
