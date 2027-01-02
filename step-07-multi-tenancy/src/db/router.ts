import { env } from "cloudflare:workers";
import { z } from "zod";

/** Where one company's data lives: a row of the tenants table in D1. */
export const TenantDatabase = z.object({
	tier: z.enum(["shared", "enterprise"]),
	/** The name of a Hyperdrive binding in cloudflare.config.ts. */
	database: z.string().startsWith("HYPERDRIVE"),
});
export type TenantDatabase = z.infer<typeof TenantDatabase>;

/**
 * Looks up a company's database, or gives null when there is no row for it or when the row
 * names a database this Worker isn't connected to.
 *
 * It never falls back to the shared database. That would quietly mix an enterprise company's
 * orders with everyone else's, and nobody would notice until much later.
 */
export async function findTenantDatabase(db: D1Database, orgId: string): Promise<TenantDatabase | null> {
	const row = await db.prepare("SELECT tier, database_binding AS database FROM tenants WHERE org_id = ?").bind(orgId).first();
	const parsed = TenantDatabase.safeParse(row);
	return parsed.success && hyperdrive(parsed.data.database) ? parsed.data : null;
}

/** The address of the company's own database. Throws rather than guess. */
export function connectionStringFor({ database }: Pick<TenantDatabase, "database">): string {
	const found = hyperdrive(database);
	if (!found) throw new Error("This company's database is not connected to the server.");
	return found.connectionString;
}

/** Looked up by name, so adding a dedicated database needs a binding and a row, but no new code. */
function hyperdrive(name: string): Hyperdrive | undefined {
	return (env as unknown as Record<string, Hyperdrive | undefined>)[name];
}
