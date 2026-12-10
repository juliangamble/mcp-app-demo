import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { serve } from '@hono/node-server';
import { createApp, createFieldCipher, createTokenService } from '@cdfg/cd-api';
import { createMcpHandler } from '@cdfg/mcp-server';
import { ConfigError, loadConfig } from '@cdfg/shared';
import { SqliteStore } from './sqlite-store.js';

/** Local entry (DESIGN §14.1): one process serving /mcp/<secret>, /api and /admin on 127.0.0.1. */

function readConfig() {
  try {
    return loadConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`${err.message}\n\nSee .env.example. Start with: pnpm start (reads .env).`);
      process.exit(1);
    }
    throw err;
  }
}

const config = readConfig();

// Local SQLite file (git-ignored). Override with DATABASE_PATH, e.g. ':memory:' for a throwaway run.
const databasePath = process.env.DATABASE_PATH || 'data/cdfg-demo.sqlite';
if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
const store = SqliteStore.open(databasePath);
const tokens = createTokenService(store);
const cipher = await createFieldCipher(config.ENCRYPTION_KEY);

// Expired tokens and codes are useless; clear them out every 10 minutes.
const purge = setInterval(() => void store.purgeExpired(Date.now()), 10 * 60 * 1000);
purge.unref();

const app = createApp({
  config,
  mcpHandler: createMcpHandler({
    publicUrl: config.PUBLIC_URL,
    mintToken: () => tokens.mintToolToken(),
  }),
  tokens,
  store,
  cipher,
  log: (entry) => console.log(JSON.stringify({ at: new Date().toISOString(), ...entry })),
  onPanelEvent: ({ event, build, tool, t, detail }) =>
    console.log(
      JSON.stringify({ at: new Date().toISOString(), panel: event, build, tool, t, detail }),
    ),
});

// Bound to loopback only: the tunnel is the sole way in from outside.
const server = serve({ fetch: app.fetch, port: config.PORT, hostname: '127.0.0.1' }, (info) => {
  console.log(
    `CD Financial Group demo on http://127.0.0.1:${info.port} (public: ${config.PUBLIC_URL})`,
  );
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close();
    store.close();
    process.exit(0);
  });
}
