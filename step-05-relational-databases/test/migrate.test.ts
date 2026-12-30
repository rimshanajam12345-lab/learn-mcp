import { describe, expect, it } from "vitest";
import { migrate, migrationStatus, type Migration } from "../db/migrate.ts";
import { withDatabase } from "../src/db/client.ts";
import { emptyDatabase } from "./database.ts";

const colours: Migration = { name: "0001_colours.sql", sql: "CREATE TABLE colours (id int PRIMARY KEY, name text NOT NULL);" };
const red: Migration = { name: "0002_red.sql", sql: "INSERT INTO colours VALUES (1, 'red');" };

const names = (url: string) => withDatabase(url, async (db) => (await db.query("SELECT name FROM colours ORDER BY id")).rows.map((r) => r.name));

describe("the migration runner", () => {
	it("runs files in number order, and each one only once", async () => {
		const url = await emptyDatabase();
		expect(await migrate(url, [red, colours])).toEqual([colours.name, red.name]);
		expect(await migrate(url, [red, colours])).toEqual([]);
		expect(await names(url)).toEqual(["red"]);
	});

	it("shows what is waiting without changing the database", async () => {
		const url = await emptyDatabase();
		expect(await migrationStatus(url, [colours])).toEqual({ applied: [], pending: [colours.name] });
		const { rows } = await withDatabase(url, (db) => db.query("SELECT to_regclass('public.schema_migrations') AS history"));
		expect(rows).toEqual([{ history: null }]);

		await migrate(url, [colours]);
		expect(await migrationStatus(url, [colours, red])).toEqual({ applied: [colours.name], pending: [red.name] });
	});

	it("undoes all of a file that fails halfway, and keeps the files before it", async () => {
		const url = await emptyDatabase();
		const broken = { name: "0002_broken.sql", sql: "INSERT INTO colours VALUES (1, 'red'); INSERT INTO colours VALUES (1, 'blue');" };
		await expect(migrate(url, [colours, broken])).rejects.toThrow("0002_broken.sql failed and was undone");
		expect(await names(url)).toEqual([]);
		expect(await migrate(url, [colours, red])).toEqual([red.name]);
	});

	it("runs each file once when two runs start together", async () => {
		const url = await emptyDatabase();
		const runs = await Promise.all([migrate(url, [colours, red]), migrate(url, [colours, red])]);
		expect(runs.map((ran) => ran.length).sort()).toEqual([0, 2]);
		expect(await names(url)).toEqual(["red"]);
	});

	it("refuses a history that no longer matches the files", async () => {
		const url = await emptyDatabase();
		await migrate(url, [colours, red]);
		await expect(migrate(url, [colours, { ...red, sql: `${red.sql} -- changed` }])).rejects.toThrow("edited after it ran");
		await expect(migrate(url, [colours])).rejects.toThrow("its file is missing");
	});

	it("refuses a new file numbered below one that already ran", async () => {
		const url = await emptyDatabase();
		const later = { ...colours, name: "0002_colours.sql" };
		await migrate(url, [later]);
		await expect(migrate(url, [later, { name: "0001_late.sql", sql: "SELECT 1;" }])).rejects.toThrow("Give it a higher number");
	});

	it("refuses bad names, repeated numbers and files that commit by themselves", async () => {
		const url = "postgresql://nobody@127.0.0.1:1/none"; // refused before connecting
		await expect(migrate(url, [{ ...red, name: "red.sql" }])).rejects.toThrow("name migration files like");
		await expect(migrate(url, [red, { ...red, name: "0002_again.sql" }])).rejects.toThrow("two files use the number 0002");
		await expect(migrate(url, [{ ...red, sql: "SELECT 1;\nCOMMIT;" }])).rejects.toThrow("remove COMMIT");
	});

	it("refuses Neon's pooled address", async () => {
		await expect(migrate("postgresql://u:p@ep-x-pooler.example.com/db", [])).rejects.toThrow("pooled address");
	});
});
