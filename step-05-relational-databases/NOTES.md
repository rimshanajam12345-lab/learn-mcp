https://learn-mcp-step-05.rimshaammar-mcp.workers.dev/mcp

# Step 05 notes: Relational databases

Route: Semester edition
Hours: in class 0 · at home about 4 · total about 4

## What I built and how to run it

This step moved my server from notes to sales data. The sales are in a Neon Postgres database, and D1 now holds only the sign-in data. I started from one flat sales sheet and normalized it into five tables: customers, categories, products, orders and order_items. Every row belongs to a company.

The server has three new read-only tools, which replaced the notes tools:

- `describe_schema` explains the tables and how they are connected.
- `answer_business_question` answers ten fixed sales questions, such as monthly revenue and best customers.
- `compare_designs` runs the same question on the old sheet and the new tables, and shows the sheet's problems.

`list_company_members` from step 04 is still there, for admins only.

To run it, from this folder:

1. `npm install`
2. Copy `.env.example` to `.env.dev` and `.env.step-05`, and paste in each Neon branch's direct connection string. Copy `.dev.vars.example` to `.dev.vars` and fill in the dev branch's pooled string and a sign-in secret.
3. `npm run db:migrate` creates the tables on the dev branch. Add `-- step-05` for the live branch.
4. `npm test` runs all the tests on a temporary Postgres, so it never touches Neon.
5. `npx cf d1 migrations apply e0105df3-6ab3-4e40-a6f8-aa3e49d0f005 --local` makes the local sign-in tables, once. Then `npm run dev` starts the server on this computer.
6. For the first deploy, `npm run secrets:file`, then `npm run deploy -- --secrets-file .env.live.json`, then delete that file. Later deploys are just `npm run deploy`.
7. After signing up, `npm run db:seed -- <company id> step-05` copies the demo sales into my company.

## My decisions

- **Keep `unit_price` on each order line.** Without it, January's Cola sales would be priced at the new $15.20 instead of the $14.40 actually charged, so past reports would change and overstate revenue.
- **Ten named questions, and no SQL from the model.** SQL written by the model could be wrong, read another company's data or change data. The ten queries are tested and always limited to my company, so it is safer to say that a question isn't supported.
- **Corner Cafe is in Dallas.** The sheet gave it two cities. Claude proposed keeping the city on the newest order, and I agreed.
- **The newest price charged is the current price.** The sheet has no price list. Claude proposed this too, and I agreed.
- **A product appears once on an order.** Buying more raises the quantity. The limit is that one order can't hold the same product at two prices.
- **Test on a real Postgres, not a mock.** A mock can't catch a wrong SQL statement. I chose `embedded-postgres`, version 18, to match my Neon version.
- **Try everything on the dev branch first.** The live `step-05` branch stayed empty until the migrations had worked on dev.
- **Set the live secrets from a file.** The values never appeared on screen or in the chat, and git ignores the file.
- **Delete the unused notes storage.** I approved deleting step 05's KV namespace only after checking that it was empty.

## From one flat sheet to five tables

The flat sheet, `staging.flat_sales`, has one row per order line and repeats the customer and the product on every row. Each step below fixes one kind of problem. The numbers are the demo company's, and they are the same on the dev and `step-05` branches.

| Step | Migration | Tables | Rows |
| --- | --- | --- | --- |
| Flat sheet | `0001_flat_sales.sql` | `staging.flat_sales` | 135 |
| 1NF | `0002_first_normal_form.sql` | `staging.sales_1nf` | 142 |
| 2NF | `0003_second_normal_form.sql` | `staging.orders_2nf`, `staging.products_2nf`, `staging.order_items_2nf` | 74, 14, 142 |
| 3NF | `0004_third_normal_form.sql` | `customers`, `categories`, `products`, `orders`, `order_items` | 11, 5, 14, 74, 142 |

The total sales are 12,971.80 dollars in the flat sheet, in 1NF and in the final tables, so no sale was lost or counted twice.

### 1NF: one value in each cell

**Rule:** each cell holds one value, never a list.

**Columns that break it:** `product_name`, `category`, `unit_price` and `quantity`. In five rows they hold lists. Sheet row 13 (order ORD-1008) says `Cola 24-pack, Paper Towels 12-pack`, with quantity `2, 10`. Because of these rows, the price and quantity columns had to be text, and `SUM` can't add text.

**Fix:** one row per product on an order. Row 13 becomes two rows:

| order_number | product_name | unit_price | quantity |
| --- | --- | --- | --- |
| ORD-1008 | Cola 24-pack | 14.40 | 2 |
| ORD-1008 | Paper Towels 12-pack | 13.00 | 10 |

The price is now `numeric` and the quantity is `integer`. Inside one company, a row is known by its order and its product together: the key is `(org_id, order_number, product_name)`.

