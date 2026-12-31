Live server: https://learn-mcp-step-06.rimshaammar-mcp.workers.dev/mcp (works after the deploy in instruction 7)

# Step 06 notes: Production data tools on Neon

Route:
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

## My decisions

## Which check catches which bug

Two guards keep the companies apart. Every query names its own company (`org_id = $1`), and row-level security in Postgres hides every other company's rows. We planted three bugs in a copy of the project, one at a time, to see which check notices each one.

| Planted bug | Data matrix | Query check | Why |
| --- | --- | --- | --- |
| 1. A policy with `WITH CHECK (true)` | **Catches it** | Misses it | The matrix tries to write rows for another company, and Postgres let it. The tools never try that, so their answers stayed right. |
| 2. A query outside `forTenant` | **Catches it** | **Catches it** | No company is set, so Postgres shows no rows. The tool said 0 orders instead of 74. Another test also names any file that opens its own connection. |
| 3. A tool query with no `org_id` in its `WHERE` | Misses it | **Catches it** | Row-level security still hides the other companies, so every answer stays right. |

- **The data matrix** acts as one company and tries everything on another company's rows. `test/data-matrix.test.ts` does it in every table, and `test/isolation.test.ts` does it through the tools.
- **The query check** (`test/query-check.test.ts`) runs every sales tool twice: once as the server's role, and once as a role that skips row-level security. The answers must be the same. A query that forgot its company gives a different answer the second time, because then nothing else protects it.

Bug 3 leaks nothing today. It still matters, because only one guard is left: one wrong policy or role later, and the rows would show.


## Test results
- Claude: list_orders paged 50 orders at a time, and the sales summary was right. create_order made ORD-1075 ($81.40), and retrying with the same order key made no duplicate.
- ChatGPT: 75 orders came back in two pages (50, then 25). The summary totalled $13,053.20, with August the best month. create_order made ORD-1076 ($41.00), which brought the total to 76 orders and $13,094.20.
- Hyperdrive: Cloudflare's Metrics page showed 80 queries, 0 errors and no cache hits, because the cache is off as planned. See hyperdrive.png.
- Bug found and fixed: the page cursor was missing from the tools' text answers, so the model couldn't ask for page 2. Fixed in list_orders and list_company_members, all 191 tests pass, redeployed.

## Practice

Practice:

## Reflection

- What I learned: - What I learned: how row-level security in Postgres keeps each company's rows apart inside the database itself, and how a cursor lets the model page through orders.

- What was hard, and how I got past it: - What was hard, and how I got past it: keeping track of many Neon branches and connection strings. Copy commands kept the passwords off my screen, and testing on the dev branch first kept the live data safe.

- What I will learn next on my own: What I will learn next on my own: how to serve many companies safely from one server (multi-tenancy), which is step 07.