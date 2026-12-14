import { defineConfig, type Plugin } from 'vite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MAP_FILE = fileURLToPath(new URL('../shared/data/martinez.json', import.meta.url));
const BLOCKS_FILE = fileURLToPath(new URL('../shared/data/blocks.json', import.meta.url));

/** Serves shared/data/{martinez,blocks}.json at /map/*.json (dev) and emits them on build. */
function mapData(): Plugin {
  return {
    name: 'mg-map-data',
    configureServer(server) {
      server.middlewares.use('/map/martinez.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(readFileSync(MAP_FILE));
      });
      server.middlewares.use('/map/blocks.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(readFileSync(BLOCKS_FILE));
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'map/martinez.json', source: readFileSync(MAP_FILE) });
      this.emitFile({ type: 'asset', fileName: 'map/blocks.json', source: readFileSync(BLOCKS_FILE) });
    },
  };
}

export default defineConfig({
  plugins: [mapData()],
  server: {
    port: 5173,
    host: true,
    // The client talks to `/colyseus/*` in dev (see src/net.ts); forward it, WebSocket included, to the game server.
    proxy: {
      '/colyseus': { target: 'http://localhost:2567', ws: true, rewrite: (p) => p.replace(/^\/colyseus/, '') },
    },
  },
});
