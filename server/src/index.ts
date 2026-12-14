import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import compression from 'compression';
import { Server, matchMaker } from 'colyseus';
import { Encoder } from '@colyseus/schema';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { BLOCKS_FILE, CityRoom, MAP_FILE, flushLiveWorld, getGameMap } from './CityRoom';

// The full state (820 block owners + players) is bigger than the 8 KB default encode buffer: without this every join logs a buffer overflow.
Encoder.BUFFER_SIZE = 64 * 1024;

const PORT = Number(process.env.PORT ?? 2567);
const CLIENT_DIST = fileURLToPath(new URL('../../client/dist', import.meta.url));

const app = express();
app.use(compression());
app.get('/map/martinez.json', (_req, res) => {
  res.type('application/json').sendFile(MAP_FILE);
});
app.get('/map/blocks.json', (_req, res) => {
  res.type('application/json').sendFile(BLOCKS_FILE);
});
app.use(express.static(CLIENT_DIST));
if (!existsSync(CLIENT_DIST)) console.warn(`client/dist not found (${CLIENT_DIST}); run \`npm run build -w client\` to serve the game from here.`);

const http = createServer(app);
const gameServer = new Server({ transport: new WebSocketTransport({ server: http }) });
gameServer.define('city', CityRoom);

getGameMap(); // parse the map before the first join
await gameServer.listen(PORT);
// One persistent room: clients `join` it, so a fifth player is refused instead of getting a new room.
const room = await matchMaker.createRoom('city', {});
// Colyseus disposes the room on SIGINT/SIGTERM (onDispose flushes); this also covers any other exit.
process.on('exit', () => {
  try {
    flushLiveWorld();
  } catch (e) {
    console.error('[world] final save failed', e);
  }
});
console.log(`Martínez server on http://localhost:${PORT} (room ${room.roomId})`);
