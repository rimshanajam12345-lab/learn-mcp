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

## Practice

Practice:

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
