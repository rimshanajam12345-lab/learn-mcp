-- First normal form (1NF): each cell holds one value.
-- Broken by product_name, category, unit_price and quantity, which sometimes hold a list.
-- Fix: one row per product on an order. The price and the quantity can then be real numbers.
CREATE TABLE staging.sales_1nf (
	org_id         text          NOT NULL,
	order_number   text          NOT NULL,
	order_date     date          NOT NULL,
	customer_name  text          NOT NULL,
	customer_email text          NOT NULL,
	customer_city  text          NOT NULL,
	product_name   text          NOT NULL,
	category       text          NOT NULL,
	unit_price     numeric(10,2) NOT NULL,
	quantity       integer       NOT NULL,
	-- A row is now known by what it says, not by its place in the sheet.
	-- The key also stops the migration if one order lists a product twice.
	PRIMARY KEY (org_id, order_number, product_name)
);

-- unnest turns the lists into rows and keeps them in step: the second product gets the second price.
-- If one list were shorter, it would give NULL, and NOT NULL would stop the migration.
INSERT INTO staging.sales_1nf
SELECT s.org_id, s.order_number, s.order_date, s.customer_name, s.customer_email, s.customer_city,
	line.product_name, line.category, line.unit_price::numeric(10,2), line.quantity::integer
FROM staging.flat_sales AS s
CROSS JOIN LATERAL unnest(
	string_to_array(s.product_name, ', '),
	string_to_array(s.category, ', '),
	string_to_array(s.unit_price, ', '),
	string_to_array(s.quantity, ', ')
) AS line (product_name, category, unit_price, quantity);
