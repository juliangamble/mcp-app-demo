import { serve } from '@hono/node-server';
import { createApp } from '@cdfg/cd-api';
import { createMcpHandler } from '@cdfg/mcp-server';
import { ConfigError, loadConfig } from '@cdfg/shared';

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

const app = createApp({
  config,
  mcpHandler: createMcpHandler({ publicUrl: config.PUBLIC_URL }),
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
    process.exit(0);
  });
}
