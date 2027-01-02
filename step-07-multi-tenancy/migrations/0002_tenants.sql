-- Which database holds each company's sales. The server reads this on every request.
-- It sits beside the companies themselves, so a company and its row are saved together.
CREATE TABLE tenants (
	-- No foreign key to organization, because this row is saved before the company is (see the
	-- first trigger below). A row without a company does nothing: nobody can be a member of it.
	org_id TEXT NOT NULL PRIMARY KEY,
	tier TEXT NOT NULL CHECK (tier IN ('shared', 'enterprise')),
	-- The name of a Hyperdrive binding in cloudflare.config.ts, never an address or a password.
	database_binding TEXT NOT NULL CHECK (database_binding GLOB 'HYPERDRIVE*'),
	-- HYPERDRIVE is the shared database, so an enterprise company can't be put there by mistake.
	CHECK ((tier = 'shared') = (database_binding = 'HYPERDRIVE'))
);

-- A dedicated database belongs to one company only.
CREATE UNIQUE INDEX tenants_one_company_per_dedicated_database ON tenants (database_binding) WHERE tier = 'enterprise';

-- A company can't be created without its row, whoever creates it.
CREATE TRIGGER organization_needs_tenant BEFORE INSERT ON organization
WHEN NOT EXISTS (SELECT 1 FROM tenants WHERE org_id = NEW.id)
BEGIN
	SELECT RAISE(ABORT, 'Save the company''s tenants row first, in the same transaction.');
END;

-- When a company is deleted, its row goes too. Its sales in Postgres are not touched.
CREATE TRIGGER organization_takes_tenant AFTER DELETE ON organization
BEGIN
	DELETE FROM tenants WHERE org_id = OLD.id;
END;
