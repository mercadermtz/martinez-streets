import { Encoder } from '@colyseus/schema';

// Same as server/src/index.ts: the full state (820 block owners + players) is bigger than the 8 KB default encode
// buffer; without this the room tests log a buffer overflow on every join.
Encoder.BUFFER_SIZE = 64 * 1024;
