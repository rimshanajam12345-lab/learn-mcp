/** Every Neon database that holds company data. The scripts know them by these names. */
export type TenantDatabaseEntry = {
	/** "live" is what the deployed Worker uses, "dev" is what npm run dev uses. */
	use: "dev" | "live";
	/** The Worker's Hyperdrive binding for it in cloudflare.config.ts. */
	binding: string;
};

// A new dedicated database needs two lines here, or its migrations would be forgotten.
// Each name has its own git-ignored file, .env.<name>, with the owner's address.
export const DATABASES: Record<string, TenantDatabaseEntry> = {
	dev: { use: "dev", binding: "HYPERDRIVE" },
	"step-07": { use: "live", binding: "HYPERDRIVE" },
	"retailer-dev": { use: "dev", binding: "HYPERDRIVE_RETAILER" },
	retailer: { use: "live", binding: "HYPERDRIVE_RETAILER" },
};
