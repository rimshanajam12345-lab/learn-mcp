https://learn-mcp-step-03.rimshaammar-mcp.workers.dev/mcp

# Step 03 notes: Resources and Prompts

## Run, test and deploy

Run these from inside `step-03-resources-and-prompts/`:

| Command | What it does |
| --- | --- |
| `npm install` | Installs the dependencies |
| `npm run dev` | Runs the Worker locally (`cf dev`) |
| `npm run typecheck` | Generates the Worker types and type-checks (`cf workers types && tsc`) |
| `npm test` | Runs the tests in the Workers runtime (`vitest run`) |
| `npm run deploy` | Deploys `learn-mcp-step-03` to Cloudflare (`cf deploy`) |

## The summarize_notes prompt

`summarize_notes` takes one optional argument, `tag`, a topic keyword such as "Ali Traders". The prompt reads no notes itself. It puts one message in the conversation that tells the model to page through `list_notes`, read the notes with `get_note` or their `note://{id}` resources, keep only the notes that mention the keyword, and write a summary with action items. Notes have no real tags, so the keyword is matched against each note's title and text.

## Why MCP prompts are rarely used today

- **The user has to find and pick them.** A prompt runs only when a person chooses it from a menu, often a slash menu, and fills in its arguments. Most people never open that menu, and the model can't reach for a prompt by itself when it would help.
- **Clients show them unevenly.** Some hosts list prompts as slash commands, some hide them in a menu, and some don't show them at all. A server can't count on its prompts being seen.
- **They are one-shot text.** A prompt just drops messages into the chat. It can't bring along files or scripts, and the model can't load more of it later when it needs more detail.
- **Tools and good descriptions cover most of it.** Asking "summarize my notes about stock" in plain words already works, because the model picks `list_notes` and `get_note` from their descriptions.

## How a skill served over MCP (step 10) differs

| | MCP prompt | Skill served over MCP |
| --- | --- | --- |
| **Who picks it** | The user, from the client's prompt or slash menu | The model, from the skill's name and description, when the task matches (the user can still ask for it by name) |
| **When it loads** | All at once, when the user picks it | In stages: only the name and description (from `skills/list`) sit in context. The full instructions come with `skills/get` when the task needs them, after the client checks the skill and, if it asks, the user approves it |
| **What it can carry** | Messages with arguments | Instructions plus extra files, such as templates, reference docs or scripts, read only when needed |
| **Across clients** | Depends on each client building and showing a prompt menu | Uses the same standard calls in every client that supports the Skills extension (`skills/list`, `skills/get`, and `resources/read` for its `skill://` files), and the model decides when to use it, so it doesn't depend on a client showing a menu. The extension is still in Beta, so check client support |

In short, a prompt waits for the user to remember it, while a skill is a procedure the model finds and loads when it fits the task, once the client allows it. That is why this server keeps one small prompt for practice, and step 10 moves reusable procedures to skills.

## Tool, resource or prompt?

The three MCP primitives differ mainly in who decides to use them. The model calls **tools**, the user or the app attaches **resources**, and the user starts **prompts**. I checked each feature of this server against that rule.

| Feature | What it is | Who controls it | Why it fits |
| --- | --- | --- | --- |
| `list_notes` | Tool (read-only) | The model | When the user asks "what did I write down?", the model has to find the notes by itself, one page at a time. |
| `get_note` | Tool (read-only) | The model | After it finds a note's id, the model can read the full text without the user doing anything. |
| `create_note` | Tool (writes) | The model, when the user asks to save something | It changes data by adding a note. Only a tool should do that: reading a resource or getting a prompt must not change anything. |
| `delete_note` | Tool (destructive) | The model, when the user asks to delete a note | It removes a note for good. It is marked `destructiveHint: true`, which tells the host to ask the user before running it. This is a hint, so the host decides whether to ask. |
| `note://{id}` | Resource template | The user or the app | A note is read-only data with a stable address, so the user can pick one and attach it to the chat. |
| `summarize_notes` | Prompt | The user | The user starts it from a menu. It only builds a message and reads no notes. The model then does the work with the tools. |

**Why notes can be read in two ways.** `list_notes` and `get_note` overlap with `resources/list` and `resources/read` on purpose. The tools let the model fetch notes when the user asks in plain words. The resource lets the user attach one exact note. Clients differ in how they show resources, and many don't let the model read them by itself, so without the two tools "what did I write down?" could stop working. Both paths use the same functions in `src/notes/store.ts`, so they read the same data.

### Suggestions

Nothing has to move now. These are ideas for later, and none of them is built yet:

- **Link the tools to the resource.** `create_note` and `get_note` could also return a `resource_link` content block that points to `note://{id}`, so a client can offer the note as an attachment. It is a small change.
- **Move `summarize_notes` to a skill in step 10.** It is a reusable procedure, which is what skills are for. Keep it as a prompt in this step, for practice.
- **Limit resources to the signed-in user from step 4.** Today everyone who connects sees the same notes. After sign-in is added, `resources/list` and `resources/read` must return only the caller's notes, and so must the tools. The SDK already answers both resource calls with `cacheScope: "private"` by default, so keep that and never change it to `"public"`.
- **Delete `src/examples/bad-delete-note.ts` from this step.** It is step 2's teaching example. Nothing imports or registers it, so it does no harm, but its comments point to `TOOL-DESIGN.md`, which exists only in step 2. The original stays in step 2.
- **Anything else in the wrong primitive?** Nothing else.

## Test results

- **claude.ai:** the `summarize_notes` prompt showed under **Plugins** as "Summarize my notes" with a **Tag** field. With tag "stock", Claude summarized the server's note using the notes tools.
- **claude.ai:** note resources did not show in the attach menu.
- **claude.ai:** "Save a note: stock count..." went to Claude's built-in memory, not to the server.
- **ChatGPT:** only the tools showed. Asking it to summarize my stock notes worked through the tools.

## Reflection

- I learned the three MCP primitives: the model picks tools, the app or user picks resources, and the user picks prompts.
- Hard part: clients don't show resources yet, and Claude sometimes saves notes to its own memory; I checked with the tools and the prompt instead.
- Next I want to learn sign-in (step 4) and how skills replace prompts (step 10).
