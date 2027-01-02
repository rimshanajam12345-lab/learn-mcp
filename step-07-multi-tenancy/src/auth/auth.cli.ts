// Only for `npm run auth:generate`, which writes the SQL for the sign-in tables.
// The CLI runs in Node and can't open a D1 binding, so it gets an empty in-memory
// SQLite database (D1 is SQLite too). The Worker never imports this file.
import { DatabaseSync } from "node:sqlite";
import { buildAuth } from "./auth.ts";

export const auth = buildAuth({
	database: new DatabaseSync(":memory:"),
	db: undefined as unknown as D1Database, // only used while someone signs in, which never happens here
	baseURL: "http://localhost:5207",
	secret: "schema-generation-only-not-a-real-secret",
});
