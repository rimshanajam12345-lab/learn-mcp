import { env } from "cloudflare:workers";
import { afterEach, describe, expect, inject, it, vi } from "vitest";
import { withDatabase } from "../src/db/client.ts";

afterEach(() => vi.restoreAllMocks());

describe("the Worker's connection to Postgres", () => {
	it("reaches this run's own Postgres 18, never the one in .dev.vars", async () => {
		expect(env.DATABASE_URL).toBe(inject("databaseUrl"));
		const { rows } = await withDatabase(env.DATABASE_URL, (db) =>
			db.query("SELECT current_database() AS name, current_setting('server_version_num')::int / 10000 AS version"),
		);
		expect(rows).toEqual([{ name: "stockroom_test", version: 18 }]);
	});

	it("sends values apart from the SQL, so text can't become a command", async () => {
		const text = "'; DROP TABLE customers; --";
		const { rows } = await withDatabase(env.DATABASE_URL, (db) => db.query("SELECT $1::text AS value", [text]));
		expect(rows).toEqual([{ value: text }]);
	});

	it("closes the connection after an answer and after an error", async () => {
		const pidOf = "SELECT pg_backend_pid() AS pid";
		const pids: number[] = [];
		await withDatabase(env.DATABASE_URL, async (db) => pids.push((await db.query(pidOf)).rows[0].pid));
		await expect(
			withDatabase(env.DATABASE_URL, async (db) => {
				pids.push((await db.query(pidOf)).rows[0].pid);
				await db.query("SELECT * FROM no_such_table");
			}),
		).rejects.toThrow("no_such_table");

		expect(pids).toHaveLength(2);
		await vi.waitFor(async () => {
			const open = await withDatabase(env.DATABASE_URL, (db) =>
				db.query("SELECT pid FROM pg_stat_activity WHERE pid = ANY($1::int[])", [pids]),
			);
			expect(open.rows).toEqual([]);
		});
	});

	it("logs a connection that drops while idle, instead of crashing the request", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const work = withDatabase(env.DATABASE_URL, async (db) => {
			const { pid } = (await db.query("SELECT pg_backend_pid() AS pid")).rows[0];
			await withDatabase(env.DATABASE_URL, (other) => other.query("SELECT pg_terminate_backend($1)", [pid]));
			await vi.waitFor(() => expect(log).toHaveBeenCalledWith("postgres: connection lost:", expect.any(String)));
			await db.query("SELECT 1");
		});
		await expect(work).rejects.toThrow(/terminating connection|not queryable/);
	});

	it("fails with an error, not a hang, when nothing answers", async () => {
		const nobody = new URL(env.DATABASE_URL);
		nobody.port = "1";
		await expect(withDatabase(nobody.href, (db) => db.query("SELECT 1"))).rejects.toThrow();
	});
});
