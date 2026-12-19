https://learn-mcp-step-01.rimshaammar-mcp.workers.dev/mcp

## Run, test and deploy

Run every command from inside `step-01-hello-world/`. Claude runs the `cf` commands behind these scripts, and I approve each one.

| Command | What it does |
| --- | --- |
| `npm install` | Installs the exact versions pinned in `package.json`. |
| `npm run dev` | Runs `cf dev`: the Worker locally at `http://localhost:5173/mcp` (Vite picks another port if 5173 is busy). |
| `npm test` | Runs `vitest run` inside the Workers runtime: 20 concurrent `greet` calls, each must get back its own name. |
| `npm run typecheck` | Runs `cf workers types && tsc`: generates the Worker types, then type-checks only (no output files). |
| `npm run build` | Runs `cf build`: builds the Worker bundle without deploying it. |
| `npm run deploy` | Runs `cf deploy`: builds and publishes the Worker `learn-mcp-step-01` to my Cloudflare account. Sign in first with `npx cf auth login` (I approve it in the browser). |

To inspect the local server, start `npm run dev`, then open the MCP Inspector in a second terminal:

```bash
npx @modelcontextprotocol/inspector --web --transport http --server-url http://localhost:5173/mcp --protocol-era modern
```

Before every deploy: `npm test` and `npm run typecheck` must both pass.

## Reflection

Learned: how to use the terminal, how an MCP server works, and how to deploy one on Cloudflare.
Hard: everything felt a bit difficult at first; I got past it by going one small step at a time with Claude's help.
Next: I want to learn JSON and APIs in depth on my own.
