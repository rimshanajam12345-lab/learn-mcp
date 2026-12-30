-- The role the server uses. It can read the sales tables and add orders, and nothing else.
-- The owner role keeps running the migrations and the seed.
--
-- Made here with SQL, not in the Neon console: a role from the console joins neon_superuser
-- and gets BYPASSRLS, which would skip every row-level security policy.
-- It has no password yet, so nobody can sign in as it: npm run db:connector sets one.
DO $$
BEGIN
	-- Roles belong to the whole Postgres server, not to one database, so it may be here already.
	IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
		CREATE ROLE stockroom_connector LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
	END IF;
	-- One made in the console by mistake would pass the check above, so stop here instead of trusting it.
	IF EXISTS (
		SELECT FROM pg_roles WHERE rolname = 'stockroom_connector'
			AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)
	) OR EXISTS (SELECT FROM pg_auth_members WHERE member = 'stockroom_connector'::regrole) THEN
		RAISE EXCEPTION 'stockroom_connector has more rights than it should. Delete that role, then run this again.';
	END IF;
END
$$;

-- Nobody but the owner may add tables. New Postgres databases start this way, older ones don't.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- USAGE lets a role reach what is in a schema. It gives no right to any table.
GRANT USAGE ON SCHEMA public, staging TO stockroom_connector;

-- Table by table, so a table added later stays closed until a migration opens it.
-- The other staging tables and schema_migrations are not here: no tool reads them.
GRANT SELECT ON customers, categories, products, orders, order_items, staging.flat_sales TO stockroom_connector;

-- For create_order. No UPDATE, DELETE or TRUNCATE: no tool changes or removes a sale.
GRANT INSERT ON orders, order_items TO stockroom_connector;
