https://learn-mcp-step-02.rimshaammar-mcp.workers.dev/mcp

# Step 02 notes: Tool Design

## Run, test and deploy

Run these from inside `step-02-tool-design/`:

| Command | What it does |
| --- | --- |
| `npm install` | Installs the dependencies |
| `npm run dev` | Runs the Worker locally (`cf dev`) |
| `npm run typecheck` | Generates the Worker types and type-checks (`cf workers types && tsc`) |
| `npm test` | Runs the tests in the Workers runtime (`vitest run`) |
| `npm run build` | Builds the Worker (`cf build`) |
| `npm run deploy` | Deploys `learn-mcp-step-02` to Cloudflare (`cf deploy`) |

## Test results

- In both Claude and ChatGPT, all four notes tools (`create_note`, `list_notes`, `get_note`, `delete_note`) were picked correctly.
- `delete_note` asked for confirmation before deleting in both clients.
- In Claude, "Jot this down" and "Remember that" went to Claude's built-in memory instead of `create_note`, until I said "Save a note" or "Add a note". I made the `create_note` and `list_notes` titles and descriptions clearer because of this (see `TOOL-DESIGN.md`).

## Reflection

- I learned that the model picks a tool only from its name, description and schema, so a clear description matters most.
- Hard part: Claude kept saving "jot down" and "remember" to its own memory; sharper descriptions and saying "Save a note" fixed it.
- Next I want to learn sign-in (step 4) and JSON schemas in more depth.
