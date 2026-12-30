-- Second normal form (2NF): every other column depends on the whole key, not on part of it.
-- The key of sales_1nf is the order and the product together (inside one company).
-- Broken by order_date and the customer_ columns (they depend on the order alone)
-- and by category (it depends on the product alone).
-- Fix: a table for each part of the key, and one for the facts that need both.
CREATE TABLE staging.orders_2nf (
	org_id         text NOT NULL,
	order_number   text NOT NULL,
	order_date     date NOT NULL,
	customer_name  text NOT NULL,
	customer_email text NOT NULL,
	customer_city  text NOT NULL,
	PRIMARY KEY (org_id, order_number)
);

CREATE TABLE staging.products_2nf (
	org_id        text          NOT NULL,
	product_name  text          NOT NULL,
	category      text          NOT NULL,
	current_price numeric(10,2) NOT NULL, -- today's catalog price, a fact about the product
	PRIMARY KEY (org_id, product_name)
);

CREATE TABLE staging.order_items_2nf (
	org_id       text          NOT NULL,
	order_number text          NOT NULL,
	product_name text          NOT NULL,
	unit_price   numeric(10,2) NOT NULL, -- the price on the day: it needs the order and the product
	quantity     integer       NOT NULL,
	PRIMARY KEY (org_id, order_number, product_name)
);

-- DISTINCT folds an order's repeated rows into one. If two rows of an order disagreed,
-- both would stay, and the primary key would stop the migration.
INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_number, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

-- DISTINCT ON keeps the first row of each product, here its newest sale.
-- The sheet has no price list, so the newest price charged becomes the catalog price.
INSERT INTO staging.products_2nf
SELECT DISTINCT ON (org_id, product_name) org_id, product_name, category, unit_price
FROM staging.sales_1nf
ORDER BY org_id, product_name, order_date DESC, order_number DESC;

INSERT INTO staging.order_items_2nf
SELECT org_id, order_number, product_name, unit_price, quantity
FROM staging.sales_1nf;
