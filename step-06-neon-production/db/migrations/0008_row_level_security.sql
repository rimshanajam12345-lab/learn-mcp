-- Row-level security: Postgres itself keeps the companies apart, also when a query forgets to.
--
-- The rule compares each row's company with app.tenant_id, which forTenant sets for one
-- transaction. The "true" gives NULL when nothing was set, and a comparison with NULL is
-- never true: with no company, no row can be seen or written.
--
-- USING      which rows a query may see, change or delete
-- WITH CHECK what a new or changed row must look like, so nobody can write into another company
-- FORCE      the table's owner obeys as well. On Neon the owner role has BYPASSRLS and still
--            skips the rule, which is one more reason why the server never connects as the owner.
--
-- No role is named, so the policy is for everybody. A later migration or script that touches
-- these rows must set the company first, as the seed does.
DO $$
DECLARE
	name regclass;
BEGIN
	FOREACH name IN ARRAY ARRAY[
		'customers', 'categories', 'products', 'orders', 'order_items',
		'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf', 'staging.products_2nf', 'staging.order_items_2nf'
	]::regclass[] LOOP
		EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', name);
		EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', name);
		EXECUTE format(
			'CREATE POLICY own_company_only ON %s USING (org_id = current_setting(''app.tenant_id'', true)) WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
			name
		);
		-- TRUNCATE empties a whole table and never looks at the policies, so nobody keeps that right.
		EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, stockroom_connector, CURRENT_USER', name);
	END LOOP;
END
$$;
