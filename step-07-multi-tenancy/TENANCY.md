# How this server keeps companies apart

Stockroom's customers are companies (tenants). One deployed server serves all of them. This page records how each company's data is kept apart, why, and what still has to be built.

Status: decided on 2027-01-02. The plan below is built step by step: instructions 3 to 5 are done, and the retailer's own Neon project is connected through its own Hyperdrive config. Nothing is deployed yet. The test results are added in instruction 7.

## The decision

| Kind of customer | Where its data lives | What keeps it apart |
| --- | --- | --- |
| **Shared tier:** the many small distributors | One Neon database, with every company in the same tables | `org_id` on every row, and row-level security forced in Postgres |
| **Enterprise tier:** the large retailer | Its own Neon project, with the same tables | Its own database, and the same `org_id` and row-level security inside it |

Rim's reasons, in Rim's words:

> For the small distributors I'd use one shared database, because it keeps costs down and makes maintenance and management easier. Each distributor's data would still be kept separate and secure, so no other distributor can access it. For the big retailer I'd use a separate database, because its requirements may be larger and it wants to manage its database independently.

**The rule for moving a company out of the shared database:** only for a reason that can be written in a contract. For example, its data must stay in one country, its size slows the others down, or it needs its own backup schedule. "To be safe" is not enough, because row-level security already keeps the rows apart.

## The three models compared

| | 1. Shared tables with row-level security | 2. A schema for each company | 3. A database (Neon project) for each company |
| --- | --- | --- | --- |
| **What it is** | One set of tables. Every row names its company | One database, with a separate set of tables for each company | A separate database for each company |
| **What keeps companies apart** | Postgres checks every row against the company set for the transaction | The connection must be set to the right schema | The connection must open the right database |
| **If a query forgets its company** | It still sees only the current company's rows | It reads whichever schema is set | It reads whichever database is open |
| **Cost of one more company** | A few rows | One more set of tables | One more project, plus one more Hyperdrive config |
| **Migrations** | Run once | Run once for each company | Run once for each company |
| **Noisy neighbours** | One company's heavy queries can slow the others | The same, because they share one machine | None between databases, because each project has its own compute |
| **Backups and restore** | A restore takes every company back in time. To recover one, restore to a separate branch and copy its rows | Much the same | Each company can be restored alone |
| **Compliance** | Everyone's data is in one region, and it is harder to explain to an auditor | The same region for everyone | A region for each company, and a simple answer for an auditor |
| **What breaks first** | Very large tables | Thousands of copied tables strain Postgres's own catalog | The number of databases to connect, migrate and pay for |

**Why not a schema for each company?** It has the repeated migrations of model 3 without its separate compute or restore. Neon doesn't generally recommend it for this kind of product either.

**Where we differ from Neon's advice.** Neon's guide recommends a project for every customer when possible. We don't do that for the small distributors, for two reasons:

- This server reaches each database through its own Hyperdrive config. Cloudflare allows 10 configs in an account on the free plan and 100 on the paid plan, so a database for every small distributor would soon reach that limit.
- Every migration would have to run, and could fail, once for each distributor.

**What we accept in return:** the small distributors share one machine and one restore point.

**Costs, checked on 2027-01-02.** Neon's Free plan allows 100 projects, with 10 branches, 1 GB of storage and 100 compute hours (CU-hours) each, so the retailer's project costs nothing here. On the paid plans, compute costs $0.106 (Launch) or $0.222 (Scale) per CU-hour, and storage costs $0.35 per GB a month. Idle projects can scale to zero. HIPAA and SOC 2 are listed only for the Scale plan.

## What row-level security does not do

Row-level security trusts the company that the server sets. It can't notice if our own code sets the wrong one. So three things protect the data together:

1. The verified token decides the company.
2. One place in the code (`forTenant`) sets it for one transaction.
3. Postgres checks every row against it.

The same is true of a dedicated database: the router must choose the right one every time. That is why the retailer's database keeps `org_id` and row-level security too. If the router ever sends another company there, that company sees no rows.

