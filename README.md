# mcp-app-demo

An **internal demo** of in-chat account sign-up for a fictional financial services brand, **CD Financial Group**, built as an [MCP App](https://github.com/modelcontextprotocol/ext-apps) for Claude web. A user asks Claude about CD Financial Group's products, and an interactive panel inside the chat shows product facts and a sign-up form. Personal details go straight from the panel to CD Financial Group's API and never through Claude.

No real products, money or personal data. See [DESIGN.md](DESIGN.md) for the full design.

## What it looks like

A customer asks Claude a plain question, and the answer comes straight from CD Financial Group's own server: its current products, rates and fees, with links to each PDS and TMD. Claude presents the facts side by side without recommending one, which matters under Australian financial advice rules.

<p align="center">
  <img src="docs/images/claude-products-answer.png" width="720"
       alt="Claude web answering 'What does CD Financial Group offer for my cash?' with a table of three demo products (cash account, 12-month term deposit, managed fund) showing rate, fees, minimum and access, PDS and TMD links, and a general-information notice.">
</p>

Next, the same answer opens an interactive CD Financial Group panel inside the chat, where the customer opens an account, verifies their mobile, confirms their ID and makes a PayID deposit without leaving the conversation. Their details go from the panel straight to CD Financial Group; Claude is told only that sign-up succeeded.

> **Status:** Claude web is connected to the server. The three tools open the in-chat panel: products view, with placeholder sign-up and balance views. The sign-up flow, balance and admin page come in later steps.

## Prerequisites

- **Node 24**, pinned in `.nvmrc`. With nvm: `nvm install && nvm use`.
- **pnpm** (`brew install pnpm` or `corepack enable`).
- **cloudflared**, needed only to connect Claude through a tunnel (`brew install cloudflared`).

## Setup

```sh
pnpm install
cp .env.example .env
```

Fill in `.env`. Generate each secret with the command next to it in `.env.example`, and keep the real values in a password manager. `.env` is git-ignored: never commit it.

On macOS, `scripts/store-secrets.sh` copies the three secrets from `.env` into the login Keychain (service `cdfg-demo`). It prints only lengths, and you can re-run it after rotating secrets.

| Variable | What it is |
|---|---|
| `PUBLIC_URL` | Public HTTPS origin of the server, no trailing slash. `http://localhost:<port>` is allowed for local work. |
| `MCP_SECRET` | Secret path segment: the MCP endpoint is `/mcp/<MCP_SECRET>`. At least 32 URL-safe characters. |
| `ADMIN_PASSWORD` | Basic-auth password for `/admin`. At least 12 characters. |
| `ENCRYPTION_KEY` | Base64 of exactly 32 bytes (AES-GCM key). |
| `ALLOWED_ORIGINS` | Comma-separated origins the API accepts via CORS, e.g. Claude's `https://{hash}.claudemcpcontent.com`. |
| `PORT` | Optional, default `3000`. |

If a value is missing or invalid, the server refuses to start and lists every problem. It names the variable, never the value.

## Commands

Run from the repository root.

| Command | What it does |
|---|---|
| `pnpm build` | Type-checks and compiles every package (`tsc -b`) into `packages/*/dist`. |
| `pnpm start` | Runs the built server with `.env`, on `http://127.0.0.1:$PORT`. Run `pnpm build` first. |
| `pnpm dev` | Rebuilds on change and restarts the server. |
| `pnpm test` | Runs the unit tests (vitest). Cross-package imports use the built output, so run `pnpm build` first. |
| `pnpm lint` | ESLint plus a Prettier check. |
| `pnpm format` | Formats everything with Prettier. |

## Package layout

```
packages/
├── shared/       config validation (zod), product facts, tool names  ─┐
├── mcp-server/   MCP tools + ui://cdfg/app resource                    ├─ runtime-agnostic: Node and Workers
├── cd-api/       Hono app: /mcp/<secret>, /api/*, /admin              ─┘
├── ui/           the in-chat panel (Preact), built by Vite into ONE HTML file
└── node/         local entry: serves the Hono app on 127.0.0.1
```

`worker/` (Cloudflare Workers entry) is added in a later step.

**The panel (`ui/`)** is what Claude shows inside the chat. MCP Apps hosts render one HTML document in a sandboxed iframe, so Vite inlines all scripts, styles and the logo into `packages/ui/dist/index.html` (budget: 300 KB). The build also writes `dist/html.js`, which exports that HTML as a string, so `mcp-server` can serve it without file access (needed on Workers). `pnpm build` builds the panel first, then the TypeScript packages. The panel imports `shared` from source, through a Vite alias.

The panel picks its first view from the tool that opened it (`show_cd_products`, `start_cd_signup` or `check_cd_balance`). It follows Claude's theme and design tokens, and falls back to its own light and dark colours. It keeps session data in memory only: ESLint forbids `localStorage`, `sessionStorage`, `indexedDB` and cookies there.

The three runtime-agnostic packages must also run on Cloudflare Workers, so they use Web APIs only. ESLint rejects `node:*` imports, `process` and `Buffer` there. Pass configuration in, and use `fetch`, `Request`/`Response`, WebCrypto and `TextEncoder` instead.

## Smoke test without Claude

With the server running (`pnpm build && pnpm start`):

```sh
B=http://127.0.0.1:3000

curl -s -o /dev/null -w '%{http_code}\n' -X POST $B/mcp/wrong        # 404: wrong secret
curl -s -o /dev/null -w '%{http_code}\n' -X POST $B/                 # 404: everything else
curl -s -o /dev/null -w '%{http_code}\n' $B/mcp/<MCP_SECRET>         # 405: MCP is POST only

npx @modelcontextprotocol/inspector --cli "$B/mcp/<MCP_SECRET>" --transport http --method tools/list
npx @modelcontextprotocol/inspector --cli "$B/mcp/<MCP_SECRET>" --transport http \
  --method tools/call --tool-name show_cd_products
```

The Inspector should list `show_cd_products`, and calling it returns the three products' facts with the general-information notice. For the Inspector's web UI, run `npx @modelcontextprotocol/inspector` and choose the Streamable HTTP transport.

To test without your real secrets, start the server with throwaway values instead of `.env`:

```sh
PUBLIC_URL=http://localhost:3001 PORT=3001 MCP_SECRET=test-secret-0123456789abcdef0123456789abcdef \
ADMIN_PASSWORD=test-admin-password ENCRYPTION_KEY=$(openssl rand -base64 32) \
ALLOWED_ORIGINS=https://test.claudemcpcontent.com node packages/node/dist/main.js
```

## Connecting Claude

`scripts/demo.sh` builds, starts the server with `.env` and runs the named Cloudflare tunnel, then waits until the public URL answers. Ctrl-C stops both. Tunnel logs go to `logs/tunnel.log`.

Never paste the connector URL into a chat or an issue: it contains `MCP_SECRET`. If it leaks, run `scripts/rotate-mcp-secret.sh`. It replaces the secret in `.env`, updates the Keychain and copies the new URL. Then add the connector again and record the new panel origin.

To add the connector in Claude, run `scripts/copy-connector-url.sh`: it copies the whole connector URL (`<PUBLIC_URL>/mcp/<MCP_SECRET>`) to the clipboard with nothing after it, and prints only a masked version. If Claude says the server "asked for sign-in" with **status 404**, the URL in the connector doesn't match `MCP_SECRET` exactly.

The rest (the connector URL, the demo script, the admin page and reset) is documented in step 10.7. For now, see DESIGN.md §14.1.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Invalid configuration:` on start | Fix the listed variables in `.env` (see `.env.example`). |
| `EADDRINUSE` on start | Something else uses the port: `lsof -iTCP:3000 -sTCP:LISTEN`, then stop it or set `PORT`. |
| Tests can't find `@cdfg/...` | Run `pnpm build` first. Tests import other packages from their `dist/`. |
| Every request returns 404 | Check the secret in the URL matches `MCP_SECRET`. Logs show `/mcp/:secret`, never the secret. |
| `/api/...` returns 403 `Forbidden origin` | The browser's origin isn't in `ALLOWED_ORIGINS`. The log line shows the origin it came from. For Claude's panel, add that origin. |
| The panel shows only "Loading…" | It couldn't connect to the host. It only works inside an MCP Apps host such as Claude, not opened directly in a browser. In Claude, the stage and seconds under "Loading…" and the `"panel"` lines in the server log show where it stopped. |
| The panel behaves like an older version | Compare the **Build** ID in the panel footer with the `build` in the server's `"panel"` log lines. Claude caches panels by resource URI, which is why the URI includes the build ID (`ui://cdfg/app-<build>`). Restart `demo.sh` after rebuilding, and start a new chat. |
| Claude: "server asked for sign-in when checked (status **403**)" | Blocked before reaching the server, at the Cloudflare edge. Claude connects from the **US**: check WAF rules that block by country, and exclude the demo hostname. |
| Claude: "… (status **404**)" | The connector URL doesn't match `MCP_SECRET` exactly (often a pasted newline or space). Remove the connector and add it again using `scripts/copy-connector-url.sh`. |
| Claude: "… (status **530**)" | The tunnel isn't running: start `scripts/demo.sh`. |
| CORS errors from the panel | The panel's origin (`https://{hash}.claudemcpcontent.com`) changes with the connector URL. Update `ALLOWED_ORIGINS`. |

## Keeping this README current

Update this file whenever a step adds a command, an environment variable or a package.
