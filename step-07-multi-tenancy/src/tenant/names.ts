import { Id, type TenantContext } from "./context.ts";

// Everything the server stores outside Postgres gets its name here, and every name starts
// with the company. Two companies can then never share an entry. Steps 11 to 15 use these too.

/** A key in Workers KV, such as org:<orgId>:settings. */
export function tenantKey(tenant: Pick<TenantContext, "orgId">, ...parts: string[]): string {
	// A ":" inside a part could make two different keys look the same, and no part at all would name the whole company.
	if (parts.length === 0 || !parts.every((part) => Id.safeParse(part).success)) {
		throw new Error("Each part of a key needs 1 to 128 letters, digits, - or _.");
	}
	return ["org", tenant.orgId, ...parts].join(":");
}

/** The name of one person's Durable Object in one company. The same person gets another one in another company. */
export function tenantObjectName(tenant: Pick<TenantContext, "orgId" | "userId">): string {
	return tenantKey(tenant, "user", tenant.userId);
}