## Every place this server touches company data

**The tenant context** is `{ orgId, userId, role, tier, database }`, plus an ID for the request and the name of the app. It is worked out once for each request (`src/tenant/context.ts`) and handed to every tool. The company comes only from the verified token. No tool takes a company or user ID as input.

| Place | Today | Plan |
| --- | --- | --- |
| **The caller** (`src/tenant/context.ts`, `src/auth/protect.ts`) | Company and user come from the token. Membership, role and the company's row in `tenants` are read from D1 on every request | No change |
| **Six sales tools** (`describe_schema`, `list_orders`, `get_sales_summary`, `answer_business_question`, `compare_designs`, `create_order`) | All take the tenant context and use `forTenant`. A test checks that no tool's code mentions a tier or a database | No change |
| **`list_company_members`** | Takes the tenant context, reads D1 for that company, and checks for an admin | No change |
| **`invite_member`, `change_member_role`, `remove_member`** (`src/auth/members.ts`) | Take the tenant context, check for an admin, and write only to that company's rows in D1. They name the other person by email, and an address outside the company is refused | No change |
| **`list_my_companies`** | The one tool that looks past the connected company: it gives the caller the names of their own companies, and nothing else about them | No change |
| **Company settings** (`src/tenant/settings.ts`, `get_company_settings`, `update_company_settings`) | One row for each company in its own database, through `forTenant`, with row-level security. Members read, admins change | Settings that later steps need are added here |
| **The database connection** (`src/db/router.ts`, `src/db/for-tenant.ts`) | The router picks the shared or the dedicated Hyperdrive config. The transaction, the company setting and row-level security are the same for both | No change. The retailer's own config is `HYPERDRIVE_RETAILER` |
| **Page cursors** (`list_orders`, `list_company_members`) | Hold a place in a list, and no company. Someone else's cursor still reads only the caller's own rows | Stay as they are. A test already proves it for `list_orders`, and `list_company_members` gets one too (instruction 7) |
| **`created_by` on orders** | The user ID from the tenant context | No change |
| **Sign-in data in D1** (people, companies, memberships, approvals, sessions) | Each approval and token is for one company. Someone in two companies chooses one when connecting | No change |
| **Sign-in pages** (`/choose-company`, `/consent`) | Show only the signed-in person's own companies. `/accept-invitation` shows an invitation only to the person it is for | No change |
| **Logs** | One line for each tool call: company, user, app, tool, outcome and time. Never rows, inputs, tokens or whole errors. A call whose input doesn't fit the tool's schema is refused earlier and writes no line | No change |
| **KV** | A copy of each company's settings, under `org:<orgId>:settings`, made by `tenantKey`. It is deleted when they change, and lasts five minutes at most | Any later key is made by `tenantKey` too |
| **Resources and prompts** | None | Any added later get the same tenant context |
| **Cached answers** | The tool list is marked `private`, and Hyperdrive's cache is off | The same for every new Hyperdrive config |
| **Limits** | Only sign-in is limited, by internet address. Nothing is limited by company | Left for step 11 (Durable Objects). Until then, one busy company can slow the others |
| **Scripts** (`db:migrate`, `db:seed`, `db:connector`) | Each works on one database that is named by hand. `npm run db:migrate:all` runs the migrations on every company database in `db/databases.ts` | No change |
| **Later background work** | None. The `TenantEnvelope` type is ready: `{ orgId, userId, requestId }` | Used from step 12 on. The person's role is looked up again when the work runs, so it is not in the envelope |

## What the retailer may manage itself

Decided on 2027-01-02, in Rim's words:

> If the retailer's staff changed the tables or columns themselves, for example by renaming a column, our server's queries could fail and the app would show errors. So I'd let them manage only their data, like adding, updating and viewing records, but not change tables, columns or the database structure. Structure changes would be made only by our authorized administrators, so the system stays secure and keeps working.

