-- Each company's own settings: one row for each company, and no row until an admin changes something.
-- The values a company starts with are in src/tenant/settings.ts.
CREATE TABLE company_settings (
	org_id text PRIMARY KEY,
	currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
	-- The month the company's financial year starts in: 1 is January.
	fiscal_year_start smallint NOT NULL CHECK (fiscal_year_start BETWEEN 1 AND 12),
	-- An order of this many US dollars or more counts as large. NULL when the company doesn't use it.
	sales_threshold numeric(12, 2) CHECK (sales_threshold > 0),
	updated_at timestamptz NOT NULL DEFAULT now(),
	updated_by text NOT NULL
);

-- The same rule as every other company table (see 0008_row_level_security.sql).
ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY own_company_only ON company_settings
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON company_settings FROM PUBLIC, stockroom_connector, CURRENT_USER;

-- No DELETE: settings are changed, never removed.
GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_connector;
