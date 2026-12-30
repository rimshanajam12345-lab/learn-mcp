-- For list_orders, which reads one company's orders from newest to oldest. With the rows
-- already in that order, Postgres can start at the cursor and stop after one page.
CREATE INDEX orders_newest_first ON orders (org_id, order_date DESC, order_number DESC);