So the retailer's staff work through this server and get no database login of their own. Today its tools can view sales and add orders. Changing a saved order would need a new tool.

## A company with no `tenants` row

Each company has one row in the `tenants` table in D1, beside the company itself: `org_id`, `tier` and `database_binding` (the name of a Hyperdrive binding, never an address or a password).

Decided on 2027-01-02, in Rim's words:

> The server should refuse. Silently treating a company with no tenants row as shared is wrong. [...] refusing costs a short, visible delay; treating it as shared causes a hidden problem that is hard to fix. So when the server doesn't know, it shouldn't guess: it should fail closed.

How the server does it:

- **It refuses every call** from that company with "your company's setup is not complete, please contact your admin". It does the same when the row names a database the server isn't connected to.
- **It logs the company's ID** (`tenant_not_set_up`), so the row can be added quickly. The next call then works, with the same sign-in.
- **The row can't be forgotten.** D1 refuses to create a company without one. A new person's own company gets a `shared` row in the same transaction.
- **The row can't contradict itself.** D1 refuses an enterprise company in the shared database, and two companies in one dedicated database.

## Giving a company its own database

1. Create its Neon project, and add its two databases (dev and live) to `db/databases.ts`.
2. Save each address in its own `.env.<name>` file, then run `npm run db:migrate:all`, and the same with `-- live`.
3. Run `npm run db:connector -- <name>` for each, and create the Hyperdrive config for the live one, with caching off.
4. Add the binding to `cloudflare.config.ts` and deploy.
5. Create the company, with its `enterprise` row, in one transaction.

This is for a new company. One that already has sales in the shared database must have them copied first. If only its row is changed, its old orders stay behind and its reports are incomplete.

## A company's people

- **Joining.** An admin makes an invitation and gets a link, which works once and for two days. Only the newest one for an address counts, and only while the person who sent it is still an admin.
- **Leaving.** A removed person is refused on their next call, because membership is read from D1 on every request. Their open invitations end too. The orders they recorded stay.
- **Working in another company.** They connect again and choose it. No tool changes the company a connection works for.
- **The only admin can't be removed, or made a member.** Decided on 2027-01-02, in Rim's words:

> The server should refuse to remove Amna, because she is the company's only admin. If she left, nobody would be able to invite new members or remove existing ones, so the company's management would be stuck. The server should tell her to make another member an admin first, and only allow her to leave once another admin is assigned.

D1 itself holds this rule (`migrations/0003_only_admin.sql`), so two admins who remove each other at the same moment can't empty the company either.

## Known limits

- The migrations put the made-up demo company's sales in every database, so the retailer's database holds them too. Row-level security hides them from the retailer.
- A refusal is an HTTP 403. Whether Claude and ChatGPT show its words to the person is checked in instruction 8.
- **The server sends no email, so it can't prove that an address belongs to someone.** Anyone can sign up with somebody else's address. So an invitation is accepted only by a signed-in person whose address matches it and is marked as confirmed (`emailVerified`). Nothing in the server sets that mark: an operator at Stockroom does it by hand in D1, after checking with the person in another way. A real product would send a confirmation email instead.
- After a change, an older copy of the settings can be shown for up to five minutes, when a request read them just before the change. So nothing that decides who may do what is ever a setting.
- The currency is only a preference. Sales are saved and shown in US dollars, and nothing is converted. No sales tool uses the settings yet: the AI app reads them with `get_company_settings`.
- Removing a person asks for no confirmation from the server itself, only from the app. Step 16 adds one.

## Test results

Added in instruction 7.

## Sources

- [Neon: multitenancy](https://neon.com/docs/guides/multitenancy) and [Neon plans](https://neon.com/docs/introduction/plans)
- [Cloudflare Hyperdrive limits](https://developers.cloudflare.com/hyperdrive/platform/limits/)
- Book: [19.7 Shared tables, or a database per company?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/), [19.10 What can still leak when the rows are safe?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/where-the-guarantee-stops/) and [18.12 What can still leak after the token is checked?](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/)
