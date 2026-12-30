-- For create_order. Both stay empty for orders that came from the spreadsheet or the seed.
ALTER TABLE orders
	-- Sent with every new order. The same key again means the same order again, not a second one.
	ADD COLUMN order_key uuid,
	-- The user who recorded it. Users live in D1, so there is no foreign key.
	ADD COLUMN created_by text CHECK (created_by <> ''),
	-- The company is part of the key's rule, so one company can't find out which keys another used.
	-- Postgres lets any number of rows have no key.
	ADD CONSTRAINT orders_order_key UNIQUE (org_id, order_key);
