-- Third normal form (3NF): no column depends on another column that isn't the key.
-- Broken by customer_name and customer_city in orders_2nf: they depend on customer_email.
-- Fix: customers get their own table, and an order only points at its customer.
--
-- Categories get a table too. 3NF doesn't demand it, because a category is only a name here.
-- It lets a category exist before its first product, and stops two spellings of the same one.
--
-- These are the final tables. The company (org_id) is part of every key, so a row
-- can't point at another company's row. Companies live in D1 with the sign-in data, so
-- org_id has no foreign key: Postgres can't check a table in another database.
CREATE TABLE customers (
	org_id      text   NOT NULL CHECK (org_id <> ''),
	customer_id bigint GENERATED ALWAYS AS IDENTITY,
	name        text   NOT NULL CHECK (name <> ''),
	email       text   NOT NULL CHECK (email LIKE '%_@_%' AND email = lower(email)),
	city        text   NOT NULL CHECK (city <> ''),
	PRIMARY KEY (org_id, customer_id),
	UNIQUE (org_id, email)
);

CREATE TABLE categories (
	org_id      text   NOT NULL CHECK (org_id <> ''),
	category_id bigint GENERATED ALWAYS AS IDENTITY,
	name        text   NOT NULL CHECK (name <> ''),
	PRIMARY KEY (org_id, category_id),
	UNIQUE (org_id, name)
);

CREATE TABLE products (
	org_id        text          NOT NULL CHECK (org_id <> ''),
	product_id    bigint        GENERATED ALWAYS AS IDENTITY,
	category_id   bigint        NOT NULL,
	name          text          NOT NULL CHECK (name <> ''),
	current_price numeric(10,2) NOT NULL CHECK (current_price >= 0),
	PRIMARY KEY (org_id, product_id),
	UNIQUE (org_id, name),
	FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE orders (
	org_id       text   NOT NULL CHECK (org_id <> ''),
	order_id     bigint GENERATED ALWAYS AS IDENTITY,
	order_number text   NOT NULL CHECK (order_number <> ''),
	customer_id  bigint NOT NULL,
	order_date   date   NOT NULL,
	PRIMARY KEY (org_id, order_id),
	UNIQUE (org_id, order_number),
	FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
	org_id     text          NOT NULL CHECK (org_id <> ''),
	order_id   bigint        NOT NULL,
	product_id bigint        NOT NULL,
	quantity   integer       NOT NULL CHECK (quantity > 0),
	-- A copy on purpose: what the customer paid that day. A new current_price must not change old sales.
	unit_price numeric(10,2) NOT NULL CHECK (unit_price >= 0),
	PRIMARY KEY (org_id, order_id, product_id), -- a product stands on an order once
	FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id),
	FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- Postgres indexes primary keys and UNIQUE columns by itself, but not foreign keys.
CREATE INDEX products_by_category ON products (org_id, category_id);
CREATE INDEX orders_by_customer ON orders (org_id, customer_id);
CREATE INDEX order_items_by_product ON order_items (org_id, product_id);

-- Load the demo company, parents first, because a foreign key needs its target to exist.
-- Where the sheet gives a customer two cities, the city on the newest order wins.
INSERT INTO customers (org_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_email) org_id, customer_name, customer_email, customer_city
FROM staging.orders_2nf
ORDER BY org_id, customer_email, order_date DESC, order_number DESC;

INSERT INTO categories (org_id, name)
SELECT DISTINCT org_id, category FROM staging.products_2nf ORDER BY org_id, category;

INSERT INTO products (org_id, category_id, name, current_price)
SELECT p.org_id, c.category_id, p.product_name, p.current_price
FROM staging.products_2nf AS p
JOIN categories AS c ON c.org_id = p.org_id AND c.name = p.category
ORDER BY p.org_id, p.product_name;

INSERT INTO orders (org_id, order_number, customer_id, order_date)
SELECT o.org_id, o.order_number, c.customer_id, o.order_date
FROM staging.orders_2nf AS o
JOIN customers AS c ON c.org_id = o.org_id AND c.email = o.customer_email
ORDER BY o.org_id, o.order_number;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT i.org_id, o.order_id, p.product_id, i.quantity, i.unit_price
FROM staging.order_items_2nf AS i
JOIN orders AS o ON o.org_id = i.org_id AND o.order_number = i.order_number
JOIN products AS p ON p.org_id = i.org_id AND p.name = i.product_name;
