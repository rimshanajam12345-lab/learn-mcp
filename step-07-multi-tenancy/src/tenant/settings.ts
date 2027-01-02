import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "../db/for-tenant.ts";
import type { TenantContext } from "./context.ts";
import { tenantKey } from "./names.ts";

const currencies = new Set(Intl.supportedValuesOf("currency"));

export const CompanySettings = z.object({
	currency: z
		.string()
		.regex(/^[A-Z]{3}$/)
		.refine((code) => currencies.has(code), "Use a real currency code, such as USD or PKR.")
		.describe("The currency the company works in, as a three-letter code such as USD or PKR. It converts nothing: sales are saved and shown in US dollars."),
	fiscal_year_start: z.number().int().min(1).max(12).describe("The month the company's financial year starts in, from 1 (January) to 12 (December)."),
	sales_threshold: z
		.number()
		.min(0.01)
		.max(1_000_000_000)
		.multipleOf(0.01)
		.nullable()
		.describe("An order with a total of this many US dollars or more counts as large. null when the company doesn't use this."),
});
export type CompanySettings = z.infer<typeof CompanySettings>;

/** What a company has until an admin changes something. */
export const DEFAULTS: CompanySettings = { currency: "USD", fiscal_year_start: 1, sales_threshold: null };

// A change deletes the copy in KV. This limit is for the rare case where that isn't enough: a request
// that read the old settings just before the change can save them again just after it.
const MAX_AGE_SECONDS = 300;

const COLUMNS = "currency, fiscal_year_start, sales_threshold::float8 AS sales_threshold";

/**
 * The company's settings: from the copy in KV when there is one, and otherwise from the company's
 * database. The copy can be a few minutes old, so never use it to decide who may do what.
 */
export async function readSettings(tenant: TenantContext): Promise<CompanySettings> {
	const key = tenantKey(tenant, "settings");
	// KV only saves time. When it fails, or holds something unexpected, the database still has the answer.
	const copy = CompanySettings.safeParse(await env.SETTINGS.get(key, "json").catch(() => null));
	if (copy.success) return copy.data;

	const [row] = await forTenant(tenant, (db) => db.query<CompanySettings>(`SELECT ${COLUMNS} FROM company_settings WHERE org_id = $1`));
	const settings = row ?? DEFAULTS;
	await env.SETTINGS.put(key, JSON.stringify(settings), { expirationTtl: MAX_AGE_SECONDS }).catch(() => logCacheProblem(tenant));
	return settings;
}

/** Saves the settings that are given, keeps the others, and deletes the copy in KV. */
export async function saveSettings(tenant: TenantContext, changes: Partial<CompanySettings>): Promise<CompanySettings> {
	const first = { ...DEFAULTS, ...changes }; // used when the company has no row yet
	const [saved] = await forTenant(
		tenant,
		(db) =>
			db.query<CompanySettings>(
				`INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold, updated_by) VALUES ($1, $2, $3, $4, $5)
				 ON CONFLICT (org_id) DO UPDATE SET
					currency = CASE WHEN $6 THEN excluded.currency ELSE company_settings.currency END,
					fiscal_year_start = CASE WHEN $7 THEN excluded.fiscal_year_start ELSE company_settings.fiscal_year_start END,
					sales_threshold = CASE WHEN $8 THEN excluded.sales_threshold ELSE company_settings.sales_threshold END,
					updated_at = now(), updated_by = excluded.updated_by
				 WHERE company_settings.org_id = $1
				 RETURNING ${COLUMNS}`,
				first.currency,
				first.fiscal_year_start,
				first.sales_threshold,
				tenant.userId,
				changes.currency !== undefined,
				changes.fiscal_year_start !== undefined,
				changes.sales_threshold !== undefined,
			),
		"write",
	);
	// The settings are saved by now, so a problem with the copy must not look like a failed change.
	await env.SETTINGS.delete(tenantKey(tenant, "settings")).catch(() => logCacheProblem(tenant));
	return saved!;
}

function logCacheProblem({ orgId, requestId }: TenantContext): void {
	console.error({ event: "settings_cache_problem", orgId, requestId });
}