### 2NF: each fact depends on the whole key

**Rule:** when a key has several parts, every other column must depend on all of them, not on one part.

**Columns that break it:**

- `order_date`, `customer_name`, `customer_email` and `customer_city` depend on the order alone.
- `category` depends on the product alone.

**Fix:** one table for facts about an order, one for facts about a product, and one for facts that need both. `quantity` and `unit_price` need both, so they stay on the order line. The products table also gets a `current_price`. The sheet has no price list, so this is the newest price charged for each product.

### 3NF: no fact depends on another fact

**Rule:** a column that isn't part of the key must not depend on another column that isn't part of the key.

**Columns that break it:** `customer_name` and `customer_city` in `orders_2nf`. They depend on `customer_email`, not on the order. This is how Corner Cafe got two cities.

**Fix:** a `customers` table, and `orders` only points at the customer. Each customer has one row and one city. Where the sheet gave two cities, the migration kept the one on the customer's newest order, so Corner Cafe is in Dallas.

`categories` is a table of its own as well. 3NF doesn't demand it, because a category here is only a name. The table lets a category exist before its first product, and it stops two spellings of the same one.

### The copy we keep on purpose

`order_items.unit_price` looks like a copy of `products.current_price`, but they answer different questions: what the customer paid that day, and what the product costs now. Cola went from 14.40 to 15.20 dollars on 1 July. If the order lines used the catalog price, that change would have rewritten every sale before July.

### What the database refuses

- **NOT NULL:** a customer without a city, or an order without a date.
- **UNIQUE:** two customers with the same email, two products with the same name, or the same order number twice, inside one company.
- **CHECK:** a quantity of zero or less, a negative price, or an email in capitals (which could hide a duplicate).
- **Foreign keys:** an order for a customer who doesn't exist, or deleting a customer who still has orders.
- **The company in every key:** every primary, unique and foreign key starts with `org_id`, so one company's order can't point at another company's customer. This doesn't hide rows from a query that forgets to filter by company. Row-level security adds that in step 6.

### The three problems, fixed

| Problem | Flat sheet | Final tables |
| --- | --- | --- |
| Update: Green Grocer moves | 27 rows to change | 1 row to change |
| Insert: a product nobody has ordered | refused | one new row in `products` |
| Delete: Harbor Books' only order | the customer, the product and its category are lost | all three stay |

## ER diagram

`PK` is the primary key, `FK` a foreign key and `UK` a unique column. Every one of them also includes `org_id`.

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--o{ order_items : contains
    products ||--o{ order_items : "is sold as"
    categories ||--o{ products : groups

    customers {
        text org_id PK
        bigint customer_id PK
        text name
        text email UK
        text city
    }
    categories {
        text org_id PK
        bigint category_id PK
        text name UK
    }
    products {
        text org_id PK, FK
        bigint product_id PK
        bigint category_id FK
        text name UK
        numeric current_price
    }
    orders {
        text org_id PK, FK
        bigint order_id PK
        text order_number UK
        bigint customer_id FK
        date order_date
    }
    order_items {
        text org_id PK, FK
        bigint order_id PK, FK
        bigint product_id PK, FK
        integer quantity
        numeric unit_price "price on the day"
    }
```

## Test results in Claude and ChatGPT

I ran the same five prompts in both apps, on the live server, signed in to my own company with a copy of the demo sales. All five passed in both.

| Prompt | Expected answer | Claude | ChatGPT |
| --- | --- | --- | --- |
| Explain how my sales database is organized. What tables are there, and how are they connected? | Five connected tables, plus the old flat sheet | Pass | Pass |
| How much did we sell each month in 2026, and which month was best? | August, with $1,758.30 (the year: $12,971.80 from 74 orders) | Pass | Pass |
| Who are our top three customers by revenue? | Green Grocer $2,662.70, Corner Cafe $2,040.10, Riverside Diner $1,422.70 | Pass | Pass |
| Which products didn't sell at all from October to December 2026? | Only Gift Wrap Roll 50m | Pass | Pass |
| Why did the old spreadsheet give one of our customers two different cities? | Corner Cafe: Dallas on 27 rows and Austin on 5, because a move was not copied to every row | Pass | Pass |

The two cities also changed a figure: the flat sheet counted $285.80 of Corner Cafe's sales under Austin instead of Dallas.

Screenshots: `claude.png` and `chatgpt.png` show the schema answer. `claude-business.png` and `chatgpt-business.png` show the top three customers.

## Practice

## Reflection

- What I learned: Splitting the flat spreadsheet into five tables showed me how one repeated city caused wrong totals for Austin and Dallas.
- What was hard, and how I got past it: Keeping the price on each order line means past sales stay correct even when the catalog price changes.
- What I will learn next on my own: Next time I want to practise writing the SQL joins myself instead of only asking the connector.
